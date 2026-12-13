import type { AiChannel, AiErrorCategory } from '@aies/shared-types';
import type { Logger } from 'pino';
import type { CircuitBreakerRegistry } from './circuitBreaker.js';
import { GeminiClientError } from './geminiClient.js';
import type {
  FallbackExecutionInput,
  FallbackExecutionResult,
  ICachedResponseProvider,
  IGeminiClient,
} from './types.js';

const MIN_VIABLE_FALLBACK_BUDGET_MS = 600;

/**
 * Classifies Gemini SDK, HTTP, and network failures into deterministic categories
 * so the Fallback Manager can make safe routing & circuit-breaker decisions.
 */
export function classifyGeminiError(err: unknown): AiErrorCategory {
  if (err instanceof GeminiClientError) {
    if (err.isTimeout || err.errorCode === 'TIMEOUT' || err.statusCode === 504) {
      return 'timeout';
    }
    if (err.errorCode === 'SAFETY_BLOCKED') {
      return 'safety_blocked';
    }
    if (err.errorCode === 'API_KEY_MISSING' || err.statusCode === 401 || err.statusCode === 403) {
      return 'invalid_api_key';
    }
    if (err.statusCode === 429) {
      return 'rate_limit';
    }
    if (err.statusCode === 404 || err.statusCode === 500 || err.statusCode === 502 || err.statusCode === 503) {
      return 'model_unavailable';
    }
  }

  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();

  if (msg.includes('api key') || msg.includes('api_key_invalid') || msg.includes('unauthenticated') || msg.includes('permission denied')) {
    return 'invalid_api_key';
  }
  if (msg.includes('429') || msg.includes('rate limit') || msg.includes('resource_exhausted') || msg.includes('quota')) {
    return 'rate_limit';
  }
  if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('abort')) {
    return 'timeout';
  }
  if (msg.includes('safety') || msg.includes('blocked')) {
    return 'safety_blocked';
  }
  if (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('overloaded') ||
    msg.includes('unavailable') ||
    msg.includes('model not found') ||
    msg.includes('404')
  ) {
    return 'model_unavailable';
  }
  if (
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed') ||
    msg.includes('network')
  ) {
    return 'network_error';
  }

  return 'unknown';
}

export function shouldTripCircuitBreaker(category: AiErrorCategory): boolean {
  return (
    category === 'rate_limit' ||
    category === 'timeout' ||
    category === 'model_unavailable' ||
    category === 'network_error'
  );
}

export function isEligibleForFallbackModel(category: AiErrorCategory): boolean {
  // Never waste latency retrying a fallback model when the API key is invalid or content was safety-blocked
  return category !== 'invalid_api_key' && category !== 'safety_blocked';
}

export function buildGracefulFallbackMessage(channel: AiChannel, reason: AiErrorCategory): string {
  const isVoice = channel === 'alexa' || channel === 'voice_lab';

  if (reason === 'safety_blocked') {
    return isVoice
      ? "I can't help with that request. Please try asking something else."
      : 'I cannot fulfill that request due to safety guidelines. Please rephrase or try another topic.';
  }

  if (reason === 'rate_limit') {
    return isVoice
      ? "I'm handling a lot of requests right now. Please try again in a moment."
      : 'The AI service is currently experiencing high demand. Please retry shortly.';
  }

  if (reason === 'timeout') {
    return isVoice
      ? 'That took a bit too long to answer. Please ask again or try a shorter question.'
      : 'The request timed out before a complete answer was ready. Please try again.';
  }

  if (reason === 'usage_limit_exceeded') {
    return isVoice
      ? 'Your AI usage limit has been reached for now. You can adjust limits in the dashboard.'
      : 'Configured AI usage limit has been reached. Adjust usage limits in the dashboard to continue.';
  }

  // invalid_api_key, circuit_open, model_unavailable, network_error, unknown:
  // Never expose internal error details, keys, or stack traces.
  return isVoice
    ? "I'm having trouble reaching my AI engine right now. Please try again shortly."
    : 'The AI intelligence service is temporarily unavailable. Please try again shortly.';
}

