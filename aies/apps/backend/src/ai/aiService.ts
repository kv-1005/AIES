import crypto from 'node:crypto';
import type {
  AiGenerateResponse,
  AiUsageSummary,
  CircuitBreakerSnapshot,
  ConversationTurnMessage,
  FallbackBehavior,
  NormalizedToolResult,
  UserRole,
} from '@aies/shared-types';
import type { Logger } from 'pino';
import type { FunctionCallingOrchestrator } from '../tools/functionCallingOrchestrator.js';
import type { CircuitBreakerRegistry } from './circuitBreaker.js';
import type { CostCalculator } from './costCalculator.js';
import {
  buildGracefulFallbackMessage,
  classifyGeminiError,
  shouldTripCircuitBreaker,
  type FallbackManager,
} from './fallbackManager.js';
import { GeminiClientError } from './geminiClient.js';
import type { ModelRouter, ModelRouterConfig } from './modelRouter.js';
import type { PromptManager } from './promptManager.js';
import type { ResponseProcessor } from './responseProcessor.js';
import type { ValidatedAiGenerateRequest } from './schemas.js';
import type { UsageTracker } from './usageTracker.js';

export interface AiServiceConfig {
  alexaMaxLatencyMs: number;
  geminiVoiceTimeoutMs: number;
  geminiFallbackTimeoutMs: number;
  geminiWebTimeoutMs: number;
  fallbackBehavior: FallbackBehavior;
  searchGroundingEnabled: boolean;
}

export interface AiServiceDeps {
  config: AiServiceConfig;
  modelRouter: ModelRouter;
  promptManager: PromptManager;
  fallbackManager: FallbackManager;
  costCalculator: CostCalculator;
  usageTracker: UsageTracker;
  responseProcessor: ResponseProcessor;
  circuitBreakers: CircuitBreakerRegistry;
  functionCallingOrchestrator?: FunctionCallingOrchestrator;
  logger: Logger;
}

export interface AiGenerateContextOptions {
  history?: ConversationTurnMessage[];
  conversationSummary?: string;
  resolvedReferenceHint?: string;
  languageInstruction?: string;
  relevantMemoriesBlock?: string;
  deadlineOverrideMs?: number;
  enableTools?: boolean;
  userRole?: UserRole;
  sessionId?: string;
}

export type AiGenerateWithToolsResponse = AiGenerateResponse & {
  toolResults?: NormalizedToolResult<unknown>[];
};

/**
 * Channel-independent Gemini Intelligence Engine orchestrator.
 * Reusable across Amazon Alexa, React Dashboard, Voice Testing Lab, and future interfaces.
 */
export class AiService {
  constructor(private readonly deps: AiServiceDeps) {}

  public async generate(
    input: ValidatedAiGenerateRequest,
    context?: AiGenerateContextOptions,
  ): Promise<AiGenerateWithToolsResponse> {
    const requestStart = performance.now();
    const isVoice = input.channel === 'alexa' || input.channel === 'voice_lab';

    // 1. Evaluate configurable usage limits before invoking Gemini
    const policy = await this.deps.usageTracker.evaluateLimits(input.userId);
    if (!policy.allowed) {
      const safeMessage = buildGracefulFallbackMessage(input.channel, 'usage_limit_exceeded');
      const processed = this.deps.responseProcessor.process({
        rawText: safeMessage,
        channel: input.channel,
        voiceWordBudget: 80,
        includeSsml: input.includeSsml,
      });
      const durationMs = Math.max(1, Math.round(performance.now() - requestStart));

      await this.deps.usageTracker.recordUsage({
        userId: input.userId,
        conversationId: input.conversationId,
        provider: 'gemini',
        modelId: 'usage_limit_guard',
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        usageEstimated: false,
        durationMs,
        status: 'degraded_fallback',
        fallbackUsed: true,
        errorCategory: 'usage_limit_exceeded',
        createdAt: new Date(),
      });

      return {
        ...processed,
        modelId: 'usage_limit_guard',
        primaryModelId: this.deps.modelRouter.getConfig().defaultModel,
        status: 'degraded_fallback',
        fallbackUsed: true,
        fallbackReason: 'usage_limit_exceeded',
        durationMs,
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          usageEstimated: false,
        },
        usageLimitWarning: policy.warning,
      };
    }

    // 2. Route primary & fallback models
    const routing = this.deps.modelRouter.route({
      channel: input.channel,
      mode: input.mode,
      modelOverride: input.modelOverride,
      downgradeForUsageLimit: policy.shouldDowngradeModel,
    });

