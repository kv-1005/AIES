import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { parseEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import type { EmbeddingResult, IEmbeddingClient } from '../memory/index.js';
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

  const embeddingClient: IEmbeddingClient = {
    isConfigured: () => true,
    getExpectedDimensions: () => 768,
    embedText: vi.fn(async (text: string): Promise<EmbeddingResult> => {
      const vec = new Array<number>(768).fill(0);
      vec[text.toLowerCase().includes('python') ? 0 : 1] = 1;
      return { values: vec, model: 'gemini-embedding-001', dimensions: 768, cached: false, durationMs: 4 };
    }),
  };

  return createApp({
    env,
    logger: silentLogger,
    healthDeps: {
      checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 1 }),
      checkRedis: async () => ({ connected: true, latencyMs: 1 }),
    },
    memoryDeps: { embeddingClient },
  });
}

describe('Phase 5 – Authenticated Memory HTTP Endpoints (/api/v1/memory/*)', () => {
  it('blocks unauthenticated access to all memory endpoints with 401', async () => {
    const app = buildApp();
    expect((await request(app).get('/api/v1/memory')).status).toBe(401);
    expect((await request(app).post('/api/v1/memory').send({ content: 'Test' })).status).toBe(401);
    expect((await request(app).get('/api/v1/memory/consent')).status).toBe(401);
    expect((await request(app).get('/api/v1/memory/export')).status).toBe(401);
  });

  it('supports full consent, create, list, semantic search, get, patch, export, delete, clear, and cross-user isolation', async () => {
    const app = buildApp();
    const tokenA = signAccessToken({ sub: USER_A, role: 'user' }, JWT_SECRET);
    const tokenB = signAccessToken({ sub: USER_B, role: 'user' }, JWT_SECRET);

    // 1. Default consent is opt-in false; POST /api/v1/memory blocked with 403
    const consentInit = await request(app)
      .get('/api/v1/memory/consent')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(consentInit.status).toBe(200);
    expect(consentInit.body.data.explicitConsentGranted).toBe(false);

    const blockedCreate = await request(app)
      .post('/api/v1/memory')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ content: 'I love building Python AI tools', category: 'PROFESSIONAL_INTEREST' });
    expect(blockedCreate.status).toBe(403);
    expect(blockedCreate.body.error.code).toBe('MEMORY_CONSENT_REQUIRED');

    // 2. Grant consent via POST /api/v1/memory/consent
    const grantRes = await request(app)
      .post('/api/v1/memory/consent')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ memoryEnabled: true, explicitConsentGranted: true, retentionDays: 180 });
    expect(grantRes.status).toBe(200);
    expect(grantRes.body.data.consent.memoryEnabled).toBe(true);

    // 3. Create memory
    const createRes = await request(app)
      .post('/api/v1/memory')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ content: 'I love building Python AI tools', category: 'PROFESSIONAL_INTEREST' });
    expect(createRes.status).toBe(201);
    const memoryId = createRes.body.data.memory.id as string;
    expect(createRes.body.data.memory.embedding).toBeUndefined();

    // 4. List & Search
    const listRes = await request(app)
      .get('/api/v1/memory?category=PROFESSIONAL_INTEREST')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);

    const searchRes = await request(app)
      .get('/api/v1/memory/search?q=python')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data).toHaveLength(1);
    expect(searchRes.body.data[0].memory.id).toBe(memoryId);

    // 5. Cross-user GET / PATCH / DELETE rejected with 403
    expect(
      (await request(app).get(`/api/v1/memory/${memoryId}`).set('Authorization', `Bearer ${tokenB}`)).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .patch(`/api/v1/memory/${memoryId}`)
          .set('Authorization', `Bearer ${tokenB}`)
          .send({ content: 'Hijacked' })
      ).status,
    ).toBe(403);
    expect(
      (await request(app).delete(`/api/v1/memory/${memoryId}`).set('Authorization', `Bearer ${tokenB}`)).status,
    ).toBe(403);

    // 6. Owner PATCH & Export
    const patchRes = await request(app)
      .patch(`/api/v1/memory/${memoryId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ content: 'I build Python and TypeScript AI tools' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.content).toContain('TypeScript');

    const exportRes = await request(app)
      .get('/api/v1/memory/export')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.body.data.totalMemories).toBe(1);

    // 7. Owner DELETE single & DELETE all
    const delSingle = await request(app)
      .delete(`/api/v1/memory/${memoryId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(delSingle.status).toBe(200);
    expect(delSingle.body.data.deleted).toBe(true);

    const clearAll = await request(app)
      .delete('/api/v1/memory')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(clearAll.status).toBe(200);
    expect(clearAll.body.data.deletedCount).toBe(0);
  });
});
