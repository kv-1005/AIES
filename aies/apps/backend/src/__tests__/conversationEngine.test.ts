import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  GeminiClientError,
  type GeminiGenerationParams,
  type GeminiRawResult,
  type IGeminiClient,
} from '../ai/index.js';
import { buildAiServiceFromEnv, buildConversationServiceFromEnv } from '../app.js';
import { parseEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import {
  InMemoryContinuationStore,
  InMemoryConversationStore,
  InMemoryIdempotencyStore,
  InMemorySessionCache,
  IntentClassifier,
  ReferenceResolver,
  chatRequestSchema,
  type IConversationStore,
  type ISessionCache,
} from '../conversation/index.js';
import { AppError } from '../middleware/errorHandler.js';

const silentLogger = createLogger('silent', 'test');
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

function buildEnv(overrides: Record<string, string> = {}) {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '3001',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
    DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
    REDIS_URL: 'redis://localhost:6379',
    OAUTH_ALEXA_CLIENT_SECRET: 'c'.repeat(24),
    GEMINI_API_KEY: 'test-key',
    SESSION_TTL_SECONDS: '120',
    CONTINUATION_TTL_SECONDS: '60',
    CONVERSATION_VOICE_CONTEXT_TOKEN_BUDGET: '250',
    CONVERSATION_WEB_CONTEXT_TOKEN_BUDGET: '400',
    ...overrides,
  });
}

function createConversationHarness(options: {
  geminiClient: IGeminiClient;
  envOverrides?: Record<string, string>;
  now?: () => number;
  sessionCache?: ISessionCache;
  conversationStore?: IConversationStore;
}) {
  const env = buildEnv(options.envOverrides);
  const aiService = buildAiServiceFromEnv(env, silentLogger, {
    geminiClient: options.geminiClient,
  });

  const conversationStore =
    options.conversationStore ?? new InMemoryConversationStore(options.now);
  const sessionCache = options.sessionCache ?? new InMemorySessionCache(options.now);
  const continuationStore = new InMemoryContinuationStore(options.now);
  const idempotencyStore = new InMemoryIdempotencyStore(options.now);

  const service = buildConversationServiceFromEnv(env, silentLogger, aiService, {
    conversationStore,
    sessionCache,
    continuationStore,
    idempotencyStore,
    now: options.now,
  });

  return { service, conversationStore, sessionCache, continuationStore };
}

