import { DatabaseSupervisor, isTransientDatabaseError, type DatabaseSupervisorOptions } from '../database/supervisor.js';

const withCode = (code: string, message = 'boom') => Object.assign(new Error(message), { code });

// Real timers with tiny delays keep the retry loop fast without fake-timer plumbing
const fastRetry = { initialDelayMs: 1, maxDelayMs: 2, jitter: false };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const until = async (condition: () => boolean, timeoutMs = 2000) => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await sleep(2);
  }
};

describe('database supervisor', () => {
  const originalConsole = { log: console.log, warn: console.warn, error: console.error };

  beforeAll(() => {
    console.log = console.warn = console.error = () => {};
  });

  afterAll(() => {
    Object.assign(console, originalConsole);
  });

  // Every supervisor is stopped after its test, so a failing assertion cannot leave a retry loop or ping timer running
  const supervisors: DatabaseSupervisor[] = [];

  const createSupervisor = (options: DatabaseSupervisorOptions) => {
    const supervisor = new DatabaseSupervisor({ retryConfig: fastRetry, ...options });
    supervisors.push(supervisor);
    return supervisor;
  };

  afterEach(() => {
    supervisors.splice(0).forEach((supervisor) => supervisor.stop());
  });

  describe('isTransientDatabaseError', () => {
    it.each([
      ['a refused connection', withCode('ECONNREFUSED', 'connect ECONNREFUSED 10.0.0.4:5432')],
      ['a server shutting down (57P01)', withCode('57P01', 'terminating connection due to administrator command')],
      ['a server still starting up (57P03)', withCode('57P03', 'the database system is starting up')],
      ['a connection exception (class 08)', withCode('08006', 'connection failure')],
      ['a connect timeout, as raised for a stopped server', new Error('Connection terminated due to connection timeout')],
      ['an exhausted pool', new Error('timeout exceeded when trying to connect')],
      ['a connection dropped mid-query', new Error('Connection terminated unexpectedly')],
      ['a query that got no answer in time', new Error('Query read timeout')],
      ['a wrapped network error', new Error('query failed', { cause: withCode('ETIMEDOUT') })],
      ['an AggregateError from a dual-stack connect', new AggregateError([withCode('ECONNREFUSED'), withCode('ECONNREFUSED')])],
    ])('treats %s as transient', (_description, error) => {
      expect(isTransientDatabaseError(error)).toBe(true);
    });

    it.each([
      ['invalid credentials', withCode('28P01', 'password authentication failed for user "postgres"')],
      ['a missing database', withCode('3D000', 'database "nba_stats" does not exist')],
      ['a SQL error', withCode('42P01', 'relation "teams" does not exist')],
      ['a protocol violation (a bug, not an outage)', withCode('08P01', 'bind message supplies 3 parameters, but prepared statement "" requires 2')],
      ['an unknown host', withCode('ENOTFOUND', 'getaddrinfo ENOTFOUND db.example.com')],
      ['an external API failure', new Error('External API not responding')],
      ['a generic error', new Error('boom')],
      ['a non-error value', 'ECONNREFUSED'],
      ['no error', null],
    ])('does not treat %s as transient', (_description, error) => {
      expect(isTransientDatabaseError(error)).toBe(false);
    });
  });

  describe('startup', () => {
    it('becomes ready once the schema is initialized', async () => {
      const supervisor = createSupervisor({
        initialize: async () => {},
        ping: async () => {},
      });

      expect(supervisor.state).toBe('starting');
      expect(supervisor.isInitialized).toBe(false);

      await supervisor.start();

      expect(supervisor.state).toBe('ready');
      expect(supervisor.isInitialized).toBe(true);
      expect(supervisor.isHealthy).toBe(true);
    });

    it('keeps retrying while the database is unreachable instead of failing', async () => {
      let databaseUp = false;
      let attempts = 0;
      const supervisor = createSupervisor({
        initialize: async () => {
          attempts++;
          if (!databaseUp) {
            throw new Error('Connection terminated due to connection timeout');
          }
        },
        ping: async () => {},
      });

      const started = supervisor.start();
      // If an assertion below fails, the supervisor is stopped afterwards and start() rejects;
      // handle that rejection right away so it cannot surface as an unhandled one
      started.catch(() => {});
      await until(() => attempts >= 4);
      expect(supervisor.state).toBe('starting');

      databaseUp = true;
      await started;

      expect(supervisor.state).toBe('ready');
    });

    it('fails fast on errors that retrying cannot fix', async () => {
      let attempts = 0;
      const supervisor = createSupervisor({
        initialize: async () => {
          attempts++;
          throw withCode('28P01', 'password authentication failed for user "postgres"');
        },
        ping: async () => {},
      });

      await expect(supervisor.start()).rejects.toThrow('password authentication failed');

      expect(attempts).toBe(1);
      expect(supervisor.state).toBe('starting');
    });
  });

  describe('health pings', () => {
    it('reports the database as unavailable after repeated failures and recovers', async () => {
      let databaseUp = true;
      const supervisor = createSupervisor({
        initialize: async () => {},
        ping: async () => {
          if (!databaseUp) {
            throw new Error('Connection terminated unexpectedly');
          }
        },
        failureThreshold: 2,
        pingIntervalMs: 60000,
      });
      await supervisor.start();

      databaseUp = false;
      await supervisor.checkNow();
      expect(supervisor.state).toBe('ready');

      await supervisor.checkNow();
      expect(supervisor.state).toBe('unavailable');
      expect(supervisor.isHealthy).toBe(false);
      expect(supervisor.isInitialized).toBe(true);

      databaseUp = true;
      await supervisor.checkNow();
      expect(supervisor.state).toBe('ready');
    });

    it('pings in the background until stopped', async () => {
      let pings = 0;
      const supervisor = createSupervisor({
        initialize: async () => {},
        ping: async () => {
          pings++;
        },
        pingIntervalMs: 5,
      });
      await supervisor.start();

      await until(() => pings >= 3);
      supervisor.stop();
      await sleep(30);
      const pingsAfterStop = pings;
      await sleep(30);

      expect(pings).toBe(pingsAfterStop);
    });
  });
});
