import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { GeminiGenerationParams, GeminiRawResult, IGeminiClient } from '../ai/index.js';
import { createApp } from '../app.js';
import { parseEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { signAccessToken } from '../utils/jwt.js';

const silentLogger = createLogger('silent', 'test');
const JWT_SECRET = 'a'.repeat(32);
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

function buildTestApp() {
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

  const mockGemini: IGeminiClient = {
    isConfigured: () => true,
    generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
      text: `Assistant reply to: ${params.prompt}`,
      model: params.model,
      durationMs: 30,
      usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 12, totalTokenCount: 42 },
    })),
  };

  return createApp({
    env,
    logger: silentLogger,
    healthDeps: {
      checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 2 }),
      checkRedis: async () => ({ connected: true, latencyMs: 1 }),
    },
    aiDeps: { geminiClient: mockGemini },
  });
}

describe('Phase 4 – Authenticated Conversation HTTP Routes (/api/v1/chat/*)', () => {
  it('blocks unauthenticated access to all /api/v1/chat endpoints with 401', async () => {
    const app = buildTestApp();

    const postRes = await request(app).post('/api/v1/chat').send({ message: 'Hello' });
    expect(postRes.status).toBe(401);
    expect(postRes.body.error.code).toBe('UNAUTHORIZED');

    const listRes = await request(app).get('/api/v1/chat/sessions');
    expect(listRes.status).toBe(401);

    const invalidTokenRes = await request(app)
      .get('/api/v1/chat/sessions')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(invalidTokenRes.status).toBe(401);
  });

  it('supports full authenticated session CRUD, pagination, idempotency header, validation, and cross-user isolation', async () => {
    const app = buildTestApp();
    const tokenA = signAccessToken({ sub: USER_A, role: 'user' }, JWT_SECRET);
    const tokenB = signAccessToken({ sub: USER_B, role: 'user' }, JWT_SECRET);

    // 1. Create session via POST /api/v1/chat
    const chat1 = await request(app)
      .post('/api/v1/chat')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('Idempotency-Key', 'idem-123')
      .send({ message: 'What is Kubernetes?', channel: 'web' });

    expect(chat1.status).toBe(200);
    expect(chat1.body.success).toBe(true);
    const sessionId = chat1.body.data.sessionId as string;
    expect(sessionId).toBeDefined();

    // 2. Idempotent replay returns exact prior response
    const chat1Replay = await request(app)
      .post('/api/v1/chat')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('Idempotency-Key', 'idem-123')
      .send({ sessionId, message: 'What is Kubernetes?', channel: 'web' });
    expect(chat1Replay.status).toBe(200);
    expect(chat1Replay.body.data.idempotentReplay).toBe(true);
    expect(chat1Replay.body.data.messageId).toBe(chat1.body.data.messageId);

    // 3. List sessions scoped to User A vs User B
    const listA = await request(app)
      .get('/api/v1/chat/sessions')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listA.status).toBe(200);
    expect(listA.body.data).toHaveLength(1);
    expect(listA.body.meta.total).toBe(1);

    const listB = await request(app)
      .get('/api/v1/chat/sessions')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(listB.status).toBe(200);
    expect(listB.body.data).toHaveLength(0);

    // 4. Cross-user GET session & messages rejected with 403
    const crossGet = await request(app)
      .get(`/api/v1/chat/sessions/${sessionId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossGet.status).toBe(403);

    const crossMsgs = await request(app)
      .get(`/api/v1/chat/sessions/${sessionId}/messages`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(crossMsgs.status).toBe(403);

    // 5. Invalid UUID param rejected with 400 VALIDATION_ERROR
    const badUuid = await request(app)
      .get('/api/v1/chat/sessions/not-a-uuid')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(badUuid.status).toBe(400);
    expect(badUuid.body.error.code).toBe('VALIDATION_ERROR');

    // 6. Owner fetches session & messages
    const getOwn = await request(app)
      .get(`/api/v1/chat/sessions/${sessionId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getOwn.status).toBe(200);
    expect(getOwn.body.data.id).toBe(sessionId);

    const getMsgs = await request(app)
      .get(`/api/v1/chat/sessions/${sessionId}/messages?page=1&limit=10`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getMsgs.status).toBe(200);
    expect(getMsgs.body.data).toHaveLength(2);
    expect(getMsgs.body.meta.total).toBe(2);

    // 7. Terminate session via DELETE /api/v1/chat/sessions/:sessionId
    const delRes = await request(app)
      .delete(`/api/v1/chat/sessions/${sessionId}`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.data.terminated).toBe(true);

    // 8. Sending message to terminated session returns 410 SESSION_ENDED
    const afterDel = await request(app)
      .post('/api/v1/chat')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ sessionId, message: 'Can I still talk?' });
    expect(afterDel.status).toBe(410);
    expect(afterDel.body.error.code).toBe('SESSION_ENDED');
  });
});