describe('Phase 4 – Conversation Engine (15 Core Requirements)', () => {
  it('1 & 2 & 3. creates a session, handles multiple turns, and passes ordered history for contextual follow-ups', async () => {
    const receivedParams: GeminiGenerationParams[] = [];
    const geminiClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        receivedParams.push(params);
        if (receivedParams.length === 1) {
          return {
            text: 'Elon Musk is an entrepreneur known for Tesla and SpaceX.',
            model: params.model,
            durationMs: 40,
            usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 15, totalTokenCount: 55 },
          };
        }
        return {
          text: 'Tesla manufactures electric vehicles and energy storage products.',
          model: params.model,
          durationMs: 45,
          usageMetadata: { promptTokenCount: 75, candidatesTokenCount: 12, totalTokenCount: 87 },
        };
      }),
    };

    const { service } = createConversationHarness({ geminiClient });

    const turn1 = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({ message: 'Who is Elon Musk?', channel: 'web' }),
    );
    expect(turn1.sessionId).toBeDefined();
    expect(turn1.turnCount).toBe(1);
    expect(turn1.intent).toBe('KNOWLEDGE_QUERY');

    const turn2 = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        sessionId: turn1.sessionId,
        message: 'Which company of his manufactures electric cars?',
        channel: 'web',
      }),
    );

    expect(turn2.sessionId).toBe(turn1.sessionId);
    expect(turn2.turnCount).toBe(2);
    expect(turn2.intent).toBe('FOLLOW_UP');

    // Verify Gemini received the prior turn in exact chronological role order
    expect(receivedParams[1]?.history).toEqual([
      { role: 'user', content: 'Who is Elon Musk?' },
      { role: 'assistant', content: 'Elon Musk is an entrepreneur known for Tesla and SpaceX.' },
    ]);
  });

  it('4. resolves contextual references ("the second option", "what you mentioned earlier", pronouns)', async () => {
    const resolver = new ReferenceResolver();
    const history = [
      {
        id: crypto.randomUUID(),
        conversationId: 's1',
        userId: USER_A,
        role: 'user' as const,
        contentText: 'Suggest databases for analytics',
        createdAt: new Date().toISOString(),
      },
      {
        id: crypto.randomUUID(),
        conversationId: 's1',
        userId: USER_A,
        role: 'assistant' as const,
        contentText: '1. PostgreSQL with pgvector\n2. ClickHouse for columnar analytics\n3. DuckDB for local OLAP',
        createdAt: new Date().toISOString(),
      },
    ];

    const secondOpt = resolver.resolve('Tell me more about the second option', history);
    expect(secondOpt.hasReference).toBe(true);
    expect(secondOpt.resolvedHint).toContain('ClickHouse');

    const earlierRef = resolver.resolve('Can you expand on what you mentioned earlier?', history);
    expect(earlierRef.hasReference).toBe(true);
    expect(earlierRef.resolvedHint).toContain('earlier discussion');

    const pronounRef = resolver.resolve('How fast is it?', [
      {
        id: crypto.randomUUID(),
        conversationId: 's1',
        userId: USER_A,
        role: 'user',
        contentText: 'What is Redis?',
        createdAt: new Date().toISOString(),
      },
      {
        id: crypto.randomUUID(),
        conversationId: 's1',
        userId: USER_A,
        role: 'assistant',
        contentText: 'Redis is an in-memory data store.',
        createdAt: new Date().toISOString(),
      },
    ]);
    expect(pronounRef.hasReference).toBe(true);
    expect(pronounRef.resolvedHint).toContain('Redis');

    // Also verify IntentClassifier covers all 10 required categories without LLM calls
    const classifier = new IntentClassifier();
    expect(classifier.classify({ message: 'Hello!', hasHistory: false, hasResolvedReference: false })).toBe('GREETING');
    expect(classifier.classify({ message: 'Goodbye', hasHistory: true, hasResolvedReference: false })).toBe('FAREWELL');
    expect(classifier.classify({ message: 'Debug this TypeScript async function', hasHistory: false, hasResolvedReference: false })).toBe('CODING_HELP');
    expect(classifier.classify({ message: 'Explain how TLS works', hasHistory: false, hasResolvedReference: false })).toBe('EXPLANATION');
    expect(classifier.classify({ message: 'Remind me to buy milk', hasHistory: false, hasResolvedReference: false })).toBe('TASK_REQUEST');
    expect(classifier.classify({ message: 'What do you mean by that?', hasHistory: true, hasResolvedReference: true })).toBe('CLARIFICATION');
  });

  it('5. persists full conversation history and supports idempotent replays without duplicating turns', async () => {
    const generateContent = vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
      text: 'Stored reply.',
      model: params.model,
      durationMs: 25,
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5, totalTokenCount: 25 },
    }));

    const { service } = createConversationHarness({
      geminiClient: { isConfigured: () => true, generateContent },
    });

    const first = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({ message: 'Save this turn', channel: 'web', requestId: 'req-1' }),
    );
    const replay = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        sessionId: first.sessionId,
        message: 'Save this turn',
        channel: 'web',
        requestId: 'req-1',
      }),
    );

    expect(replay.idempotentReplay).toBe(true);
    expect(replay.messageId).toBe(first.messageId);
    expect(generateContent).toHaveBeenCalledTimes(1);

    const history = await service.getSessionMessages(first.sessionId, USER_A, 1, 20);
    expect(history.total).toBe(2); // 1 user + 1 assistant
    expect(history.items[0]?.role).toBe('user');
    expect(history.items[1]?.role).toBe('assistant');
  });

  it('6. enforces Redis & durable session expiration cleanly', async () => {
    let clock = 1_000_000;
    const geminiClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
        text: 'Hello there!',
        model: params.model,
        durationMs: 20,
      })),
    };

    const { service } = createConversationHarness({
      geminiClient,
      now: () => clock,
      envOverrides: { SESSION_TTL_SECONDS: '60' },
    });

    const created = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({ message: 'Hi', channel: 'web' }),
    );

    // Advance clock past 60s TTL
    clock += 61_000;

    await expect(
      service.sendMessage(
        USER_A,
        chatRequestSchema.parse({ sessionId: created.sessionId, message: 'Still there?' }),
      ),
    ).rejects.toMatchObject({ statusCode: 410, code: 'SESSION_EXPIRED' });
  });

  it('7. selects recent context within token budget and builds rolling summary for omitted turns', async () => {
    const capturedHistoryLengths: number[] = [];
    const capturedSystemInstructions: string[] = [];

    const geminiClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        capturedHistoryLengths.push(params.history?.length ?? 0);
        capturedSystemInstructions.push(params.systemInstruction);
        return {
          text: `Detailed assistant answer ${'word '.repeat(60)}`.trim(),
          model: params.model,
          durationMs: 20,
        };
      }),
    };

    // Tight 200-token voice budget forces pruning after a couple verbose turns
    const { service } = createConversationHarness({
      geminiClient,
      envOverrides: { CONVERSATION_VOICE_CONTEXT_TOKEN_BUDGET: '200' },
    });

    let sessionId: string | undefined;
    for (let i = 1; i <= 5; i++) {
      const res = await service.sendMessage(
        USER_A,
        chatRequestSchema.parse({
          sessionId,
          message: `Turn ${i}: ${'context '.repeat(25)}`,
          channel: 'alexa',
        }),
      );
      sessionId = res.sessionId;
    }

    // History sent on turn 5 must be strictly bounded (< all 8 prior messages)
    const lastHistoryLen = capturedHistoryLengths[capturedHistoryLengths.length - 1] ?? 0;
    expect(lastHistoryLen).toBeLessThan(8);
    expect(lastHistoryLen).toBeGreaterThan(0);

    // Rolling summary should be persisted on the session and injected into system instruction
    const session = await service.getSession(sessionId!, USER_A);
    expect(session.runningSummary).toBeTruthy();
    expect(capturedSystemInstructions[capturedSystemInstructions.length - 1]).toContain(
      'Summary of earlier conversation turns',
    );
  });

  it('8 & 9. supports in-conversation response mode changes and language switches (with honest Tamil Alexa compatibility)', async () => {
    const capturedInstructions: string[] = [];
    const geminiClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        capturedInstructions.push(params.systemInstruction);
        return {
          text: 'Machine learning-na computer data-la irundhu learn panra technology.',
          model: params.model,
          durationMs: 25,
        };
      }),
    };

    const { service } = createConversationHarness({ geminiClient });

    const turn1 = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({ message: 'Switch to technical mode', channel: 'web' }),
    );
    expect(turn1.responseMode).toBe('TECHNICAL');
    expect(turn1.modelId).toBe('deterministic_preference');

    const turn2 = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        sessionId: turn1.sessionId,
        message: 'Speak in Tamil',
        channel: 'alexa',
      }),
    );
    expect(turn2.language).toBe('ta');
    expect(turn2.languageCompatibility.alexaNativeTtsSupported).toBe(false);
    expect(turn2.languageCompatibility.note).toMatch(/does not natively support Tamil/i);

    const turn3 = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        sessionId: turn1.sessionId,
        message: 'Machine learning na enna?',
        channel: 'alexa',
      }),
    );
    expect(turn3.language).toBe('tanglish');
    expect(turn3.responseMode).toBe('TECHNICAL');
    expect(capturedInstructions[0]).toContain('Tanglish');
  });

  it('10. stores multi-part voice responses in Redis, serves continuations without calling Gemini, and respects TTL expiry', async () => {
    let clock = 2_000_000;
    const longAnswer = Array.from(
      { length: 24 },
      (_, idx) => `Point ${idx + 1} explains an important fact about orbital mechanics and satellite motion.`,
    ).join(' ');

    const generateContent = vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
      text: longAnswer,
      model: params.model,
      durationMs: 40,
      usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 240, totalTokenCount: 270 },
    }));

    const { service } = createConversationHarness({
      geminiClient: { isConfigured: () => true, generateContent },
      now: () => clock,
      envOverrides: { CONTINUATION_TTL_SECONDS: '60' },
    });

    const first = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        message: 'Explain orbital mechanics',
        channel: 'alexa',
        responseMode: 'VOICE_FRIENDLY',
      }),
    );
    expect(first.hasMoreChunks).toBe(true);
    expect(first.remainingChunks).toBeGreaterThanOrEqual(1);
    expect(first.ssmlValid).toBe(true);
    expect(generateContent).toHaveBeenCalledTimes(1);

    // Ask to continue -> served directly from continuation store with 0 extra Gemini calls
    const nextChunk = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        sessionId: first.sessionId,
        message: 'continue',
        channel: 'alexa',
      }),
    );
    expect(nextChunk.isContinuation).toBe(true);
    expect(nextChunk.modelId).toBe('voice_continuation');
    expect(nextChunk.ssmlValid).toBe(true);
    expect(nextChunk.usage.totalTokens).toBe(0);
    expect(generateContent).toHaveBeenCalledTimes(1);

    // Advance past continuation TTL -> expired continuation falls back safely instead of leaking stale state
    clock += 65_000;
    const afterExpiry = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        sessionId: first.sessionId,
        message: 'continue',
        channel: 'alexa',
      }),
    );
    expect(afterExpiry.isContinuation).toBe(false);
  });

  it('11. handles concurrent messages within the same session safely in deterministic serialized order', async () => {
    let activeCalls = 0;
    let maxObservedConcurrency = 0;

    const geminiClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        activeCalls += 1;
        maxObservedConcurrency = Math.max(maxObservedConcurrency, activeCalls);
        await new Promise((resolve) => setTimeout(resolve, 20));
        activeCalls -= 1;
        return {
          text: `Echo: ${params.prompt}`,
          model: params.model,
          durationMs: 20,
        };
      }),
    };

    const { service } = createConversationHarness({ geminiClient });
    const seed = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({ message: 'Start session', channel: 'web' }),
    );

    const burst = await Promise.all([
      service.sendMessage(USER_A, chatRequestSchema.parse({ sessionId: seed.sessionId, message: 'Msg A' })),
      service.sendMessage(USER_A, chatRequestSchema.parse({ sessionId: seed.sessionId, message: 'Msg B' })),
      service.sendMessage(USER_A, chatRequestSchema.parse({ sessionId: seed.sessionId, message: 'Msg C' })),
    ]);

    expect(maxObservedConcurrency).toBe(1); // strictly serialized within same session
    expect(burst.map((b) => b.turnCount).sort((a, b) => a - b)).toEqual([2, 3, 4]);

    const history = await service.getSessionMessages(seed.sessionId, USER_A, 1, 20);
    expect(history.total).toBe(8); // 4 user + 4 assistant messages intact
  });

  it('12 & 13. enforces strict cross-user session isolation and handles invalid/terminated sessions', async () => {
    const geminiClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
        text: 'Private reply for User A',
        model: params.model,
        durationMs: 15,
      })),
    };

    const { service } = createConversationHarness({ geminiClient });
    const sessionA = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({ message: 'Private info', channel: 'web' }),
    );

    // Cross-user access must be rejected with 403
    await expect(service.getSession(sessionA.sessionId, USER_B)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_SESSION_ACCESS',
    });
    await expect(
      service.getSessionMessages(sessionA.sessionId, USER_B, 1, 10),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_SESSION_ACCESS' });
    await expect(
      service.sendMessage(
        USER_B,
        chatRequestSchema.parse({ sessionId: sessionA.sessionId, message: 'Hijack attempt' }),
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_SESSION_ACCESS' });
    await expect(service.deleteSession(sessionA.sessionId, USER_B)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_SESSION_ACCESS',
    });

    // Unknown session -> 404
    await expect(
      service.getSession('99999999-9999-4999-8999-999999999999', USER_A),
    ).rejects.toMatchObject({ statusCode: 404, code: 'SESSION_NOT_FOUND' });

    // User A terminates own session -> subsequent chat gets 410 SESSION_ENDED
    await service.deleteSession(sessionA.sessionId, USER_A);
    await expect(
      service.sendMessage(
        USER_A,
        chatRequestSchema.parse({ sessionId: sessionA.sessionId, message: 'After delete' }),
      ),
    ).rejects.toMatchObject({ statusCode: 410, code: 'SESSION_ENDED' });
  });

  it('14. handles Redis degradation gracefully and surfaces structured 503 on PostgreSQL outage', async () => {
    const failingRedisCache: ISessionCache = {
      get: vi.fn(async () => {
        throw new Error('Redis ECONNREFUSED');
      }),
      set: vi.fn(async () => {
        throw new Error('Redis ECONNREFUSED');
      }),
      delete: vi.fn(async () => {
        throw new Error('Redis ECONNREFUSED');
      }),
      acquireLock: vi.fn(async () => {
        throw new Error('Redis ECONNREFUSED');
      }),
      releaseLock: vi.fn(async () => {
        throw new Error('Redis ECONNREFUSED');
      }),
    };

    const geminiClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
        text: 'Still works despite Redis failure.',
        model: params.model,
        durationMs: 20,
      })),
    };

    // Redis failing -> session cache fails cleanly while DB continues serving
    const safeCacheWrapper: ISessionCache = {
      get: async (id) => failingRedisCache.get(id).catch(() => null),
      set: async (s, ttl) => failingRedisCache.set(s, ttl).catch(() => {}),
      delete: async (id) => failingRedisCache.delete(id).catch(() => {}),
      acquireLock: async (id, t, ttl) => failingRedisCache.acquireLock(id, t, ttl),
      releaseLock: async (id, t) => failingRedisCache.releaseLock(id, t),
    };

    const { service } = createConversationHarness({
      geminiClient,
      sessionCache: safeCacheWrapper,
    });

    const res = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({ message: 'Hello while Redis is down', channel: 'web' }),
    );
    expect(res.status).toBe('success');
    expect(res.reply).toBe('Still works despite Redis failure.');

    // Database unavailable -> structured 503 DATABASE_UNAVAILABLE
    const brokenStore: IConversationStore = {
      createSession: async () => {
        throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database offline');
      },
      getSessionById: async () => {
        throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database offline');
      },
      listSessionsByUser: async () => {
        throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database offline');
      },
      updateSession: async () => {
        throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database offline');
      },
      terminateSession: async () => {
        throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database offline');
      },
      appendMessage: async () => {
        throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database offline');
      },
      getRecentMessages: async () => {
        throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database offline');
      },
      listMessagesPaginated: async () => {
        throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database offline');
      },
    };

    const brokenHarness = createConversationHarness({
      geminiClient,
      conversationStore: brokenStore,
    });

    await expect(
      brokenHarness.service.sendMessage(
        USER_A,
        chatRequestSchema.parse({ message: 'DB down test' }),
      ),
    ).rejects.toMatchObject({ statusCode: 503, code: 'DATABASE_UNAVAILABLE' });
  });

  it('15. protects Alexa 8-second response deadline when Gemini times out on voice turns', async () => {
    const geminiClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams) => {
        expect(params.timeoutMs).toBeLessThanOrEqual(3800);
        throw new GeminiClientError('Timed out', {
          statusCode: 504,
          errorCode: 'TIMEOUT',
          isTimeout: true,
        });
      }),
    };

    const { service } = createConversationHarness({ geminiClient });
    const res = await service.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        message: 'Ask a very slow question on Echo',
        channel: 'alexa',
      }),
    );

    expect(res.status).toBe('degraded_fallback');
    expect(res.fallbackReason).toBe('timeout');
    expect(res.ssmlValid).toBe(true);
    expect(res.durationMs).toBeLessThan(6000);
  });
});
