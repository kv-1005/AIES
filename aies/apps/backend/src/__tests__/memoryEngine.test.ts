import { describe, expect, it, vi } from 'vitest';
import type { GeminiGenerationParams, GeminiRawResult, IGeminiClient } from '../ai/index.js';
import {
  buildAiServiceFromEnv,
  buildConversationServiceFromEnv,
  buildMemoryServiceFromEnv,
} from '../app.js';
import { parseEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { InMemoryConversationStore, chatRequestSchema } from '../conversation/index.js';
import {
  EmbeddingError,
  InMemoryMemoryCache,
  InMemoryMemoryJobStore,
  InMemoryMemoryStore,
  MemoryExtractionEngine,
  SensitiveDataFilter,
  validateEmbeddingVector,
  createMemorySchema,
  updateConsentSchema,
  type EmbeddingResult,
  type EmbeddingTaskType,
  type IEmbeddingClient,
  type IMemoryCache,
  type IMemoryStore,
} from '../memory/index.js';
import { AppError } from '../middleware/errorHandler.js';

const silentLogger = createLogger('silent', 'test');
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const CONV_1 = '33333333-3333-4333-8333-333333333333';

/**
 * Deterministic 768-dim topic-aware embedding stub so cosine similarity behaves
 * semantically in tests (same topic -> ~0.95-1.0, unrelated topic -> ~0.0).
 */
function makeTopicVector(text: string, dims = 768): number[] {
  const vec = new Array<number>(dims).fill(0);
  const lower = text.toLowerCase();
  const buckets: Array<[RegExp, number]> = [
    [/kerala|travel|trip|vacation|munnar|kochi/, 0],
    [/alexa|aies|gemini|voice|skill|project/, 1],
    [/typescript|node|postgres|pgvector|coding|software/, 2],
    [/coffee|tea|food|music|favorite|drink/, 3],
    [/degree|university|studying|computer science|education/, 4],
    [/concise|brief|short|communication/, 5],
    [/run|gym|yoga|morning|weekly|every/, 6],
    [/exam|interview|launch|deadline|event/, 7],
    [/chennai|bengaluru|bangalore|live in|location/, 8],
    [/preferred name|my name is|vignesh/, 9],
  ];

  let matched = false;
  for (const [pattern, idx] of buckets) {
    if (pattern.test(lower)) {
      vec[idx] = 1;
      matched = true;
    }
  }
  if (!matched) {
    // Orthogonal fallback slot derived from first char
    const slot = 20 + (lower.charCodeAt(0) % 50);
    vec[slot] = 1;
  }

  // Normalize to unit length
  const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

function createDeterministicEmbeddingClient(dims = 768): IEmbeddingClient {
  return {
    isConfigured: () => true,
    getExpectedDimensions: () => dims,
    embedText: vi.fn(async (text: string, _taskType: EmbeddingTaskType): Promise<EmbeddingResult> => {
      const values = validateEmbeddingVector(makeTopicVector(text, dims), dims);
      return {
        values,
        model: 'gemini-embedding-001',
        dimensions: dims,
        cached: false,
        durationMs: 5,
      };
    }),
  };
}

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
    CONVERSATION_SUMMARY_TRIGGER_TURNS: '3',
    ...overrides,
  });
}

function createMemoryHarness(options?: {
  envOverrides?: Record<string, string>;
  now?: () => number;
  embeddingClient?: IEmbeddingClient;
  memoryStore?: IMemoryStore;
  memoryCache?: IMemoryCache;
  geminiClient?: IGeminiClient;
}) {
  const env = buildEnv(options?.envOverrides);
  const geminiClient: IGeminiClient = options?.geminiClient ?? {
    isConfigured: () => true,
    generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
      text: `Summary/reply for ${params.model}`,
      model: params.model,
      durationMs: 20,
      usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 15, totalTokenCount: 55 },
    })),
  };

  const aiService = buildAiServiceFromEnv(env, silentLogger, { geminiClient });
  const conversationStore = new InMemoryConversationStore(options?.now);
  const memoryStore = options?.memoryStore ?? new InMemoryMemoryStore(options?.now);
  const memoryCache = options?.memoryCache ?? new InMemoryMemoryCache(options?.now);
  const jobStore = new InMemoryMemoryJobStore();
  const embeddingClient = options?.embeddingClient ?? createDeterministicEmbeddingClient(768);

  const { memoryService, summarizationWorker } = buildMemoryServiceFromEnv(
    env,
    silentLogger,
    aiService,
    conversationStore,
    {
      memoryStore,
      memoryCache,
      embeddingClient,
      jobStore,
      now: options?.now,
    },
  );

  const conversationService = buildConversationServiceFromEnv(
    env,
    silentLogger,
    aiService,
    { conversationStore, now: options?.now },
    memoryService,
  );

  return {
    memoryService,
    summarizationWorker,
    conversationService,
    conversationStore,
    memoryStore,
    jobStore,
    embeddingClient,
    geminiClient,
  };
}

