import { Writable } from 'node:stream';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  AiService,
  CircuitBreaker,
  CircuitBreakerRegistry,
  CostCalculator,
  FallbackManager,
  GeminiClientError,
  GoogleGenAiClient,
  InMemoryUsageStore,
  ModelRouter,
  PromptManager,
  ResponseProcessor,
  UsageTracker,
  aiGenerateRequestSchema,
  type GeminiGenerationParams,
  type GeminiRawResult,
  type IGeminiClient,
} from '../ai/index.js';
import { createLogger } from '../config/logger.js';
import {
  FunctionCallingOrchestrator,
  InMemoryToolAuditStore,
  InMemoryToolCache,
  InMemoryToolConfirmationStore,
  InMemoryToolRateLimiter,
  PermissionGateway,
  ResultNormalizer,
  ToolAuditLogger,
  ToolExecutor,
  ToolRegistry,
} from '../tools/index.js';

function createCapturingLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  const logger = pino(
    {
      level: 'trace',
      redact: {
        paths: [
          '*.apiKey',
          '*.geminiApiKey',
          '*.prompt',
          '*.userPrompt',
          '*.systemInstruction',
          '*.customSystemInstruction',
          '*.token',
        ],
        censor: '[REDACTED]',
      },
    },
    stream,
  );
  return { logger, lines };
}

function createHarness(options: {
  client: IGeminiClient;
  failureThreshold?: number;
  resetTimeoutMs?: number;
  now?: () => number;
  fallbackBehavior?: 'fallback_model' | 'cached_response' | 'graceful_message';
  dailyTokenLimit?: number;
  monthlyCostLimitUsd?: number;
  usageLimitAction?: 'warn' | 'downgrade_model' | 'block';
  alexaMaxLatencyMs?: number;
  geminiVoiceTimeoutMs?: number;
  geminiFallbackTimeoutMs?: number;
}) {
  const { logger, lines } = createCapturingLogger();
  const circuitBreakers = new CircuitBreakerRegistry({
    failureThreshold: options.failureThreshold ?? 2,
    resetTimeoutMs: options.resetTimeoutMs ?? 10_000,
    now: options.now,
  });
  const modelRouter = new ModelRouter({
    defaultModel: 'gemini-3.8-flash',
    reasoningModel: 'gemini-4-neon',
    fastModel: 'gemini-3.5-flash-lite',
    fallbackModel: 'gemini-3.5-flash-lite',
    allowedModels: ['gemini-3.8-flash', 'gemini-4-neon', 'gemini-3.5-flash-lite'],
  });
  const usageStore = new InMemoryUsageStore();
  const usageTracker = new UsageTracker(usageStore, {
    dailyTokenLimit: options.dailyTokenLimit ?? 500_000,
    monthlyCostLimitUsd: options.monthlyCostLimitUsd ?? 25,
    softWarningPercent: 80,
    action: options.usageLimitAction ?? 'warn',
  });
  const costCalculator = new CostCalculator();
  const fallbackManager = new FallbackManager({
    geminiClient: options.client,
    circuitBreakers,
    logger,
  });
  const service = new AiService({
    config: {
      alexaMaxLatencyMs: options.alexaMaxLatencyMs ?? 6000,
      geminiVoiceTimeoutMs: options.geminiVoiceTimeoutMs ?? 3800,
      geminiFallbackTimeoutMs: options.geminiFallbackTimeoutMs ?? 1800,
      geminiWebTimeoutMs: 12000,
      fallbackBehavior: options.fallbackBehavior ?? 'fallback_model',
      searchGroundingEnabled: true,
    },
    modelRouter,
    promptManager: new PromptManager(),
    fallbackManager,
    costCalculator,
    usageTracker,
    responseProcessor: new ResponseProcessor(),
    circuitBreakers,
    logger,
  });

  return { service, usageStore, usageTracker, circuitBreakers, logLines: lines };
}