export interface FallbackManagerDeps {
  geminiClient: IGeminiClient;
  circuitBreakers: CircuitBreakerRegistry;
  logger: Logger;
  cacheProvider?: ICachedResponseProvider;
}

/**
 * Coordinates primary execution, circuit breakers, strict deadline budgeting,
 * fallback model execution, optional cache lookup, and safe graceful messages.
 */
export class FallbackManager {
  constructor(private readonly deps: FallbackManagerDeps) {}

  public async execute(input: FallbackExecutionInput): Promise<FallbackExecutionResult> {
    const startMs = performance.now();
    const attempts: FallbackExecutionResult['attempts'] = [];

    const remainingBudget = () => Math.max(0, Math.floor(input.deadlineMs - (performance.now() - startMs)));

    // 1. Primary attempt (skip if already attempted upstream or if circuit breaker is OPEN)
    const primaryBreaker = this.deps.circuitBreakers.get(input.primaryModel);
    let primaryErrorCategory: AiErrorCategory | undefined;

    if (input.priorPrimaryFailure) {
      primaryErrorCategory = input.priorPrimaryFailure.errorCategory;
      attempts.push({
        modelId: input.primaryModel,
        durationMs: input.priorPrimaryFailure.durationMs,
        success: false,
        errorCategory: input.priorPrimaryFailure.errorCategory,
      });
    } else if (!primaryBreaker.canExecute()) {
      primaryErrorCategory = 'circuit_open';
      attempts.push({
        modelId: input.primaryModel,
        durationMs: 0,
        success: false,
        errorCategory: 'circuit_open',
      });
      this.deps.logger.warn(
        { model: input.primaryModel, channel: input.channel },
        'Primary Gemini circuit breaker OPEN; skipping primary call',
      );
    } else {
      const effectiveTimeout = Math.min(input.primaryTimeoutMs, remainingBudget());
      if (effectiveTimeout < MIN_VIABLE_FALLBACK_BUDGET_MS) {
        primaryErrorCategory = 'timeout';
      } else {
        const attemptStart = performance.now();
        try {
          const result = await this.deps.geminiClient.generateContent({
            model: input.primaryModel,
            prompt: input.promptBuild.userPrompt,
            history: input.history,
            systemInstruction: input.promptBuild.systemInstruction,
            temperature: input.promptBuild.temperature,
            maxOutputTokens: input.promptBuild.maxOutputTokens,
            timeoutMs: effectiveTimeout,
            enableSearchGrounding: input.enableSearchGrounding,
          });

          primaryBreaker.recordSuccess();
          attempts.push({
            modelId: input.primaryModel,
            durationMs: result.durationMs,
            success: true,
          });

          if (input.cacheKey && this.deps.cacheProvider?.set && result.text) {
            void this.deps.cacheProvider.set(input.cacheKey, result.text, 300).catch(() => {});
          }

          return {
            status: 'success',
            text: result.text,
            modelId: result.model,
            primaryModelId: input.primaryModel,
            fallbackUsed: false,
            usageMetadata: result.usageMetadata,
            sources: result.sources,
            durationMs: Math.max(1, Math.round(performance.now() - startMs)),
            attempts,
          };
        } catch (err) {
          const attemptDuration = Math.max(1, Math.round(performance.now() - attemptStart));
          primaryErrorCategory = classifyGeminiError(err);

          if (shouldTripCircuitBreaker(primaryErrorCategory)) {
            primaryBreaker.recordFailure();
          }

          attempts.push({
            modelId: input.primaryModel,
            durationMs: attemptDuration,
            success: false,
            errorCategory: primaryErrorCategory,
          });

          this.deps.logger.warn(
            {
              model: input.primaryModel,
              channel: input.channel,
              errorCategory: primaryErrorCategory,
              statusCode: err instanceof GeminiClientError ? err.statusCode : undefined,
              timeoutBudgetMs: effectiveTimeout,
              remainingBudgetMs: remainingBudget(),
              durationMs: attemptDuration,
            },
            'Primary Gemini request failed',
          );
        }
      }
    }

    const failureReason: AiErrorCategory = primaryErrorCategory ?? 'unknown';

    // 2. Fallback model attempt (only when configured, recoverable, breaker allows, and deadline budget remains)
    if (
      input.fallbackBehavior === 'fallback_model' &&
      input.fallbackModel &&
      input.fallbackModel !== input.primaryModel &&
      isEligibleForFallbackModel(failureReason)
    ) {
      const budgetLeft = remainingBudget();
      const fallbackTimeout = Math.min(input.fallbackTimeoutMs, budgetLeft);
      const fallbackBreaker = this.deps.circuitBreakers.get(input.fallbackModel);

      if (fallbackTimeout >= MIN_VIABLE_FALLBACK_BUDGET_MS && fallbackBreaker.canExecute()) {
        const attemptStart = performance.now();
        try {
          const fallbackResult = await this.deps.geminiClient.generateContent({
            model: input.fallbackModel,
            prompt: input.promptBuild.userPrompt,
            history: input.history,
            systemInstruction: input.promptBuild.systemInstruction,
            temperature: input.promptBuild.temperature,
            maxOutputTokens: Math.min(input.promptBuild.maxOutputTokens, 512),
            timeoutMs: fallbackTimeout,
            // Disable grounding on emergency fallback to guarantee fastest response
            enableSearchGrounding: false,
          });

          fallbackBreaker.recordSuccess();
          attempts.push({
            modelId: input.fallbackModel,
            durationMs: fallbackResult.durationMs,
            success: true,
          });

          return {
            status: 'fallback_success',
            text: fallbackResult.text,
            modelId: fallbackResult.model,
            primaryModelId: input.primaryModel,
            fallbackUsed: true,
            fallbackReason: failureReason,
            usageMetadata: fallbackResult.usageMetadata,
            sources: fallbackResult.sources,
            durationMs: Math.max(1, Math.round(performance.now() - startMs)),
            attempts,
          };
        } catch (err) {
          const attemptDuration = Math.max(1, Math.round(performance.now() - attemptStart));
          const fallbackErrCategory = classifyGeminiError(err);
          if (shouldTripCircuitBreaker(fallbackErrCategory)) {
            fallbackBreaker.recordFailure();
          }
          attempts.push({
            modelId: input.fallbackModel,
            durationMs: attemptDuration,
            success: false,
            errorCategory: fallbackErrCategory,
          });
          this.deps.logger.warn(
            {
              model: input.fallbackModel,
              channel: input.channel,
              errorCategory: fallbackErrCategory,
              durationMs: attemptDuration,
            },
            'Fallback Gemini model also failed',
          );
        }
      }
    }

    // 3. Cached response fallback (if configured and available)
    if (
      input.fallbackBehavior === 'cached_response' &&
      input.cacheKey &&
      this.deps.cacheProvider
    ) {
      try {
        const cached = await this.deps.cacheProvider.get(input.cacheKey);
        if (cached) {
          return {
            status: 'fallback_success',
            text: cached,
            modelId: 'cache',
            primaryModelId: input.primaryModel,
            fallbackUsed: true,
            fallbackReason: failureReason,
            durationMs: Math.max(1, Math.round(performance.now() - startMs)),
            attempts,
          };
        }
      } catch {
        // Ignore cache lookup failure and fall through to graceful message
      }
    }

    // 4. Safe graceful fallback message (never throws raw SDK errors to Alexa or frontend)
    return {
      status: 'degraded_fallback',
      text: buildGracefulFallbackMessage(input.channel, failureReason),
      modelId: 'graceful_fallback',
      primaryModelId: input.primaryModel,
      fallbackUsed: true,
      fallbackReason: failureReason,
      durationMs: Math.max(1, Math.round(performance.now() - startMs)),
      attempts,
    };
  }
}