    // 3. Build structured prompt without logging prompt contents
    const promptBuild = this.deps.promptManager.build({
      prompt: input.prompt,
      channel: input.channel,
      mode: input.mode,
      personality: input.personality,
      responseLength: input.responseLength,
      language: input.language,
      temperature: input.temperature,
      maxOutputTokens: input.maxOutputTokens,
      customSystemInstruction: input.customSystemInstruction,
      conversationSummary: context?.conversationSummary,
      resolvedReferenceHint: context?.resolvedReferenceHint,
      languageInstruction: context?.languageInstruction,
      relevantMemoriesBlock: context?.relevantMemoriesBlock,
    });

    // 4. Enforce conservative channel deadlines (voice strictly <= alexaMaxLatencyMs)
    const baseDeadlineMs = isVoice
      ? this.deps.config.alexaMaxLatencyMs
      : this.deps.config.geminiWebTimeoutMs + this.deps.config.geminiFallbackTimeoutMs;
    const deadlineMs =
      context?.deadlineOverrideMs !== undefined
        ? Math.min(baseDeadlineMs, Math.max(0, context.deadlineOverrideMs))
        : baseDeadlineMs;
    const fallbackTimeoutMs = Math.min(
      isVoice
        ? this.deps.config.geminiFallbackTimeoutMs
        : Math.min(this.deps.config.geminiWebTimeoutMs, 6000),
      deadlineMs,
    );

    // On voice channels, reserve room for the fast fallback model whenever total remaining budget permits
    const hasDistinctFallback =
      this.deps.config.fallbackBehavior === 'fallback_model' &&
      Boolean(routing.fallbackModel) &&
      routing.fallbackModel !== routing.primaryModel;
    const voiceFallbackReserveMs =
      isVoice && hasDistinctFallback && deadlineMs > 2400 ? Math.min(fallbackTimeoutMs, 1600) : 0;
    const primaryTimeoutMs = Math.min(
      isVoice ? this.deps.config.geminiVoiceTimeoutMs : this.deps.config.geminiWebTimeoutMs,
      Math.max(600, deadlineMs - voiceFallbackReserveMs),
      deadlineMs,
    );

    const cacheKey =
      !context?.history || context.history.length === 0
        ? crypto
            .createHash('sha256')
            .update(`${input.channel}:${input.mode}:${input.language}:${promptBuild.userPrompt}`)
            .digest('hex')
        : undefined;

    // 5. Execute through FunctionCallingOrchestrator (when enabled) or FallbackManager
    let toolResults: NormalizedToolResult<unknown>[] | undefined;
    let execResult: Awaited<ReturnType<FallbackManager['execute']>>;

    const primaryBreaker = this.deps.circuitBreakers.get(routing.primaryModel);

    if (
      context?.enableTools &&
      this.deps.functionCallingOrchestrator &&
      input.userId &&
      primaryBreaker.canExecute()
    ) {
      const fcStartMs = performance.now();
      try {
        const fcOutcome = await this.deps.functionCallingOrchestrator.run({
          model: routing.primaryModel,
          promptBuild,
          history: context.history,
          userId: input.userId,
          userRole: context.userRole ?? 'user',
          channel: input.channel,
          conversationId: input.conversationId,
          sessionId: context.sessionId,
          deadlineMs,
          perCallTimeoutMs: primaryTimeoutMs,
        });
        primaryBreaker.recordSuccess();
        toolResults = fcOutcome.toolResults;
        execResult = {
          status: 'success',
          text: fcOutcome.text,
          modelId: fcOutcome.model,
          primaryModelId: routing.primaryModel,
          fallbackUsed: false,
          usageMetadata: fcOutcome.usageMetadata,
          sources: fcOutcome.sources.length > 0 ? fcOutcome.sources : undefined,
          durationMs: fcOutcome.durationMs,
          attempts: [
            {
              modelId: fcOutcome.model,
              durationMs: fcOutcome.durationMs,
              success: true,
            },
          ],
        };
      } catch (fcErr) {
        const fcDurationMs = Math.max(1, Math.round(performance.now() - fcStartMs));
        const fcErrorCategory = classifyGeminiError(fcErr);
        if (shouldTripCircuitBreaker(fcErrorCategory)) {
          primaryBreaker.recordFailure();
        }
        const remainingDeadlineMs = Math.max(
          0,
          deadlineMs - Math.round(performance.now() - requestStart),
        );

        this.deps.logger.warn(
          {
            event: 'gemini_function_calling_failed',
            model: routing.primaryModel,
            channel: input.channel,
            errorCategory: fcErrorCategory,
            statusCode: fcErr instanceof GeminiClientError ? fcErr.statusCode : undefined,
            durationMs: fcDurationMs,
            timeoutBudgetMs: primaryTimeoutMs,
            remainingBudgetMs: remainingDeadlineMs,
          },
          'Primary Gemini function-calling request failed; escalating directly to fallback',
        );

        // Escalate directly to fallbackModel without retrying the same failed primaryModel
        execResult = await this.deps.fallbackManager.execute({
          channel: input.channel,
          primaryModel: routing.primaryModel,
          fallbackModel: routing.fallbackModel,
          fallbackBehavior: this.deps.config.fallbackBehavior,
          promptBuild,
          history: context.history,
          enableSearchGrounding: Boolean(
            input.enableSearchGrounding && this.deps.config.searchGroundingEnabled,
          ),
          deadlineMs: remainingDeadlineMs,
          primaryTimeoutMs,
          fallbackTimeoutMs,
          cacheKey,
          priorPrimaryFailure: {
            errorCategory: fcErrorCategory,
            durationMs: fcDurationMs,
          },
        });
      }
    } else {
      execResult = await this.deps.fallbackManager.execute({
        channel: input.channel,
        primaryModel: routing.primaryModel,
        fallbackModel: routing.fallbackModel,
        fallbackBehavior: this.deps.config.fallbackBehavior,
        promptBuild,
        history: context?.history,
        enableSearchGrounding: Boolean(
          input.enableSearchGrounding && this.deps.config.searchGroundingEnabled,
        ),
        deadlineMs,
        primaryTimeoutMs,
        fallbackTimeoutMs,
        cacheKey,
      });
    }

