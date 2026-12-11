import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { parseEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';

const testLogger = createLogger('silent', 'test');

function buildTestEnv(overrides: Record<string, string> = {}) {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '3001',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
    DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
    REDIS_URL: 'redis://localhost:6379',
    OAUTH_ALEXA_CLIENT_SECRET: 'c'.repeat(24),
    GEMINI_API_KEY: 'test-gemini-key',
    ...overrides,
  });
}

describe('Baseline health & system endpoints', () => {
  it('returns 200 healthy when Postgres (+pgvector), Redis, and Gemini key are ready', async () => {
    const app = createApp({
      env: buildTestEnv(),
      logger: testLogger,
      healthDeps: {
        checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 4 }),
        checkRedis: async () => ({ connected: true, latencyMs: 2 }),
      },
    });

    const res = await request(app).get('/api/v1/system/health');
    expect(res.status).toBe(200);
    expect(res.headers['x-correlation-id']).toBeDefined();
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('healthy');
    expect(res.body.data.alexaDeadlineMs).toBe(6000);
    expect(res.body.data.components.postgres.status).toBe('up');
    expect(res.body.data.components.postgres.pgvectorEnabled).toBe(true);
    expect(res.body.data.components.redis.status).toBe('up');
    expect(res.body.data.components.gemini.status).toBe('up');
  });

  it('returns 200 degraded when Redis is down or Gemini API key is unconfigured', async () => {
    const app = createApp({
      env: buildTestEnv({ GEMINI_API_KEY: '' }),
      logger: testLogger,
      healthDeps: {
        checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 5 }),
        checkRedis: async () => ({ connected: false, latencyMs: 2500, error: 'ECONNREFUSED' }),
      },
    });

    const res = await request(app).get('/api/v1/system/health');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('degraded');
    expect(res.body.data.components.redis.status).toBe('down');
    expect(res.body.data.components.gemini.status).toBe('unconfigured');
  });

  it('returns 503 unhealthy when PostgreSQL is unreachable', async () => {
    const app = createApp({
      env: buildTestEnv(),
      logger: testLogger,
      healthDeps: {
        checkPostgres: async () => ({
          connected: false,
          pgvectorEnabled: false,
          latencyMs: 3000,
          error: 'Connection refused',
        }),
        checkRedis: async () => ({ connected: true, latencyMs: 1 }),
      },
    });

    const res = await request(app).get('/api/v1/system/health');
    expect(res.status).toBe(503);
    expect(res.body.data.status).toBe('unhealthy');
    expect(res.body.data.components.postgres.status).toBe('down');
  });

  it('returns 200 alive on /api/v1/system/live and 404 JSON envelope on unknown routes', async () => {
    const app = createApp({
      env: buildTestEnv(),
      logger: testLogger,
      healthDeps: {
        checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 1 }),
        checkRedis: async () => ({ connected: true, latencyMs: 1 }),
      },
    });

    const liveRes = await request(app).get('/api/v1/system/live');
    expect(liveRes.status).toBe(200);
    expect(liveRes.body.data.status).toBe('alive');

    const missingRes = await request(app).get('/api/v1/does-not-exist');
    expect(missingRes.status).toBe(404);
    expect(missingRes.body.success).toBe(false);
    expect(missingRes.body.error.code).toBe('NOT_FOUND');
    expect(missingRes.body.error.correlationId).toBeDefined();
  });
});