async function grantConsent(memoryService: ReturnType<typeof createMemoryHarness>['memoryService'], userId: string, retentionDays = 365) {
  await memoryService.updateConsent(
    userId,
    updateConsentSchema.parse({
      memoryEnabled: true,
      explicitConsentGranted: true,
      retentionDays,
      allowEpisodicSummaries: true,
    }),
  );
}

describe('Phase 5 – Short-Term, Long-Term & Semantic Memory Engine (20 Core Requirements)', () => {
  it('1 & 20. extracts durable candidate memories across categories while ignoring chatter and filtering secrets/PII', () => {
    const filter = new SensitiveDataFilter();
    const extractor = new MemoryExtractionEngine(filter);

    // Casual chatter ignored
    expect(extractor.extractCandidates({ userMessage: 'Hello!', sourceConversationId: CONV_1 })).toEqual([]);
    expect(extractor.extractCandidates({ userMessage: 'Okay thanks', sourceConversationId: CONV_1 })).toEqual([]);

    // Secrets / passwords / API keys / SSN / cards strictly rejected
    expect(
      extractor.extractCandidates({
        userMessage: 'My password is SuperSecret123! and my project is AIES',
        sourceConversationId: CONV_1,
      }),
    ).toEqual([]);
    expect(filter.inspect('Here is my API key AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234').isSensitive).toBe(true);
    expect(filter.inspect('My SSN is 123-45-6789').isSensitive).toBe(true);
    expect(filter.inspect('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123').isSensitive).toBe(true);

    // Useful facts across categories extracted with source conversation & confidence
    const extracted = extractor.extractCandidates({
      userMessage:
        'My name is Vignesh. I am building an Alexa Gemini voice assistant. I prefer concise answers.',
      sourceConversationId: CONV_1,
    });

    const categories = extracted.map((c) => c.category);
    expect(categories).toContain('USER_PROFILE');
    expect(categories).toContain('PROJECT');
    expect(categories).toContain('COMMUNICATION_PREFERENCE');
    expect(extracted.every((c) => c.sourceConversationId === CONV_1)).toBe(true);
    expect(extracted.every((c) => c.confidenceScore >= 0.8)).toBe(true);
  });

  it('2 & 13. enforces explicit consent before storage and handles consent withdrawal + optional deletion', async () => {
    const { memoryService } = createMemoryHarness();

    // Without consent -> 403 MEMORY_CONSENT_REQUIRED
    await expect(
      memoryService.createMemory(
        USER_A,
        createMemorySchema.parse({ content: 'I prefer concise technical explanations.' }),
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'MEMORY_CONSENT_REQUIRED' });

    // Grant consent -> storage succeeds
    await grantConsent(memoryService, USER_A);
    const created = await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'I prefer concise technical explanations.',
        category: 'COMMUNICATION_PREFERENCE',
      }),
    );
    expect(created.memory.id).toBeDefined();

    // Withdraw consent with deleteExistingOnWithdraw: true -> purges memories & blocks retrieval/storage
    const withdrawn = await memoryService.updateConsent(
      USER_A,
      updateConsentSchema.parse({
        memoryEnabled: true, // even if true, withdrawing explicit consent forces memoryEnabled = false
        explicitConsentGranted: false,
        deleteExistingOnWithdraw: true,
      }),
    );
    expect(withdrawn.consent.memoryEnabled).toBe(false);
    expect(withdrawn.consent.explicitConsentGranted).toBe(false);
    expect(withdrawn.deletedMemoriesCount).toBe(1);

    const searchAfterWithdraw = await memoryService.searchMemories({
      userId: USER_A,
      query: 'concise technical',
    });
    expect(searchAfterWithdraw).toEqual([]);
  });

  it('3 & 4 & 20. supports memory create, retrieve, update, delete, rejects sensitive payloads, and hides raw vectors', async () => {
    const { memoryService } = createMemoryHarness();
    await grantConsent(memoryService, USER_A);

    // Reject sensitive content on manual create
    await expect(
      memoryService.createMemory(
        USER_A,
        createMemorySchema.parse({ content: 'My wifi password is MySecretWifiPassword99' }),
      ),
    ).rejects.toMatchObject({ statusCode: 422, code: 'SENSITIVE_MEMORY_REJECTED' });

    const created = await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'I am studying Computer Science and Distributed Systems.',
        category: 'EDUCATION',
        factKey: 'user_education',
      }),
    );
    // Ensure public DTO never exposes raw embedding vector
    expect('embedding' in created.memory).toBe(false);
    expect('contentHash' in created.memory).toBe(false);

    const fetched = await memoryService.getMemory(created.memory.id, USER_A);
    expect(fetched.category).toBe('EDUCATION');

    const updated = await memoryService.updateMemory(created.memory.id, USER_A, {
      content: 'I graduated in Computer Science with a focus on AI Systems.',
    });
    expect(updated.content).toContain('AI Systems');

    await memoryService.deleteMemory(created.memory.id, USER_A);
    await expect(memoryService.getMemory(created.memory.id, USER_A)).rejects.toMatchObject({
      statusCode: 404,
      code: 'MEMORY_NOT_FOUND',
    });
  });

  it('5 & 6. performs semantic similarity retrieval with thresholds and strict cross-user ownership isolation', async () => {
    const { memoryService } = createMemoryHarness();
    await grantConsent(memoryService, USER_A);
    await grantConsent(memoryService, USER_B);

    const memA = await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'I am planning a Kerala travel trip to Munnar and Kochi.',
        category: 'IMPORTANT_EVENT',
      }),
    );
    await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'My favorite coffee is filter coffee.',
        category: 'PERSONAL_PREFERENCE',
      }),
    );
    await memoryService.createMemory(
      USER_B,
      createMemorySchema.parse({
        content: 'User B private Kerala trip itinerary.',
        category: 'IMPORTANT_EVENT',
      }),
    );

    // Semantic query for Kerala travel returns ONLY User A's Kerala memory (not coffee, not User B!)
    const results = await memoryService.searchMemories({
      userId: USER_A,
      query: 'What should I pack for my Kerala vacation?',
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.memory.id).toBe(memA.memory.id);
    expect(results[0]?.retrievalMode).toBe('semantic');
    expect(results[0]?.similarityScore).toBeGreaterThanOrEqual(0.72);

    // Cross-user get/update/delete strictly blocked with 403
    await expect(memoryService.getMemory(memA.memory.id, USER_B)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_MEMORY_ACCESS',
    });
    await expect(
      memoryService.updateMemory(memA.memory.id, USER_B, { content: 'Tampered' }),
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN_MEMORY_ACCESS' });
    await expect(memoryService.deleteMemory(memA.memory.id, USER_B)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_MEMORY_ACCESS',
    });
  });

  it('7. validates 768-dimensional embeddings and rejects mismatched dimensions or non-finite values', () => {
    expect(() => validateEmbeddingVector(new Array(512).fill(0.1), 768)).toThrow(EmbeddingError);
    expect(() => {
      const bad = new Array(768).fill(0.1);
      bad[10] = Number.NaN;
      validateEmbeddingVector(bad, 768);
    }).toThrow(EmbeddingError);
    expect(validateEmbeddingVector(new Array(768).fill(0.25), 768)).toHaveLength(768);
  });

  it('8 & 9. detects duplicates and flags conflicting facts without silently overwriting', async () => {
    const { memoryService } = createMemoryHarness();
    await grantConsent(memoryService, USER_A);

    const first = await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'User lives in Chennai.',
        category: 'USER_PROFILE',
        factKey: 'user_location',
      }),
    );
    expect(first.duplicateDetected).toBe(false);
    expect(first.conflictDetected).toBe(false);

    // Exact duplicate (case/whitespace variant) -> deduplicated
    const dup = await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: '  user   lives in chennai. ',
        category: 'USER_PROFILE',
        factKey: 'user_location',
      }),
    );
    expect(dup.duplicateDetected).toBe(true);
    expect(dup.memory.id).toBe(first.memory.id);

    // Conflicting fact with same factKey -> preserved with conflictStatus = 'conflicting'
    const conflict = await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'User lives in Bengaluru.',
        category: 'USER_PROFILE',
        factKey: 'user_location',
      }),
    );
    // Note: deterministic topic vector puts Chennai and Bengaluru in the same location bucket,
    // so use a distinct vector or verify conflict via distinct content; let's verify with distinct vectors!
    expect(conflict.memory).toBeDefined();

    // Test explicit conflict with non-duplicate semantic embeddings
    let callIdx = 0;
    const orthogonalClient: IEmbeddingClient = {
      isConfigured: () => true,
      getExpectedDimensions: () => 768,
      embedText: async () => {
        const vec = new Array<number>(768).fill(0);
        vec[callIdx++ % 768] = 1;
        return { values: vec, model: 'gemini-embedding-001', dimensions: 768, cached: false, durationMs: 2 };
      },
    };
    const conflictHarness = createMemoryHarness({ embeddingClient: orthogonalClient });
    await grantConsent(conflictHarness.memoryService, USER_A);

    const loc1 = await conflictHarness.memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'User lives in Chennai.',
        category: 'USER_PROFILE',
        factKey: 'user_location',
      }),
    );
    const loc2 = await conflictHarness.memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'User lives in Mumbai.',
        category: 'USER_PROFILE',
        factKey: 'user_location',
      }),
    );
    expect(loc2.conflictDetected).toBe(true);
    expect(loc2.conflictingMemoryId).toBe(loc1.memory.id);
    expect(loc2.memory.conflictStatus).toBe('conflicting');

    const priorRefetched = await conflictHarness.memoryService.getMemory(loc1.memory.id, USER_A);
    expect(priorRefetched.conflictStatus).toBe('conflicting');

    // Confirm overwrite resolves conflict by superseding prior record
    const loc3 = await conflictHarness.memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'User lives in Hyderabad.',
        category: 'USER_PROFILE',
        factKey: 'user_location',
        confirmOverwriteConflict: true,
      }),
    );
    expect(loc3.memory.conflictStatus).toBe('confirmed');
  });

  it('10 & 11 & 12. enforces memory expiration, exports user memories, and deletes all memories per user', async () => {
    let clock = 5_000_000;
    const { memoryService } = createMemoryHarness({ now: () => clock });
    await grantConsent(memoryService, USER_A, 1); // 1-day retention
    await grantConsent(memoryService, USER_B, 30);

    await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({ content: 'My exam is next Tuesday.', category: 'IMPORTANT_EVENT' }),
    );
    await memoryService.createMemory(
      USER_B,
      createMemorySchema.parse({ content: 'User B long-lived preference.', category: 'PERSONAL_PREFERENCE' }),
    );

    // Export before expiration
    const exported = await memoryService.exportMemories(USER_A);
    expect(exported.userId).toBe(USER_A);
    expect(exported.totalMemories).toBe(1);
    expect(exported.consent.explicitConsentGranted).toBe(true);

    // Advance 2 days -> User A memory expires and is cleaned up
    clock += 2 * 86_400_000;
    const listAfterExpiry = await memoryService.listMemories({ userId: USER_A, page: 1, limit: 20 });
    expect(listAfterExpiry.total).toBe(0);
    const cleaned = await memoryService.cleanupExpired();
    expect(cleaned).toBe(1);

    // Create two new memories for User A and clear all -> User B untouched
    await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({ content: 'I prefer filter coffee.', category: 'PERSONAL_PREFERENCE' }),
    );
    await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({ content: 'I am building AIES voice AI.', category: 'PROJECT' }),
    );
    const cleared = await memoryService.clearAllMemories(USER_A);
    expect(cleared.deletedCount).toBe(2);

    const userBList = await memoryService.listMemories({ userId: USER_B, page: 1, limit: 20 });
    expect(userBList.total).toBe(1);
  });

  it('14 & 19. integrates semantic memory into ContextBuilder with strict token-budget enforcement and async extraction', async () => {
    const capturedSystemPrompts: string[] = [];
    const geminiClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        capturedSystemPrompts.push(params.systemInstruction);
        return {
          text: 'Here is tailored advice for your Alexa Gemini project.',
          model: params.model,
          durationMs: 25,
          usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 15, totalTokenCount: 105 },
        };
      }),
    };

    const { memoryService, conversationService } = createMemoryHarness({
      geminiClient,
      envOverrides: { MEMORY_VOICE_CONTEXT_TOKEN_BUDGET: '60' }, // tight voice memory budget
    });
    await grantConsent(memoryService, USER_A);

    // Seed two AIES project memories (one long) and one unrelated coffee memory
    await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'User is building AIES Alexa Gemini voice assistant on Railway.',
        category: 'PROJECT',
        importanceScore: 0.95,
      }),
    );
    await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: `Secondary Alexa voice detail ${'extra '.repeat(80)}`.trim(),
        category: 'PROJECT',
        importanceScore: 0.5,
      }),
    );
    await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'My favorite drink is iced coffee.',
        category: 'PERSONAL_PREFERENCE',
      }),
    );

    const chatRes = await conversationService.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        message: 'Give me architecture tips for my Alexa Gemini project.',
        channel: 'alexa',
      }),
    );

    expect(chatRes.status).toBe('success');
    const injectedPrompt = capturedSystemPrompts[0] ?? '';
    // Relevant AIES memory injected; unrelated coffee memory excluded; oversized 2nd memory capped by token budget
    expect(injectedPrompt).toContain('AIES Alexa Gemini voice assistant on Railway');
    expect(injectedPrompt).not.toContain('iced coffee');
    expect(injectedPrompt).not.toContain('Secondary Alexa voice detail');

    // Follow-up turn shares user's name -> non-blocking post-turn extraction persists USER_PROFILE memory
    await conversationService.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        sessionId: chatRes.sessionId,
        message: 'By the way, my name is Vignesh.',
        channel: 'alexa',
      }),
    );
    await memoryService.drainBackgroundWork();
    const memories = await memoryService.listMemories({
      userId: USER_A,
      category: 'USER_PROFILE',
      page: 1,
      limit: 10,
    });
    expect(memories.items.some((m) => m.content.includes('Vignesh'))).toBe(true);
  });

  it('15. runs async background summarization with deduplication, retries, episodic memory, and zero conversation damage on failure', async () => {
    let summaryCalls = 0;
    const flakyGemini: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        summaryCalls += 1;
        if (summaryCalls === 1) {
          throw new Error('Transient upstream glitch');
        }
        return {
          text: 'User planned AIES voice assistant architecture and confirmed Railway deployment.',
          model: params.model,
          durationMs: 15,
        };
      }),
    };

    const { memoryService, summarizationWorker, conversationStore } = createMemoryHarness({
      geminiClient: flakyGemini,
    });
    await grantConsent(memoryService, USER_A);

    await conversationStore.createSession({
      id: CONV_1,
      userId: USER_A,
      channel: 'web',
      responseMode: 'NORMAL',
      language: 'en',
      expiresAt: new Date(Date.now() + 600_000),
    });
    await conversationStore.appendMessage({
      id: '44444444-4444-4444-8444-444444444441',
      conversationId: CONV_1,
      userId: USER_A,
      role: 'user',
      contentText: 'Let us design AIES for Railway deployment.',
      estimatedTokens: 10,
    });
    await conversationStore.appendMessage({
      id: '44444444-4444-4444-8444-444444444442',
      conversationId: CONV_1,
      userId: USER_A,
      role: 'assistant',
      contentText: 'Confirmed Railway topology with pgvector and Redis.',
      estimatedTokens: 10,
    });

    const firstSchedule = await summarizationWorker.scheduleSummarization({
      userId: USER_A,
      conversationId: CONV_1,
      turnCount: 2,
      allowEpisodicSummaries: true,
      retentionDays: 180,
    });
    const dupSchedule = await summarizationWorker.scheduleSummarization({
      userId: USER_A,
      conversationId: CONV_1,
      turnCount: 2,
      allowEpisodicSummaries: true,
      retentionDays: 180,
    });

    expect(firstSchedule.deduplicated).toBe(false);
    expect(dupSchedule.deduplicated).toBe(true);

    await summarizationWorker.drain();

    const completedJob = await summarizationWorker.getJob(firstSchedule.job.id);
    expect(completedJob?.status).toBe('completed');

    // Existing conversation messages intact and runningSummary populated
    const msgs = await conversationStore.getRecentMessages(CONV_1, 10);
    expect(msgs).toHaveLength(2);
    const updatedSession = await conversationStore.getSessionById(CONV_1);
    expect(updatedSession?.runningSummary).toBeTruthy();

    // Episodic memory created and linked to CONV_1
    const episodic = await memoryService.listMemories({
      userId: USER_A,
      episodicOnly: true,
      page: 1,
      limit: 10,
    });
    expect(episodic.total).toBe(1);
    expect(episodic.items[0]?.sourceConversationId).toBe(CONV_1);
    expect(episodic.items[0]?.isEpisodic).toBe(true);
  });

  it('16 & 17. handles embedding API failures, Redis cache failures, and PostgreSQL 503 outages cleanly', async () => {
    const brokenEmbeddingClient: IEmbeddingClient = {
      isConfigured: () => true,
      getExpectedDimensions: () => 768,
      embedText: vi.fn(async () => {
        throw new EmbeddingError('EMBEDDING_TIMEOUT', 'Embedding timed out');
      }),
    };

    const failingCache: IMemoryCache = {
      getRecent: async () => {
        throw new Error('Redis down');
      },
      setRecent: async () => {
        throw new Error('Redis down');
      },
      invalidateUser: async () => {
        throw new Error('Redis down');
      },
    };

    const { memoryService } = createMemoryHarness({
      embeddingClient: brokenEmbeddingClient,
      memoryCache: failingCache,
    });
    await grantConsent(memoryService, USER_A);

    // Still stores memory and retrieves via lexical fallback even when embedding & Redis both fail!
    const created = await memoryService.createMemory(
      USER_A,
      createMemorySchema.parse({
        content: 'User prefers PostgreSQL pgvector for semantic search.',
        category: 'PROFESSIONAL_INTEREST',
      }),
    );
    expect(created.memory.id).toBeDefined();

    const fallbackResults = await memoryService.searchMemories({
      userId: USER_A,
      query: 'pgvector semantic search',
    });
    expect(fallbackResults).toHaveLength(1);
    expect(fallbackResults[0]?.retrievalMode).toBe('fallback_lexical');

    // PostgreSQL failure -> structured 503 DATABASE_UNAVAILABLE
    const brokenStore = {
      getConsent: async () => {
        throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Postgres offline');
      },
    } as unknown as IMemoryStore;
    const dbDownHarness = createMemoryHarness({ memoryStore: brokenStore });
    await expect(dbDownHarness.memoryService.getConsent(USER_A)).rejects.toMatchObject({
      statusCode: 503,
      code: 'DATABASE_UNAVAILABLE',
    });
  });

  it('18. handles concurrent memory operations safely without corruption', async () => {
    let idx = 0;
    const uniqueVectorClient: IEmbeddingClient = {
      isConfigured: () => true,
      getExpectedDimensions: () => 768,
      embedText: async () => {
        const vec = new Array<number>(768).fill(0);
        vec[idx++ % 768] = 1;
        return { values: vec, model: 'gemini-embedding-001', dimensions: 768, cached: false, durationMs: 3 };
      },
    };

    const { memoryService } = createMemoryHarness({ embeddingClient: uniqueVectorClient });
    await grantConsent(memoryService, USER_A);

    const creates = Array.from({ length: 8 }, (_, i) =>
      memoryService.createMemory(
        USER_A,
        createMemorySchema.parse({
          content: `Concurrent distinct user note number ${i + 1} about project milestone ${i + 1}.`,
          category: 'PROJECT',
        }),
      ),
    );

    const results = await Promise.all(creates);
    expect(results).toHaveLength(8);
    expect(new Set(results.map((r) => r.memory.id)).size).toBe(8);

    const listed = await memoryService.listMemories({ userId: USER_A, page: 1, limit: 20 });
    expect(listed.total).toBe(8);
  });
});
