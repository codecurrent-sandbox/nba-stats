/**
 * Database Supervisor
 *
 * Keeps the API process alive while PostgreSQL is unreachable. Crashing on a
 * startup connection failure puts the container into CrashLoopBackOff, which
 * keeps the API down long after the database is back. Instead the supervisor
 * retries the schema initialization with exponential backoff and, once it has
 * succeeded, keeps pinging the database so the health endpoints can report the
 * real state.
 *
 * Errors that retrying cannot fix (bad credentials, missing database, SQL
 * errors, ...) are not retried: start() rejects so a misconfigured revision
 * fails fast instead of waiting forever.
 *
 * @module database/supervisor
 */

import { retry, type RetryConfig } from '../utils/retry.js';

/**
 * - starting:    the schema has not been initialized yet
 * - ready:       the database answers health pings
 * - unavailable: the database stopped answering after it was ready
 */
export type DatabaseState = 'starting' | 'ready' | 'unavailable';

export interface DatabaseSupervisorOptions {
  /** Prepares the database (schema). Retried while the database is unreachable. */
  initialize: () => Promise<unknown>;
  /** Cheap round trip used to detect outages once the database is initialized. */
  ping: () => Promise<unknown>;
  /** Overrides for the startup backoff. */
  retryConfig?: Partial<RetryConfig>;
  /** Delay between health pings. */
  pingIntervalMs?: number;
  /** Consecutive failed pings before the database is reported as unavailable. */
  failureThreshold?: number;
}

const DEFAULT_RETRY_CONFIG: Partial<RetryConfig> = {
  maxAttempts: Infinity,
  initialDelayMs: 1000,
  maxDelayMs: 10000,
  backoffMultiplier: 2,
  jitter: true,
};

const DEFAULT_PING_INTERVAL_MS = 15000;
const DEFAULT_FAILURE_THRESHOLD = 2;

// Node.js network errors plus the PostgreSQL SQLSTATEs for a server that is shutting
// down (57P01, 57P02), not accepting connections yet (57P03) or out of connection slots (53300)
const TRANSIENT_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'EPIPE',
  '57P01',
  '57P02',
  '57P03',
  '53300',
]);

// pg and pg-pool report these connection failures without an error code
const TRANSIENT_MESSAGE_PATTERNS = [
  /^connection terminated/i, // includes "...due to connection timeout" (what a stopped server produces)
  /^timeout exceeded when trying to connect/i,
  /^client has encountered a connection error and is not queryable/i,
  /^query read timeout/i, // the server did not answer within the pool's query_timeout
];

const MAX_CAUSE_DEPTH = 3;

// SQLSTATE class 08 is "connection exception", except 08P01 (protocol violation), which is a bug
const isConnectionException = (code: string) => code.startsWith('08') && code !== '08P01';

/**
 * Whether the error means "the database cannot be reached right now" (as opposed
 * to a problem retrying cannot fix, such as bad credentials or invalid SQL).
 */
export function isTransientDatabaseError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== 'object' || depth > MAX_CAUSE_DEPTH) {
    return false;
  }

  const { code, message, cause, errors } = error as {
    code?: unknown;
    message?: unknown;
    cause?: unknown;
    errors?: unknown;
  };

  if (typeof code === 'string' && (TRANSIENT_ERROR_CODES.has(code) || isConnectionException(code))) {
    return true;
  }

  if (typeof message === 'string' && TRANSIENT_MESSAGE_PATTERNS.some((pattern) => pattern.test(message))) {
    return true;
  }

  // AggregateError (Node.js happy eyeballs) and wrapped errors carry the real cause
  const nested = [cause, ...(Array.isArray(errors) ? errors : [])];
  return nested.some((inner) => isTransientDatabaseError(inner, depth + 1));
}

export class DatabaseSupervisor {
  private status: DatabaseState = 'starting';
  private consecutiveFailures = 0;
  private startPromise: Promise<void> | null = null;
  private pingTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  private readonly initialize: () => Promise<unknown>;
  private readonly ping: () => Promise<unknown>;
  private readonly retryConfig: Partial<RetryConfig>;
  private readonly pingIntervalMs: number;
  private readonly failureThreshold: number;

  constructor(options: DatabaseSupervisorOptions) {
    this.initialize = options.initialize;
    this.ping = options.ping;
    this.retryConfig = { ...DEFAULT_RETRY_CONFIG, ...options.retryConfig };
    this.pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
    this.failureThreshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
  }

  get state(): DatabaseState {
    return this.status;
  }

  /** The schema is in place (even if the database is currently unreachable). */
  get isInitialized(): boolean {
    return this.status !== 'starting';
  }

  get isHealthy(): boolean {
    return this.status === 'ready';
  }

  /**
   * Initializes the database in the background. Resolves once the schema is in
   * place; rejects only for errors that retrying cannot fix.
   */
  start(): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = this.initializeWithRetry();
    }
    return this.startPromise;
  }

  /** Stops the health pings. A start() still retrying rejects after its next failed attempt. */
  stop(): void {
    this.stopped = true;
    if (this.pingTimer) {
      clearTimeout(this.pingTimer);
      this.pingTimer = null;
    }
  }

  /** Runs one health ping and updates the state. Never rejects. */
  async checkNow(): Promise<void> {
    try {
      await this.ping();
      this.consecutiveFailures = 0;
      if (this.status === 'unavailable') {
        this.status = 'ready';
        console.log('✓ Database connection restored');
      }
    } catch (error) {
      this.consecutiveFailures++;
      if (this.status === 'ready' && this.consecutiveFailures >= this.failureThreshold) {
        this.status = 'unavailable';
        console.error(
          `✗ Database unavailable after ${this.consecutiveFailures} failed health checks:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  }

  private async initializeWithRetry(): Promise<void> {
    await retry(
      () => this.initialize(),
      {
        ...this.retryConfig,
        shouldRetry: (error) => !this.stopped && isTransientDatabaseError(error),
      },
      (event) => {
        if (event.type === 'retry') {
          console.warn(
            `⏳ Database not reachable (attempt ${event.attempt}): ${event.error?.message}. Retrying in ${event.delay}ms`,
          );
        }
      },
    );

    this.status = 'ready';
    console.log('✓ Database ready');
    this.schedulePing();
  }

  private schedulePing(): void {
    if (this.stopped) {
      return;
    }

    this.pingTimer = setTimeout(async () => {
      await this.checkNow();
      this.schedulePing();
    }, this.pingIntervalMs);
    // Never keep the process alive just for health pings
    this.pingTimer.unref?.();
  }
}