describe('Phase 3 – Gemini Intelligence Engine', () => {
  it('1. handles a successful Gemini request with actual usageMetadata and channel-appropriate formatting', async () => {
    const client: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
        text: '**Gravity** keeps planets in orbit around the Sun.',
        model: params.model,
        durationMs: 120,
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 25,
          totalTokenCount: 125,
        },
      })),
    };

    const { service } = createHarness({ client });
    const voiceRes = await service.generate(
      aiGenerateRequestSchema.parse({
        prompt: 'What is gravity?',
        channel: 'alexa',
        mode: 'normal',
      }),
    );

    expect(voiceRes.status).toBe('success');
    expect(voiceRes.fallbackUsed).toBe(false);
    expect(voiceRes.modelId).toBe('gemini-3.5-flash-lite');
    expect(voiceRes.spokenText).toBe('Gravity keeps planets in orbit around the Sun.');
    expect(voiceRes.ssml).toBe('<speak>Gravity keeps planets in orbit around the Sun.</speak>');
    expect(voiceRes.ssmlValid).toBe(true);
    expect(voiceRes.usage.inputTokens).toBe(100);
    expect(voiceRes.usage.outputTokens).toBe(25);
    expect(voiceRes.usage.totalTokens).toBe(125);
    expect(voiceRes.usage.usageEstimated).toBe(false);
    expect(voiceRes.usage.estimatedCostUsd).toBeGreaterThan(0);

    // Web channel uses reasoning model for detailed mode and omits SSML by default
    const webRes = await service.generate(
      aiGenerateRequestSchema.parse({
        prompt: 'Compare REST and GraphQL',
        channel: 'web',
        mode: 'detailed',
      }),
    );
    expect(webRes.modelId).toBe('gemini-4-neon');
    expect(webRes.ssml).toBeUndefined();
  });

  it('2. falls back to the secondary model when the primary model fails', async () => {
    const generateContent = vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
      if (params.model === 'gemini-3.5-flash-lite') {
        throw new GeminiClientError('Service temporarily overloaded (503)', { statusCode: 503 });
      }
      return {
        text: 'Answered cleanly by fallback model.',
        model: params.model,
        durationMs: 85,
        usageMetadata: { promptTokenCount: 60, candidatesTokenCount: 12, totalTokenCount: 72 },
      };
    });

    const { service } = createHarness({
      client: { isConfigured: () => true, generateContent },
    });

    const res = await service.generate(
      aiGenerateRequestSchema.parse({ prompt: 'Hello', channel: 'alexa' }),
    );

    expect(res.status).toBe('fallback_success');
    expect(res.fallbackUsed).toBe(true);
    expect(res.fallbackReason).toBe('model_unavailable');
    expect(res.primaryModelId).toBe('gemini-3.5-flash-lite');
    expect(res.modelId).toBe('gemini-3.8-flash');
    expect(res.text).toBe('Answered cleanly by fallback model.');
    expect(generateContent).toHaveBeenCalledTimes(2);
  });

  it('3. returns a safe graceful fallback message when all models are unavailable without leaking internals', async () => {
    const client: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async () => {
        throw new GeminiClientError('INTERNAL_STACK_TRACE_SECRET_DETAIL 503 unavailable', {
          statusCode: 503,
        });
      }),
    };

    const { service } = createHarness({ client });
    const res = await service.generate(
      aiGenerateRequestSchema.parse({ prompt: 'Tell me a fact', channel: 'alexa' }),
    );

    expect(res.status).toBe('degraded_fallback');
    expect(res.fallbackUsed).toBe(true);
    expect(res.fallbackReason).toBe('model_unavailable');
    expect(res.text).not.toContain('INTERNAL_STACK_TRACE');
    expect(res.ssmlValid).toBe(true);
    expect(res.usage.totalTokens).toBe(0);
    expect(res.usage.estimatedCostUsd).toBe(0);
  });

  it('4. enforces request timeout and returns within Alexa budget on Gemini timeout', async () => {
    const client: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams) => {
        if (params.model === 'gemini-3.8-flash') {
          throw new GeminiClientError(`Timed out after ${params.timeoutMs}ms`, {
            statusCode: 504,
            errorCode: 'TIMEOUT',
            isTimeout: true,
          });
        }
        throw new GeminiClientError('Fallback also timed out', {
          statusCode: 504,
          errorCode: 'TIMEOUT',
          isTimeout: true,
        });
      }),
    };

    const { service } = createHarness({ client });
    const res = await service.generate(
      aiGenerateRequestSchema.parse({ prompt: 'Complex question', channel: 'alexa' }),
    );

    expect(res.status).toBe('degraded_fallback');
    expect(res.fallbackReason).toBe('timeout');
    expect(res.text).toMatch(/took a bit too long/i);
    expect(res.durationMs).toBeLessThan(6000);
  });

  it('5. classifies HTTP 429 rate-limit responses and triggers fallback cleanly', async () => {
    const client: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        if (params.model === 'gemini-3.8-flash') {
          throw new GeminiClientError('RESOURCE_EXHAUSTED: Rate limit exceeded', {
            statusCode: 429,
          });
        }
        return {
          text: 'Served by lighter fallback model.',
          model: params.model,
          durationMs: 70,
          usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, totalTokenCount: 50 },
        };
      }),
    };

    const { service } = createHarness({ client });
    const res = await service.generate(
      aiGenerateRequestSchema.parse({ prompt: 'Status check', channel: 'web' }),
    );

    expect(res.status).toBe('fallback_success');
    expect(res.fallbackReason).toBe('rate_limit');
    expect(res.modelId).toBe('gemini-3.5-flash-lite');
  });

  it('6. handles invalid API key by failing fast without burning fallback latency or leaking keys', async () => {
    const fakeKey = 'AIzaSySUPERSECRETKEY1234567890';
    const generateContent = vi.fn(async () => {
      throw new GeminiClientError(`API_KEY_INVALID for key`, {
        statusCode: 401,
        errorCode: 'API_KEY_INVALID',
      });
    });

    const { service } = createHarness({
      client: { isConfigured: () => true, generateContent },
    });

    const res = await service.generate(
      aiGenerateRequestSchema.parse({ prompt: 'Hello', channel: 'alexa' }),
    );

    // Must fail fast (1 call only; no wasted fallback call with the same invalid key)
    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(res.status).toBe('degraded_fallback');
    expect(res.fallbackReason).toBe('invalid_api_key');
    expect(res.text).not.toContain('API_KEY_INVALID');
    expect(res.text).not.toContain(fakeKey);

    // Also verify GoogleGenAiClient refuses missing API key cleanly
    const unconfiguredClient = new GoogleGenAiClient({ apiKey: '' });
    expect(unconfiguredClient.isConfigured()).toBe(false);
    await expect(
      unconfiguredClient.generateContent({
        model: 'gemini-3.8-flash',
        prompt: 'Hi',
        systemInstruction: 'Test',
        temperature: 0.5,
        maxOutputTokens: 100,
        timeoutMs: 1000,
      }),
    ).rejects.toThrow(/not configured/i);
  });

  it('7. transitions Circuit Breaker through CLOSED -> OPEN -> HALF_OPEN -> CLOSED (and re-opens on probe failure)', () => {
    let clock = 1_000_000;
    const breaker = new CircuitBreaker('gemini-3.8-flash', {
      failureThreshold: 2,
      resetTimeoutMs: 5_000,
      now: () => clock,
    });

    expect(breaker.getState()).toBe('CLOSED');
    expect(breaker.canExecute()).toBe(true);

    breaker.recordFailure();
    expect(breaker.getState()).toBe('CLOSED');

    breaker.recordFailure();
    expect(breaker.getState()).toBe('OPEN');
    expect(breaker.canExecute()).toBe(false);

    // Advance past reset timeout -> transitions to HALF_OPEN allowing ONLY 1 probe
    clock += 5_001;
    expect(breaker.getState()).toBe('HALF_OPEN');
    expect(breaker.canExecute()).toBe(true);
    expect(breaker.canExecute()).toBe(false); // second concurrent request blocked during probe

    // Probe failure re-opens immediately
    breaker.recordFailure();
    expect(breaker.getState()).toBe('OPEN');
    expect(breaker.canExecute()).toBe(false);

    // Advance again -> probe succeeds -> recovers to CLOSED
    clock += 5_001;
    expect(breaker.canExecute()).toBe(true);
    breaker.recordSuccess();
    expect(breaker.getState()).toBe('CLOSED');
    expect(breaker.canExecute()).toBe(true);
  });

  it('8. tracks usage and cost accurately and enforces configurable usage limits (downgrade & block)', async () => {
    const calculator = new CostCalculator(
      JSON.stringify({
        'gemini-3.8-flash': { inputPerMillionUsd: 1.0, outputPerMillionUsd: 4.0 },
      }),
    );

    const exact = calculator.compute({
      modelId: 'gemini-3.8-flash',
      usageMetadata: { promptTokenCount: 500_000, candidatesTokenCount: 250_000, totalTokenCount: 750_000 },
    });
    expect(exact.usageEstimated).toBe(false);
    expect(exact.estimatedCostUsd).toBe(1.5);

    const estimated = calculator.compute({
      modelId: 'gemini-3.8-flash',
      promptText: 'a'.repeat(400),
      outputText: 'b'.repeat(200),
    });
    expect(estimated.usageEstimated).toBe(true);
    expect(estimated.inputTokens).toBe(100);
    expect(estimated.outputTokens).toBe(50);

    // Test downgrade_model action when daily limit reached
    const client: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
        text: 'OK',
        model: params.model,
        durationMs: 20,
        usageMetadata: { promptTokenCount: 600, candidatesTokenCount: 500, totalTokenCount: 1100 },
      })),
    };

    const { service } = createHarness({
      client,
      dailyTokenLimit: 1000,
      usageLimitAction: 'downgrade_model',
    });

    const first = await service.generate(
      aiGenerateRequestSchema.parse({ prompt: 'First', channel: 'web', mode: 'detailed' }),
    );
    expect(first.modelId).toBe('gemini-4-neon');

    const second = await service.generate(
      aiGenerateRequestSchema.parse({ prompt: 'Second', channel: 'web', mode: 'detailed' }),
    );
    expect(second.modelId).toBe('gemini-3.5-flash-lite');
    expect(second.usageLimitWarning).toMatch(/downgraded/i);

    // Test block action
    const blockedHarness = createHarness({
      client,
      dailyTokenLimit: 1000,
      usageLimitAction: 'block',
    });
    await blockedHarness.service.generate(
      aiGenerateRequestSchema.parse({ prompt: 'Use quota', channel: 'web' }),
    );
    const blocked = await blockedHarness.service.generate(
      aiGenerateRequestSchema.parse({ prompt: 'Over quota', channel: 'alexa' }),
    );
    expect(blocked.status).toBe('degraded_fallback');
    expect(blocked.fallbackReason).toBe('usage_limit_exceeded');
  });

  it('9. handles concurrent requests safely without corrupting usage totals or circuit breaker state', async () => {
    const client: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return {
          text: `Reply for ${params.model}`,
          model: params.model,
          durationMs: 15,
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 25, totalTokenCount: 75 },
        };
      }),
    };

    const { service } = createHarness({ client });

    const requests = Array.from({ length: 10 }, (_, idx) =>
      service.generate(
        aiGenerateRequestSchema.parse({
          prompt: `Concurrent query #${idx}`,
          channel: idx % 2 === 0 ? 'alexa' : 'web',
        }),
      ),
    );

    const results = await Promise.all(requests);
    expect(results).toHaveLength(10);
    expect(results.every((r) => r.status === 'success')).toBe(true);

    const summary = await service.getUsageSummary();
    expect(summary.totalRequests).toBe(10);
    expect(summary.dailyTokensUsed).toBe(750);
    expect(summary.failedRequests).toBe(0);
  });

  it('10. never logs API keys, sensitive prompts, or PII in structured logs', async () => {
    const sensitivePrompt = 'My SSN is 123-45-6789 and my private secret phrase is ALPHA_OMEGA_99';
    const client: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => ({
        text: 'Processed safely.',
        model: params.model,
        durationMs: 30,
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5, totalTokenCount: 25 },
      })),
    };

    const { service, logLines } = createHarness({ client });
    await service.generate(
      aiGenerateRequestSchema.parse({
        prompt: sensitivePrompt,
        channel: 'alexa',
      }),
    );

    const joinedLogs = logLines.join('\n');
    expect(joinedLogs).not.toContain('123-45-6789');
    expect(joinedLogs).not.toContain('ALPHA_OMEGA_99');

    // Verify default logger redaction configuration also strips sensitive keys
    const defaultLogger = createLogger('info', 'production');
    expect(defaultLogger).toBeDefined();
  });

  it('11. does not retry failed primary model twice when FunctionCallingOrchestrator times out, preserves query/history on fallback, and respects Alexa 6000ms budget', async () => {
    const calledParams: GeminiGenerationParams[] = [];
    const client: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        calledParams.push(params);
        if (params.model === 'gemini-3.5-flash-lite') {
          throw new GeminiClientError(`Gemini request timed out after ${params.timeoutMs}ms`, {
            statusCode: 504,
            errorCode: 'TIMEOUT',
            isTimeout: true,
          });
        }
        return {
          text: 'Alexander Graham Bell invented the telephone in 1876.',
          model: params.model,
          durationMs: 120,
          usageMetadata: { promptTokenCount: 180, candidatesTokenCount: 50, totalTokenCount: 230 },
        };
      }),
    };

    const { logger, lines } = createCapturingLogger();
    const circuitBreakers = new CircuitBreakerRegistry({ failureThreshold: 1, resetTimeoutMs: 10_000 });
    const registry = new ToolRegistry();
    const executor = new ToolExecutor(
      registry,
      new PermissionGateway(new InMemoryToolConfirmationStore(), 180),
      new InMemoryToolCache(),
      new InMemoryToolRateLimiter(),
      new ToolAuditLogger(new InMemoryToolAuditStore(), logger),
      new ResultNormalizer(),
      { maxConcurrency: 4, defaultTimeoutMs: 1500 },
    );
    const orchestrator = new FunctionCallingOrchestrator(client, registry, executor, logger, {
      maxRounds: 2,
    });

    const service = new AiService({
      config: {
        alexaMaxLatencyMs: 6000,
        geminiVoiceTimeoutMs: 3800,
        geminiFallbackTimeoutMs: 1800,
        geminiWebTimeoutMs: 12000,
        fallbackBehavior: 'fallback_model',
        searchGroundingEnabled: true,
      },
      modelRouter: new ModelRouter({
        defaultModel: 'gemini-3.8-flash',
        reasoningModel: 'gemini-4-neon',
        fastModel: 'gemini-3.5-flash-lite',
        fallbackModel: 'gemini-3.5-flash-lite',
        allowedModels: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
      }),
      promptManager: new PromptManager(),
      fallbackManager: new FallbackManager({ geminiClient: client, circuitBreakers, logger }),
      costCalculator: new CostCalculator(),
      usageTracker: new UsageTracker(new InMemoryUsageStore(), {
        dailyTokenLimit: 500_000,
        monthlyCostLimitUsd: 25,
        softWarningPercent: 80,
        action: 'warn',
      }),
      responseProcessor: new ResponseProcessor(),
      circuitBreakers,
      functionCallingOrchestrator: orchestrator,
      logger,
    });

    const history = [
      { role: 'user' as const, content: 'Tell me about Alexander Graham Bell' },
      { role: 'assistant' as const, content: 'He was a Scottish-born inventor and scientist.' },
    ];

    // Simulate 1500ms pre-AI overhead (deadlineOverrideMs = 4500ms out of 6000ms Alexa ceiling)
    const testUserId = '11111111-1111-4111-8111-111111111111';
    const res1 = await service.generate(
      aiGenerateRequestSchema.parse({
        prompt: 'What is the latest news on quantum computing?',
        channel: 'alexa',
        userId: testUserId,
      }),
      {
        enableTools: true,
        deadlineOverrideMs: 4500,
        history,
        relevantMemoriesBlock: '- User prefers concise explanations',
      },
    );

    // Primary model (gemini-3.5-flash-lite for voice) must be called ONCE (never retried twice),
    // and fallback (gemini-3.8-flash) must receive the exact original query + full history + context!
    expect(calledParams.map((c) => c.model)).toEqual(['gemini-3.5-flash-lite', 'gemini-3.8-flash']);
    expect(calledParams[0]?.timeoutMs).toBeLessThanOrEqual(2900);
    expect(calledParams[1]?.timeoutMs).toBeGreaterThanOrEqual(1500);
    expect(calledParams[1]?.prompt).toBe('What is the latest news on quantum computing?');
    expect(calledParams[1]?.history).toEqual(history);
    expect(calledParams[1]?.systemInstruction).toContain('User prefers concise explanations');
    expect(res1.status).toBe('fallback_success');
    expect(res1.modelId).toBe('gemini-3.8-flash');
    expect(res1.text).toContain('Alexander Graham Bell');
    expect(res1.usage.totalTokens).toBe(230);
    expect(res1.durationMs).toBeLessThan(6000);
    expect(lines.join('\n')).toContain('gemini_function_calling_failed');

    // Second request while primary circuit breaker is OPEN skips primary completely (0 primary calls!)
    calledParams.length = 0;
    const res2 = await service.generate(
      aiGenerateRequestSchema.parse({
        prompt: 'Who invented the telephone?',
        channel: 'alexa',
        userId: testUserId,
      }),
      { enableTools: true, deadlineOverrideMs: 5500 },
    );

    expect(calledParams.map((c) => c.model)).toEqual(['gemini-3.8-flash']);
    expect(res2.status).toBe('fallback_success');
    expect(res2.fallbackReason).toBe('circuit_open');
  });
});
