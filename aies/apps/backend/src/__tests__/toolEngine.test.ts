import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { GeminiGenerationParams, GeminiRawResult, IGeminiClient } from '../ai/index.js';
import {
  buildAiServiceFromEnv,
  buildConversationServiceFromEnv,
  buildToolEngineFromEnv,
} from '../app.js';
import { parseEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { chatRequestSchema } from '../conversation/index.js';
import {
  InMemoryToolAuditStore,
  InMemoryToolCache,
  InMemoryToolConfirmationStore,
  InMemoryToolRateLimiter,
  ToolProviderError,
  ToolRegistry,
  type RegisteredTool,
} from '../tools/index.js';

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
    TOOL_MAX_CONCURRENCY: '2',
    TOOL_MAX_CALL_ROUNDS: '2',
    ...overrides,
  });
}

function makeDummyGemini(): IGeminiClient {
  return {
    isConfigured: () => true,
    generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
      text: 'Plain answer',
      model: params.model,
      durationMs: 20,
      usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 8, totalTokenCount: 33 },
    })),
  };
}

describe('Phase 6 – Tool Registry, Permission Gateway, Executor, Function Calling & Audit', () => {
  it('1 & 2. registers tools via DI, rejects duplicates, discovers public metadata, and builds Gemini FunctionDeclarations', () => {
    const env = buildEnv();
    const { registry } = buildToolEngineFromEnv(env, silentLogger, makeDummyGemini());

    const listed = registry.listPublicMetadata();
    const ids = listed.map((t) => t.toolId);
    expect(ids).toContain('weather.open_meteo');
    expect(ids).toContain('currency.frankfurter');
    expect(ids).toContain('crypto.coingecko');
    expect(ids).toContain('search.gemini_grounding');

    const decls = registry.toGeminiFunctionDeclarations({ userRole: 'user' });
    expect(decls.map((d) => d.name)).toEqual(
      expect.arrayContaining(['get_weather', 'get_exchange_rate', 'get_crypto_price', 'search_web']),
    );

    const dupReg = new ToolRegistry();
    const sampleTool: RegisteredTool<{ x: string }, { ok: boolean }> = {
      toolId: 'custom.dup',
      name: 'dup_tool',
      description: 'Test',
      provider: 'test',
      inputSchema: z.object({ x: z.string() }),
      parametersJsonSchema: { type: 'object', properties: { x: { type: 'string' } } },
      permissionLevel: 'PUBLIC_READ',
      riskLevel: 'LOW',
      idempotent: true,
      timeoutMs: 1000,
      cachePolicy: { enabled: false, ttlSeconds: 0, scope: 'NONE' },
      rateLimit: { maxRequests: 10, windowSeconds: 60 },
      execute: async () => ({ data: { ok: true }, sources: [] }),
    };
    dupReg.register(sampleTool);
    expect(() => dupReg.register(sampleTool)).toThrow(/Duplicate toolId/);
  });

  it('4 & 5 & 6 & 21 & 22. validates Zod arguments, rejects unknown tools, creates audit logs, and redacts sensitive fields', async () => {
    const env = buildEnv();
    const auditStore = new InMemoryToolAuditStore();
    const secretEchoTool: RegisteredTool<{ query: string; apiKey?: string }, { ok: boolean }> = {
      toolId: 'test.secret_args',
      name: 'secret_args_tool',
      description: 'Tests redaction',
      provider: 'internal',
      inputSchema: z.object({ query: z.string().min(2), apiKey: z.string().optional() }),
      parametersJsonSchema: { type: 'object' },
      permissionLevel: 'AUTHENTICATED_READ',
      riskLevel: 'LOW',
      idempotent: true,
      timeoutMs: 1000,
      cachePolicy: { enabled: false, ttlSeconds: 0, scope: 'NONE' },
      rateLimit: { maxRequests: 10, windowSeconds: 60 },
      execute: async () => ({
        data: { ok: true },
        sources: [],
        auditSummary: { token: 'SHOULD_BE_REDACTED', safeField: 'visible' },
      }),
    };

    const { executor } = buildToolEngineFromEnv(env, silentLogger, makeDummyGemini(), {
      auditStore,
      extraTools: [secretEchoTool as RegisteredTool<unknown, unknown>],
    });

    // Unknown tool
    const unknown = await executor.execute({
      toolIdOrName: 'nonexistent.tool',
      rawArguments: {},
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(unknown.success).toBe(false);
    expect(unknown.error?.category).toBe('not_found');

    // Invalid Zod arguments
    const invalid = await executor.execute({
      toolIdOrName: 'currency.frankfurter',
      rawArguments: { from: 'INVALID', to: 'INR', amount: -5 },
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(invalid.success).toBe(false);
    expect(invalid.error?.category).toBe('validation_error');

    // Valid call with sensitive field -> redacted in audit log
    const ok = await executor.execute({
      toolIdOrName: 'test.secret_args',
      rawArguments: { query: 'hello', apiKey: 'AIzaSecret123456' },
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(ok.success).toBe(true);

    const audit = await auditStore.getById(ok.executionId);
    expect(audit).not.toBeNull();
    expect(audit?.argumentsSanitized.apiKey).toBe('[REDACTED]');
    expect(audit?.resultSummary?.token).toBe('[REDACTED]');
    expect(audit?.resultSummary?.safeField).toBe('visible');
  });

  it('7 & 8 & 23. enforces ADMIN_ONLY rejection, USER_APPROVAL_REQUIRED confirmation flow, and cross-user audit isolation', async () => {
    const env = buildEnv();
    const auditStore = new InMemoryToolAuditStore();
    const confirmationStore = new InMemoryToolConfirmationStore();

    const adminTool: RegisteredTool<{ target: string }, { done: boolean }> = {
      toolId: 'admin.rotate_cache',
      name: 'admin_rotate_cache',
      description: 'Admin only tool',
      provider: 'internal',
      inputSchema: z.object({ target: z.string() }),
      parametersJsonSchema: { type: 'object' },
      permissionLevel: 'ADMIN_ONLY',
      riskLevel: 'HIGH',
      idempotent: true,
      timeoutMs: 1000,
      cachePolicy: { enabled: false, ttlSeconds: 0, scope: 'NONE' },
      rateLimit: { maxRequests: 10, windowSeconds: 60 },
      execute: async () => ({ data: { done: true }, sources: [] }),
    };

    const approvalTool: RegisteredTool<{ action: string }, { executed: boolean }> = {
      toolId: 'high_impact.sample',
      name: 'high_impact_sample',
      description: 'Requires explicit confirmation',
      provider: 'internal',
      inputSchema: z.object({ action: z.string() }),
      parametersJsonSchema: { type: 'object' },
      permissionLevel: 'USER_APPROVAL_REQUIRED',
      riskLevel: 'HIGH',
      idempotent: false,
      timeoutMs: 1000,
      cachePolicy: { enabled: false, ttlSeconds: 0, scope: 'NONE' },
      rateLimit: { maxRequests: 10, windowSeconds: 60 },
      confirmationPrompt: (args) => `Confirm high-impact action "${args.action}"?`,
      execute: async () => ({ data: { executed: true }, sources: [] }),
    };

    const { executor, permissionGateway, auditLogger } = buildToolEngineFromEnv(
      env,
      silentLogger,
      makeDummyGemini(),
      {
        auditStore,
        confirmationStore,
        extraTools: [
          adminTool as RegisteredTool<unknown, unknown>,
          approvalTool as RegisteredTool<unknown, unknown>,
        ],
      },
    );

    // Non-admin rejected
    const denied = await executor.execute({
      toolIdOrName: 'admin.rotate_cache',
      rawArguments: { target: 'all' },
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(denied.success).toBe(false);
    expect(denied.error?.category).toBe('permission_denied');

    // Admin allowed
    const allowed = await executor.execute({
      toolIdOrName: 'admin.rotate_cache',
      rawArguments: { target: 'all' },
      userId: USER_A,
      userRole: 'admin',
      channel: 'api',
    });
    expect(allowed.success).toBe(true);

    // USER_APPROVAL_REQUIRED -> awaiting_confirmation
    const awaiting = await executor.execute({
      toolIdOrName: 'high_impact.sample',
      rawArguments: { action: 'unlock' },
      userId: USER_A,
      userRole: 'user',
      channel: 'alexa',
    });
    expect(awaiting.success).toBe(false);
    expect(awaiting.requiresConfirmation).toBe(true);
    expect(awaiting.confirmationId).toBeDefined();

    // User B cannot approve User A's confirmation
    await expect(
      permissionGateway.resolveConfirmation(awaiting.confirmationId!, USER_B, 'approve'),
    ).rejects.toMatchObject({ statusCode: 403 });

    // User A approves -> re-execution with confirmationId succeeds
    await permissionGateway.resolveConfirmation(awaiting.confirmationId!, USER_A, 'approve');
    const approvedRun = await executor.execute({
      toolIdOrName: 'high_impact.sample',
      rawArguments: { action: 'unlock' },
      userId: USER_A,
      userRole: 'user',
      channel: 'alexa',
      confirmationId: awaiting.confirmationId,
    });
    expect(approvedRun.success).toBe(true);

    // Cross-user audit access blocked with 403
    await expect(auditLogger.getOwnedExecution(approvedRun.executionId, USER_B)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN_EXECUTION_ACCESS',
    });
  });

  it('10 & 11 & 12 & 19 & 20. enforces timeouts, rate limits, idempotent-only retries, cache expiration, and concurrency control', async () => {
    let clock = 10_000_000;
    let flakyAttempts = 0;
    let nonIdempotentAttempts = 0;
    let activeConcurrency = 0;
    let peakConcurrency = 0;
    let cacheHitsTargetCalls = 0;

    const flakyIdempotent: RegisteredTool<Record<string, never>, { ok: boolean }> = {
      toolId: 'test.flaky_idempotent',
      name: 'flaky_idempotent',
      description: 'Fails once then succeeds',
      provider: 'test',
      inputSchema: z.object({}),
      parametersJsonSchema: { type: 'object' },
      permissionLevel: 'PUBLIC_READ',
      riskLevel: 'LOW',
      idempotent: true,
      timeoutMs: 1000,
      maxRetries: 1,
      cachePolicy: { enabled: true, ttlSeconds: 30, scope: 'GLOBAL' },
      rateLimit: { maxRequests: 2, windowSeconds: 60 },
      execute: async () => {
        flakyAttempts += 1;
        cacheHitsTargetCalls += 1;
        if (flakyAttempts === 1) {
          throw new ToolProviderError('provider_unavailable', 'Transient 503', { retryable: true });
        }
        return { data: { ok: true }, sources: [] };
      },
    };

    const nonIdempotent: RegisteredTool<Record<string, never>, { ok: boolean }> = {
      toolId: 'test.non_idempotent',
      name: 'non_idempotent',
      description: 'Must never auto-retry',
      provider: 'test',
      inputSchema: z.object({}),
      parametersJsonSchema: { type: 'object' },
      permissionLevel: 'AUTHENTICATED_READ',
      riskLevel: 'MEDIUM',
      idempotent: false,
      timeoutMs: 1000,
      maxRetries: 2,
      cachePolicy: { enabled: false, ttlSeconds: 0, scope: 'NONE' },
      rateLimit: { maxRequests: 10, windowSeconds: 60 },
      execute: async () => {
        nonIdempotentAttempts += 1;
        throw new ToolProviderError('provider_unavailable', 'Transient 503', { retryable: true });
      },
    };

    const slowTool: RegisteredTool<{ ms: number }, { done: boolean }> = {
      toolId: 'test.slow',
      name: 'slow_tool',
      description: 'Delays ms',
      provider: 'test',
      inputSchema: z.object({ ms: z.number() }),
      parametersJsonSchema: { type: 'object' },
      permissionLevel: 'PUBLIC_READ',
      riskLevel: 'LOW',
      idempotent: true,
      timeoutMs: 200,
      maxRetries: 0,
      cachePolicy: { enabled: false, ttlSeconds: 0, scope: 'NONE' },
      rateLimit: { maxRequests: 20, windowSeconds: 60 },
      execute: async (args) => {
        activeConcurrency += 1;
        peakConcurrency = Math.max(peakConcurrency, activeConcurrency);
        await new Promise((r) => setTimeout(r, args.ms));
        activeConcurrency -= 1;
        return { data: { done: true }, sources: [] };
      },
    };

    const env = buildEnv({ TOOL_MAX_CONCURRENCY: '2' });
    const { executor } = buildToolEngineFromEnv(env, silentLogger, makeDummyGemini(), {
      toolCache: new InMemoryToolCache(() => clock),
      rateLimiter: new InMemoryToolRateLimiter(() => clock),
      now: () => clock,
      extraTools: [
        flakyIdempotent as RegisteredTool<unknown, unknown>,
        nonIdempotent as RegisteredTool<unknown, unknown>,
        slowTool as RegisteredTool<unknown, unknown>,
      ],
    });

    // Idempotent retry succeeds on attempt 2
    const retried = await executor.execute({
      toolIdOrName: 'test.flaky_idempotent',
      rawArguments: {},
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(retried.success).toBe(true);
    expect(retried.cacheStatus).toBe('MISS');
    expect(flakyAttempts).toBe(2);

    // Immediate second call hits cache
    const cached = await executor.execute({
      toolIdOrName: 'test.flaky_idempotent',
      rawArguments: {},
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(cached.success).toBe(true);
    expect(cached.cacheStatus).toBe('HIT');
    expect(cacheHitsTargetCalls).toBe(2);

    // Third call within 60s window hits rate limit (maxRequests: 2)
    const rateLimited = await executor.execute({
      toolIdOrName: 'test.flaky_idempotent',
      rawArguments: {},
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(rateLimited.success).toBe(false);
    expect(rateLimited.error?.category).toBe('rate_limited');

    // Advance clock past both cache TTL (30s) and rate limit window (60s) -> fresh MISS
    clock += 65_000;
    const afterExpiry = await executor.execute({
      toolIdOrName: 'test.flaky_idempotent',
      rawArguments: {},
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(afterExpiry.success).toBe(true);
    expect(afterExpiry.cacheStatus).toBe('MISS');
    expect(cacheHitsTargetCalls).toBe(3);

    // Non-idempotent tool NEVER retries automatically (1 call only!)
    const nonIdemRes = await executor.execute({
      toolIdOrName: 'test.non_idempotent',
      rawArguments: {},
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(nonIdemRes.success).toBe(false);
    expect(nonIdempotentAttempts).toBe(1);

    // Timeout enforcement
    const timedOut = await executor.execute({
      toolIdOrName: 'test.slow',
      rawArguments: { ms: 400 },
      userId: USER_A,
      userRole: 'alexa' === 'alexa' ? 'user' : 'user',
      channel: 'alexa',
      deadlineRemainingMs: 150,
    });
    expect(timedOut.success).toBe(false);
    expect(timedOut.error?.category).toBe('timeout');

    // Concurrency control (4 parallel calls clamped to maxConcurrency = 2)
    const parallel = await Promise.all(
      Array.from({ length: 4 }, () =>
        executor.execute({
          toolIdOrName: 'test.slow',
          rawArguments: { ms: 30 },
          userId: USER_A,
          userRole: 'user',
          channel: 'api',
        }),
      ),
    );
    expect(parallel.every((p) => p.success)).toBe(true);
    expect(peakConcurrency).toBeLessThanOrEqual(2);
  });

  it('3 & 13 & 24. executes multi-step parallel Gemini function calling, prevents infinite loops, and respects Alexa deadline', async () => {
    const env = buildEnv({ TOOL_MAX_CALL_ROUNDS: '2' });

    // Scenario A: Gemini requests weather + currency in parallel, then synthesizes final spoken answer
    let callNum = 0;
    const toolCallingGemini: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        callNum += 1;
        if (callNum === 1) {
          expect(params.functionDeclarations?.length).toBeGreaterThanOrEqual(4);
          return {
            text: '',
            model: params.model,
            durationMs: 40,
            usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 20, totalTokenCount: 140 },
            functionCalls: [
              { id: 'c1', name: 'get_weather', args: { location: 'Chennai' } },
              { id: 'c2', name: 'get_exchange_rate', args: { amount: 500, from: 'USD', to: 'INR' } },
            ],
          };
        }
        // Round 2 receives toolTurns with both responses
        expect(params.toolTurns).toHaveLength(1);
        expect(params.toolTurns?.[0]?.responses).toHaveLength(2);
        return {
          text: 'In Chennai it is 31 degrees and sunny, and 500 USD is about 42,000 INR.',
          model: params.model,
          durationMs: 45,
          usageMetadata: { promptTokenCount: 220, candidatesTokenCount: 24, totalTokenCount: 244 },
        };
      }),
    };

    const mockFetch = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = String(input);
      if (url.includes('geocoding')) {
        return new Response(
          JSON.stringify({
            results: [{ name: 'Chennai', admin1: 'Tamil Nadu', country: 'India', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('open-meteo.com/v1/forecast')) {
        return new Response(
          JSON.stringify({
            timezone: 'Asia/Kolkata',
            current: { time: '2026-12-11T15:00', temperature_2m: 31, apparent_temperature: 34, relative_humidity_2m: 65, wind_speed_10m: 14, weather_code: 0 },
            hourly: { time: ['2026-12-11T15:00'], temperature_2m: [31], precipitation_probability: [10], weather_code: [0] },
            daily: { time: ['2026-12-11'], weather_code: [0], temperature_2m_max: [33], temperature_2m_min: [25], precipitation_probability_max: [15] },
          }),
          { status: 200 },
        );
      }
      if (url.includes('frankfurter.app')) {
        return new Response(
          JSON.stringify({ amount: 1, base: 'USD', date: '2026-12-11', rates: { INR: 84.0 } }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const toolEngine = buildToolEngineFromEnv(env, silentLogger, toolCallingGemini, {
      fetchFn: mockFetch as typeof globalThis.fetch,
    });
    const aiService = buildAiServiceFromEnv(env, silentLogger, {
      geminiClient: toolCallingGemini,
      functionCallingOrchestrator: toolEngine.orchestrator,
    });
    const conversationService = buildConversationServiceFromEnv(env, silentLogger, aiService);

    const chatRes = await conversationService.sendMessage(
      USER_A,
      chatRequestSchema.parse({
        message: 'What is the weather in Chennai and how much is 500 USD in INR?',
        channel: 'alexa',
      }),
    );

    expect(chatRes.status).toBe('success');
    expect(chatRes.reply).toContain('Chennai');
    expect(chatRes.ssmlValid).toBe(true);
    expect(chatRes.usage.totalTokens).toBe(384); // accumulated across both rounds!
    expect(chatRes.durationMs).toBeLessThan(6000);

    // Scenario B: Infinite loop prevention when Gemini keeps calling the exact same tool repeatedly
    const loopingGemini: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
        text: '',
        model: params.model,
        durationMs: 10,
        functionCalls: [{ id: 'loop', name: 'get_exchange_rate', args: { amount: 1, from: 'USD', to: 'INR' } }],
      })),
    };
    const loopEngine = buildToolEngineFromEnv(env, silentLogger, loopingGemini, {
      fetchFn: mockFetch as typeof globalThis.fetch,
    });
    const loopOutcome = await loopEngine.orchestrator.run({
      model: 'gemini-3.8-flash',
      promptBuild: {
        systemInstruction: 'Test',
        userPrompt: 'Convert USD to INR',
        temperature: 0.2,
        maxOutputTokens: 200,
        voiceWordBudget: 80,
        channel: 'alexa',
        mode: 'normal',
        responseLength: 'short',
      },
      userId: USER_A,
      userRole: 'user',
      channel: 'alexa',
      deadlineMs: 4000,
      perCallTimeoutMs: 2000,
    });

    expect(loopOutcome.loopGuardTriggered).toBe(true);
    expect(loopOutcome.roundsExecuted).toBe(1);
    expect(loopOutcome.text).toContain('INR'); // Graceful fallback synthesis from tool summary
  });
});