    // 6. Compute usage & cost (only bill actual Gemini completions)
    const billable =
      execResult.status === 'success' ||
      (execResult.status === 'fallback_success' && execResult.modelId !== 'cache');

    const usage = this.deps.costCalculator.compute({
      modelId: execResult.modelId,
      usageMetadata: execResult.usageMetadata,
      promptText: `${promptBuild.systemInstruction}\n${promptBuild.userPrompt}`,
      outputText: execResult.text,
      billable,
    });

    // 7. Record usage metrics (never logs prompts, PII, or API keys)
    await this.deps.usageTracker.recordUsage({
      userId: input.userId,
      conversationId: input.conversationId,
      provider: 'gemini',
      modelId: execResult.modelId,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      estimatedCostUsd: usage.estimatedCostUsd,
      usageEstimated: usage.usageEstimated,
      durationMs: execResult.durationMs,
      status: execResult.status,
      fallbackUsed: execResult.fallbackUsed,
      errorCategory: execResult.fallbackReason,
      createdAt: new Date(),
    });

    this.deps.logger.info(
      {
        channel: input.channel,
        mode: input.mode,
        modelId: execResult.modelId,
        status: execResult.status,
        fallbackUsed: execResult.fallbackUsed,
        durationMs: execResult.durationMs,
        totalTokens: usage.totalTokens,
        estimatedCostUsd: usage.estimatedCostUsd,
      },
      'AI generation request completed',
    );

    // 8. Process output for target channel
    const processed = this.deps.responseProcessor.process({
      rawText: execResult.text,
      channel: input.channel,
      voiceWordBudget: promptBuild.voiceWordBudget,
      includeSsml: input.includeSsml,
    });

    return {
      ...processed,
      modelId: execResult.modelId,
      primaryModelId: execResult.primaryModelId,
      status: execResult.status,
      fallbackUsed: execResult.fallbackUsed,
      ...(execResult.fallbackReason ? { fallbackReason: execResult.fallbackReason } : {}),
      durationMs: execResult.durationMs,
      usage,
      ...(execResult.sources ? { sources: execResult.sources } : {}),
      ...(toolResults && toolResults.length > 0 ? { toolResults } : {}),
      ...(policy.warning ? { usageLimitWarning: policy.warning } : {}),
    };
  }

  public getModelsAndHealth(): {
    models: ModelRouterConfig;
    budgets: {
      alexaMaxLatencyMs: number;
      geminiVoiceTimeoutMs: number;
      geminiFallbackTimeoutMs: number;
      geminiWebTimeoutMs: number;
      fallbackBehavior: FallbackBehavior;
    };
    circuitBreakers: CircuitBreakerSnapshot[];
  } {
    return {
      models: this.deps.modelRouter.getConfig(),
      budgets: {
        alexaMaxLatencyMs: this.deps.config.alexaMaxLatencyMs,
        geminiVoiceTimeoutMs: this.deps.config.geminiVoiceTimeoutMs,
        geminiFallbackTimeoutMs: this.deps.config.geminiFallbackTimeoutMs,
        geminiWebTimeoutMs: this.deps.config.geminiWebTimeoutMs,
        fallbackBehavior: this.deps.config.fallbackBehavior,
      },
      circuitBreakers: this.deps.circuitBreakers.getAllSnapshots(),
    };
  }

  public async getUsageSummary(userId?: string): Promise<AiUsageSummary> {
    return this.deps.usageTracker.getSummary(userId);
  }
}
