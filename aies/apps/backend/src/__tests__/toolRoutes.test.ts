import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { parseEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { signAccessToken } from '../utils/jwt.js';

const silentLogger = createLogger('silent', 'test');
const JWT_SECRET = 'a'.repeat(32);
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

function buildApp() {
  const env = parseEnv({
    NODE_ENV: 'test',
    PORT: '3001',
    JWT_ACCESS_SECRET: JWT_SECRET,
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
    DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
    REDIS_URL: 'redis://localhost:6379',
    OAUTH_ALEXA_CLIENT_SECRET: 'c'.repeat(24),
    GEMINI_API_KEY: 'test-key',
  });

  const mockFetch = vi.fn(async (): Promise<Response> => {
    return new Response(
      JSON.stringify({ amount: 1, base: 'USD', date: '2026-12-11', rates: { INR: 84.2 } }),
      { status: 200 },
    );
  });

  return createApp({
    env,
    logger: silentLogger,
    healthDeps: {
      checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 1 }),
      checkRedis: async () => ({ connected: true, latencyMs: 1 }),
    },
    toolDeps: {
      fetchFn: mockFetch as typeof globalThis.fetch,
    },
  });
}

describe('Phase 6 – Authenticated Tool HTTP Endpoints (/api/v1/tools/*)', () => {
  it('blocks unauthenticated access to all /api/v1/tools endpoints with 401', async () => {
    const app = buildApp();
    expect((await request(app).get('/api/v1/tools')).status).toBe(401);
    expect(
      (await request(app).post('/api/v1/tools/execute').send({ toolId: 'currency.frankfurter' }))
        .status,
    ).toBe(401);
    expect((await request(app).get('/api/v1/tools/executions')).status).toBe(401);
  });

  it('supports tool discovery, execution, audit log retrieval, and cross-user isolation', async () => {
    const app = buildApp();
    const tokenA = signAccessToken({ sub: USER_A, role: 'user' }, JWT_SECRET);
    const tokenB = signAccessToken({ sub: USER_B, role: 'user' }, JWT_SECRET);

    // 1. Discover tools
    const listRes = await request(app)
      .get('/api/v1/tools')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.length).toBeGreaterThanOrEqual(4);

    const singleTool = await request(app)
      .get('/api/v1/tools/currency.frankfurter')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(singleTool.status).toBe(200);
    expect(singleTool.body.data.name).toBe('get_exchange_rate');

    const missingTool = await request(app)
      .get('/api/v1/tools/unknown.tool')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(missingTool.status).toBe(404);

    // 2. Execute currency tool
    const execRes = await request(app)
      .post('/api/v1/tools/execute')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        toolId: 'currency.frankfurter',
        arguments: { amount: 500, from: 'USD', to: 'INR' },
        channel: 'web',
      });
    expect(execRes.status).toBe(200);
    expect(execRes.body.data.success).toBe(true);
    expect(execRes.body.data.data.convertedAmount).toBe(42100);
    const executionId = execRes.body.data.executionId as string;

    // 3. List executions scoped strictly to User A vs User B
    const listExecA = await request(app)
      .get('/api/v1/tools/executions')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listExecA.status).toBe(200);
    expect(listExecA.body.data).toHaveLength(1);

    const listExecB = await request(app)
      .get('/api/v1/tools/executions')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(listExecB.status).toBe(200);
    expect(listExecB.body.data).toHaveLength(0);

    // 4. Cross-user GET execution rejected with 403
    const crossGet = await request(app)
      .get(`/api/v1/tools/executions/${executionId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossGet.status).toBe(403);

    // 5. Owner GET execution succeeds
    const ownGet = await request(app)
      .get(`/api/v1/tools/executions/${executionId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(ownGet.status).toBe(200);
    expect(ownGet.body.data.executionId).toBe(executionId);
    expect(ownGet.body.data.status).toBe('success');
  });
});
