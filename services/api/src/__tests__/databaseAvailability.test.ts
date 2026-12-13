import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import {
  createHealthHandler,
  createReadyHandler,
  databaseUnavailableErrorHandler,
  requireDatabaseInitialized,
  type DatabaseStatus,
} from '../middleware/databaseAvailability.js';

// Mirrors the order in which server.js registers these handlers
const buildApp = (database: DatabaseStatus) => {
  const app = express();
  app.get('/api/health', createHealthHandler(database));
  app.get('/api/ready', createReadyHandler(database));
  app.use('/api/v1', requireDatabaseInitialized(database));
  app.get('/api/v1/teams', (_req: Request, res: Response) => {
    res.json({ data: [] });
  });
  app.get('/api/v1/connection-failure', (_req: Request, _res: Response, next: NextFunction) => {
    next(new Error('Connection terminated due to connection timeout'));
  });
  app.get('/api/v1/other-failure', (_req: Request, _res: Response, next: NextFunction) => {
    next(new Error('something else broke'));
  });
  app.use(databaseUnavailableErrorHandler);
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: err.message });
  });
  return app;
};

const starting: DatabaseStatus = { isInitialized: false, isHealthy: false };
const ready: DatabaseStatus = { isInitialized: true, isHealthy: true };
const outage: DatabaseStatus = { isInitialized: true, isHealthy: false };

describe('database availability middleware', () => {
  const originalWarn = console.warn;

  beforeAll(() => {
    console.warn = () => {};
  });

  afterAll(() => {
    console.warn = originalWarn;
  });

  describe('GET /api/health', () => {
    it('reports a healthy database', async () => {
      const res = await request(buildApp(ready)).get('/api/health');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('healthy');
      expect(res.body.dependencies).toEqual({ database: 'healthy' });
    });

    it('stays 200 but reports degraded while the database is down, so the liveness probe keeps passing', async () => {
      for (const database of [starting, outage]) {
        const res = await request(buildApp(database)).get('/api/health');

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('degraded');
        expect(res.body.dependencies).toEqual({ database: 'unhealthy' });
      }
    });
  });

  describe('GET /api/ready', () => {
    it('is 200 when the database is reachable', async () => {
      const res = await request(buildApp(ready)).get('/api/ready');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ready');
    });

    it('is 503 while the database is not reachable', async () => {
      for (const database of [starting, outage]) {
        const res = await request(buildApp(database)).get('/api/ready');

        expect(res.status).toBe(503);
        expect(res.body.status).toBe('not_ready');
      }
    });
  });

  describe('data endpoints', () => {
    it('answer 503 with Retry-After until the schema is initialized', async () => {
      const res = await request(buildApp(starting)).get('/api/v1/teams');

      expect(res.status).toBe(503);
      expect(res.headers['retry-after']).toBe('5');
      expect(res.body).toMatchObject({ error: 'Service Unavailable', code: 'DATABASE_UNAVAILABLE' });
    });

    it('are served once the schema is initialized', async () => {
      const res = await request(buildApp(ready)).get('/api/v1/teams');

      expect(res.status).toBe(200);
    });

    it('turn a database connection failure into 503 instead of 500', async () => {
      const res = await request(buildApp(outage)).get('/api/v1/connection-failure');

      expect(res.status).toBe(503);
      expect(res.headers['retry-after']).toBe('5');
      expect(res.body.code).toBe('DATABASE_UNAVAILABLE');
    });

    it('leave unrelated errors to the regular error handler', async () => {
      const res = await request(buildApp(outage)).get('/api/v1/other-failure');

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: 'something else broke' });
    });
  });
});
