/**
 * Database Availability Middleware
 *
 * Express handlers that expose and enforce the database state tracked by the
 * DatabaseSupervisor:
 * - /api/health: liveness plus the database state (always HTTP 200)
 * - /api/ready: readiness (HTTP 503 until the database is reachable)
 * - a gate that answers 503 until the schema is initialized
 * - an error handler that turns "database unreachable" errors into 503
 *
 * @module middleware/databaseAvailability
 */

import type { NextFunction, Request, Response } from 'express';
import { isTransientDatabaseError } from '../database/supervisor.js';

/** What the handlers need to know; satisfied by DatabaseSupervisor. */
export interface DatabaseStatus {
  readonly isInitialized: boolean;
  readonly isHealthy: boolean;
}

const RETRY_AFTER_SECONDS = 5;

export function sendDatabaseUnavailable(res: Response): void {
  res.set('Retry-After', String(RETRY_AFTER_SECONDS));
  res.status(503).json({
    error: 'Service Unavailable',
    code: 'DATABASE_UNAVAILABLE',
    message: 'The database is currently unavailable. Please retry shortly.',
  });
}

/**
 * Always answers 200: the container's liveness probe uses this endpoint, and a
 * database outage must not get a healthy process restarted. The outage is
 * reported in the body instead.
 */
export const createHealthHandler = (database: DatabaseStatus) => (_req: Request, res: Response): void => {
  res.json({
    status: database.isHealthy ? 'healthy' : 'degraded',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
    uptime: process.uptime(),
    dependencies: {
      database: database.isHealthy ? 'healthy' : 'unhealthy',
    },
  });
};

/** Answers 503 until the database is reachable, so traffic is only routed to instances that can serve it. */
export const createReadyHandler = (database: DatabaseStatus) => (_req: Request, res: Response): void => {
  res.status(database.isHealthy ? 200 : 503).json({
    status: database.isHealthy ? 'ready' : 'not_ready',
    timestamp: new Date().toISOString(),
    dependencies: {
      database: database.isHealthy ? 'healthy' : 'unhealthy',
    },
  });
};

/** Rejects requests with 503 until the schema is initialized, instead of failing on missing tables. */
export const requireDatabaseInitialized =
  (database: DatabaseStatus) =>
  (_req: Request, res: Response, next: NextFunction): void => {
    if (database.isInitialized) {
      next();
      return;
    }
    sendDatabaseUnavailable(res);
  };

/** Error middleware: "database unreachable" errors become 503, everything else falls through. */
export const databaseUnavailableErrorHandler = (
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  if (res.headersSent || !isTransientDatabaseError(err)) {
    next(err);
    return;
  }

  console.warn('Database unavailable while handling request:', err instanceof Error ? err.message : err);
  sendDatabaseUnavailable(res);
};
