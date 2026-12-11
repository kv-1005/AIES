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

function buildEnv() {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '3001',
    JWT_ACCESS_SECRET: JWT_SECRET,
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
    DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
    REDIS_URL: 'redis://localhost:6379',
    OAUTH_ALEXA_CLIENT_SECRET: 'c'.repeat(24),
    GEMINI_API_KEY: 'test-key-for-di',
  });
}

describe('Phase 3 – AI HTTP API endpoints (/api/v1/ai/*)', () => {
  it('POST /api/v1/ai/generate validates input with Zod and returns structured intelligence response', async () => {
    const mockClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
        text: 'Water boils at 100 degrees Celsius at standard atmospheric pressure.',
        model: params.model,
        durationMs: 95,
        usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 14, totalTokenCount: 94 },
      })),
    };

    const app = createApp({
      env: buildEnv(),
      logger: silentLogger,
      healthDeps: {
        checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 2 }),
        checkRedis: async () => ({ connected: true, latencyMs: 1 }),
      },
      aiDeps: {
        geminiClient: mockClient,
      },
    });

    const token = signAccessToken({ sub: USER_A, role: 'user' }, JWT_SECRET);

    // Unauthenticated access MUST be blocked (Phase 8 production security)
    const unauthGen = await request(app).post('/api/v1/ai/generate').send({ prompt: 'Hello' });
    expect(unauthGen.status).toBe(401);
    expect((await request(app).get('/api/v1/ai/models')).status).toBe(401);
    expect((await request(app).get('/api/v1/ai/usage')).status).toBe(401);

    // Invalid empty prompt -> 400 VALIDATION_ERROR
    const invalidRes = await request(app)
      .post('/api/v1/ai/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ prompt: '   ' });
    expect(invalidRes.status).toBe(400);
    expect(invalidRes.body.success).toBe(false);
    expect(invalidRes.body.error.code).toBe('VALIDATION_ERROR');

    // Disallowed model override -> 400 INVALID_MODEL_SELECTION
    const badModelRes = await request(app)
      .post('/api/v1/ai/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ prompt: 'Hi', modelOverride: 'unknown-unapproved-model' });
    expect(badModelRes.status).toBe(400);
    expect(badModelRes.body.error.code).toBe('INVALID_MODEL_SELECTION');

    // Valid Alexa voice request
    const okRes = await request(app)
      .post('/api/v1/ai/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({
        prompt: 'At what temperature does water boil?',
        channel: 'alexa',
        mode: 'quick',
      });

    expect(okRes.status).toBe(200);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.data.status).toBe('success');
    expect(okRes.body.data.modelId).toBe('gemini-3.5-flash-lite');
    expect(okRes.body.data.ssmlValid).toBe(true);
    expect(okRes.body.data.usage.totalTokens).toBe(94);

    // Inspect GET /api/v1/ai/models
    const modelsRes = await request(app)
      .get('/api/v1/ai/models')
      .set('Authorization', `Bearer ${token}`);
    expect(modelsRes.status).toBe(200);
    expect(modelsRes.body.data.models.defaultModel).toBe('gemini-3.8-flash');
    expect(modelsRes.body.data.budgets.alexaMaxLatencyMs).toBe(6000);
    expect(modelsRes.body.data.circuitBreakers[0].state).toBe('CLOSED');

    // Inspect GET /api/v1/ai/usage
    const usageRes = await request(app)
      .get('/api/v1/ai/usage')
      .set('Authorization', `Bearer ${token}`);
    expect(usageRes.status).toBe(200);
    expect(usageRes.body.data.totalRequests).toBe(1);
    expect(usageRes.body.data.dailyTokensUsed).toBe(94);
  });
});
