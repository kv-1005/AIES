import crypto from 'node:crypto';
import type {
  NormalizedToolResult,
  ToolErrorCategory,
  ToolExecutionStatus,
} from '@aies/shared-types';
import { redactSecrets } from '@aies/shared-utils';
import { hashToolArgs, type PermissionGateway } from './permissionGateway.js';
import type { ResultNormalizer } from './resultNormalizer.js';
import type { ToolAuditLogger } from './toolAuditLogger.js';
import type { ToolRegistry } from './toolRegistry.js';
import {
  ToolProviderError,
  type ExecuteToolParams,
  type IToolCache,
  type IToolRateLimiter,
  type RegisteredTool,
  type ToolProviderOutput,
} from './types.js';

export interface ToolExecutorConfig {
  maxConcurrency: number;
  defaultTimeoutMs: number;
}

/**
 * Simple counting semaphore to bound concurrent external provider calls.
 */
class ConcurrencySemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {}

  public async acquire(): Promise<void> {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  public release(): void {
    const next = this.waiters.shift();
    if (next) {
      // Hand off active slot directly to next queued waiter
      next();
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }
}

export function classifyToolError(err: unknown): {
  category: ToolErrorCategory;
  message: string;
  retryable: boolean;
  status: ToolExecutionStatus;
} {
  if (err instanceof ToolProviderError) {
    const status: ToolExecutionStatus =
      err.category === 'timeout'
        ? 'timeout'
        : err.category === 'rate_limited'
          ? 'rate_limited'
          : 'failed';
    return {
      category: err.category,
      message: err.message,
      retryable: err.retryable,
      status,
    };
  }

  const raw = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (raw.includes('abort') || raw.includes('cancel')) {
    return {
      category: 'cancelled',
      message: 'Tool execution was cancelled or exceeded its deadline.',
      retryable: false,
      status: 'timeout',
    };
  }
  if (raw.includes('timeout') || raw.includes('timed out')) {
    return {
      category: 'timeout',
      message: 'The external data provider took too long to respond.',
      retryable: true,
      status: 'timeout',
    };
  }
  if (raw.includes('429') || raw.includes('rate limit')) {
    return {
      category: 'rate_limited',
      message: 'The external data provider is temporarily rate-limited.',
      retryable: false,
      status: 'rate_limited',
    };
  }
  if (raw.includes('fetch failed') || raw.includes('econn') || raw.includes('network')) {
    return {
      category: 'provider_unavailable',
      message: 'Unable to reach the external data provider right now.',
      retryable: true,
      status: 'failed',
    };
  }

  return {
    category: 'unknown',
    message: 'An unexpected error occurred while fetching external data.',
    retryable: false,
    status: 'failed',
  };
}

/**
 * Executes registered tools through the full security & resilience pipeline:
 * Registry lookup -> Zod validation -> Permission Gateway -> Rate Limiting ->
 * Concurrency Control -> Scoped Cache -> Timeout/Cancellation -> Idempotent-Only Retries ->
 * Normalization -> Audit Logging.
 */
export class ToolExecutor {
  private readonly semaphore: ConcurrencySemaphore;

  constructor(
    private readonly registry: ToolRegistry,
    private readonly permissionGateway: PermissionGateway,
    private readonly cache: IToolCache,
    private readonly rateLimiter: IToolRateLimiter,
    private readonly auditLogger: ToolAuditLogger,
    private readonly normalizer: ResultNormalizer,
    private readonly config: ToolExecutorConfig,
  ) {
    this.semaphore = new ConcurrencySemaphore(config.maxConcurrency);
  }

  public async execute(params: ExecuteToolParams): Promise<NormalizedToolResult<unknown>> {
    const executionId = crypto.randomUUID();
    const startedAt = new Date();
    const startMs = performance.now();

    // 1. Lookup tool in registry
    const tool = this.registry.resolve(params.toolIdOrName);
    if (!tool) {
      const durationMs = Math.max(1, Math.round(performance.now() - startMs));
      const res = this.normalizer.failure({
        executionId,
        toolId: params.toolIdOrName,
        provider: 'unknown',
        category: 'not_found',
        message: `Tool "${params.toolIdOrName}" is not registered.`,
        retryable: false,
        durationMs,
      });
      await this.auditLogger.log({
        executionId,
        userId: params.userId,
        conversationId: params.conversationId ?? null,
        sessionId: params.sessionId ?? null,
        toolId: params.toolIdOrName,
        toolName: params.toolIdOrName,
        provider: 'unknown',
        riskLevel: 'LOW',
        argumentsSanitized: redactSecrets(params.rawArguments),
        status: 'denied',
        requiresConfirmation: false,
        confirmedByUser: null,
        cacheHit: false,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs,
        errorCategory: 'not_found',
        errorMessage: res.error?.message ?? null,
        resultSummary: null,
      });
      return res;
    }

    // 2. Validate arguments strictly with Zod
    const parsedArgs = tool.inputSchema.safeParse(params.rawArguments);
    if (!parsedArgs.success) {
      const durationMs = Math.max(1, Math.round(performance.now() - startMs));
      const issueSummary = parsedArgs.error.issues
        .map((i) => `${i.path.join('.') || 'args'}: ${i.message}`)
        .join('; ');
      const res = this.normalizer.failure({
        executionId,
        toolId: tool.toolId,
        provider: tool.provider,
        category: 'validation_error',
        message: `Invalid arguments for ${tool.name}: ${issueSummary}`,
        retryable: false,
        durationMs,
      });
      await this.auditLogger.log({
        executionId,
        userId: params.userId,
        conversationId: params.conversationId ?? null,
        sessionId: params.sessionId ?? null,
        toolId: tool.toolId,
        toolName: tool.name,
        provider: tool.provider,
        riskLevel: tool.riskLevel,
        argumentsSanitized: redactSecrets(params.rawArguments),
        status: 'failed',
        requiresConfirmation: false,
        confirmedByUser: null,
        cacheHit: false,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs,
        errorCategory: 'validation_error',
        errorMessage: res.error?.message ?? null,
        resultSummary: null,
      });
      return res;
    }

    const validatedArgs = parsedArgs.data as Record<string, unknown>;

    // 3. Enforce centralized Permission Gateway
    const authz = await this.permissionGateway.authorize({
      tool,
      userId: params.userId,
      userRole: params.userRole,
      validatedArgs,
      conversationId: params.conversationId,
      confirmationId: params.confirmationId,
    });

    if (!authz.allowed) {
      const durationMs = Math.max(1, Math.round(performance.now() - startMs));
      const isApproval = authz.decision === 'AWAITING_CONFIRMATION';
      const res = this.normalizer.failure({
        executionId,
        toolId: tool.toolId,
        provider: tool.provider,
        category: isApproval ? 'approval_required' : 'permission_denied',
        message: isApproval ? authz.promptText ?? authz.reason : authz.reason,
        retryable: false,
        durationMs,
        requiresConfirmation: isApproval,
        confirmationId: authz.confirmationId,
      });

      await this.auditLogger.log({
        executionId,
        userId: params.userId,
        conversationId: params.conversationId ?? null,
        sessionId: params.sessionId ?? null,
        toolId: tool.toolId,
        toolName: tool.name,
        provider: tool.provider,
        riskLevel: tool.riskLevel,
        argumentsSanitized: redactSecrets(validatedArgs),
        status: isApproval ? 'awaiting_confirmation' : 'denied',
        requiresConfirmation: isApproval,
        confirmedByUser: null,
        cacheHit: false,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs,
        errorCategory: isApproval ? 'approval_required' : 'permission_denied',
        errorMessage: authz.reason,
        resultSummary: authz.confirmationId ? { confirmationId: authz.confirmationId } : null,
      });
      return res;
    }

    // 4. Enforce per-user per-tool rate limiting
    const rlKey = `${params.userId}:${tool.toolId}`;
    const rate = await this.rateLimiter.consume(
      rlKey,
      tool.rateLimit.maxRequests,
      tool.rateLimit.windowSeconds,
    );
    if (!rate.allowed) {
      const durationMs = Math.max(1, Math.round(performance.now() - startMs));
      const res = this.normalizer.failure({
        executionId,
        toolId: tool.toolId,
        provider: tool.provider,
        category: 'rate_limited',
        message: `Rate limit exceeded for ${tool.name}. Please try again shortly.`,
        retryable: false,
        durationMs,
      });
      await this.auditLogger.log({
        executionId,
        userId: params.userId,
        conversationId: params.conversationId ?? null,
        sessionId: params.sessionId ?? null,
        toolId: tool.toolId,
        toolName: tool.name,
        provider: tool.provider,
        riskLevel: tool.riskLevel,
        argumentsSanitized: redactSecrets(validatedArgs),
        status: 'rate_limited',
        requiresConfirmation: tool.permissionLevel === 'USER_APPROVAL_REQUIRED',
        confirmedByUser: authz.confirmedByUser,
        cacheHit: false,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs,
        errorCategory: 'rate_limited',
        errorMessage: res.error?.message ?? null,
        resultSummary: null,
      });
      return res;
    }

    // 5. Scoped cache lookup (NEVER caches sensitive/user-specific tools globally)
    const cacheKey = this.buildCacheKey(tool, params.userId, validatedArgs);
    if (cacheKey) {
      const cached = await this.cache.get<unknown>(cacheKey).catch(() => null);
      if (cached) {
        const durationMs = Math.max(1, Math.round(performance.now() - startMs));
        const res = this.normalizer.success({
          executionId,
          toolId: tool.toolId,
          provider: tool.provider,
          data: cached.data,
          voiceSummary: cached.voiceSummary,
          sources: cached.sources,
          retrievedAt: cached.retrievedAt,
          durationMs,
          cacheStatus: 'HIT',
        });
        await this.auditLogger.log({
          executionId,
          userId: params.userId,
          conversationId: params.conversationId ?? null,
          sessionId: params.sessionId ?? null,
          toolId: tool.toolId,
          toolName: tool.name,
          provider: tool.provider,
          riskLevel: tool.riskLevel,
          argumentsSanitized: redactSecrets(validatedArgs),
          status: 'success',
          requiresConfirmation: tool.permissionLevel === 'USER_APPROVAL_REQUIRED',
          confirmedByUser: authz.confirmedByUser,
          cacheHit: true,
          startedAt: startedAt.toISOString(),
          completedAt: new Date().toISOString(),
          durationMs,
          errorCategory: null,
          errorMessage: null,
          resultSummary: cached.auditSummary ?? { cached: true },
        });
        return res;
      }
    }

    // 6. Execute with concurrency control, strict timeout clamped to remaining Alexa deadline, and idempotent-only bounded retries
    await this.semaphore.acquire();
    try {
      const baseTimeout = tool.timeoutMs || this.config.defaultTimeoutMs;
      const maxAttempts = tool.idempotent ? 1 + Math.min(tool.maxRetries ?? 1, 2) : 1;

      let lastErr: unknown;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const elapsedMs = Math.round(performance.now() - startMs);
        const remainingDeadline =
          params.deadlineRemainingMs !== undefined
            ? params.deadlineRemainingMs - elapsedMs
            : baseTimeout;

        const minViableMs = Math.min(250, baseTimeout);
        if (remainingDeadline < minViableMs) {
          lastErr = new ToolProviderError(
            'timeout',
            'Insufficient time remaining within response deadline to run external tool.',
            { retryable: false },
          );
          break;
        }

        const effectiveTimeoutMs = Math.min(baseTimeout, remainingDeadline);

        try {
          const providerOutput = await this.invokeWithTimeout(
            tool,
            validatedArgs,
            {
              executionId,
              userId: params.userId,
              userRole: params.userRole,
              channel: params.channel,
              conversationId: params.conversationId,
              sessionId: params.sessionId,
              timeoutMs: effectiveTimeoutMs,
            },
            params.signal,
          );

          const durationMs = Math.max(1, Math.round(performance.now() - startMs));
          const retrievedAt = providerOutput.retrievedAt ?? new Date().toISOString();

          if (cacheKey) {
            const ttl = providerOutput.cacheTtlSecondsOverride ?? tool.cachePolicy.ttlSeconds;
            void this.cache
              .set(cacheKey, { ...providerOutput, retrievedAt }, ttl)
              .catch(() => {});
          }

          const res = this.normalizer.success({
            executionId,
            toolId: tool.toolId,
            provider: tool.provider,
            data: providerOutput.data,
            voiceSummary: providerOutput.voiceSummary,
            sources: providerOutput.sources,
            retrievedAt,
            durationMs,
            cacheStatus: cacheKey ? 'MISS' : 'BYPASS',
          });

          await this.auditLogger.log({
            executionId,
            userId: params.userId,
            conversationId: params.conversationId ?? null,
            sessionId: params.sessionId ?? null,
            toolId: tool.toolId,
            toolName: tool.name,
            provider: tool.provider,
            riskLevel: tool.riskLevel,
            argumentsSanitized: redactSecrets(validatedArgs),
            status: 'success',
            requiresConfirmation: tool.permissionLevel === 'USER_APPROVAL_REQUIRED',
            confirmedByUser: authz.confirmedByUser,
            cacheHit: false,
            startedAt: startedAt.toISOString(),
            completedAt: new Date().toISOString(),
            durationMs,
            errorCategory: null,
            errorMessage: null,
            resultSummary: providerOutput.auditSummary ?? { sourceCount: providerOutput.sources.length },
          });

          return res;
        } catch (err) {
          lastErr = err;
          const classified = classifyToolError(err);
          // Never retry non-idempotent tools or non-retryable errors (4xx / rate-limit / cancel)
          if (!tool.idempotent || !classified.retryable || attempt >= maxAttempts) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
        }
      }

      const durationMs = Math.max(1, Math.round(performance.now() - startMs));
      const classified = classifyToolError(lastErr);
      const res = this.normalizer.failure({
        executionId,
        toolId: tool.toolId,
        provider: tool.provider,
        category: classified.category,
        message: classified.message,
        retryable: classified.retryable,
        durationMs,
      });

      await this.auditLogger.log({
        executionId,
        userId: params.userId,
        conversationId: params.conversationId ?? null,
        sessionId: params.sessionId ?? null,
        toolId: tool.toolId,
        toolName: tool.name,
        provider: tool.provider,
        riskLevel: tool.riskLevel,
        argumentsSanitized: redactSecrets(validatedArgs),
        status: classified.status,
        requiresConfirmation: tool.permissionLevel === 'USER_APPROVAL_REQUIRED',
        confirmedByUser: authz.confirmedByUser,
        cacheHit: false,
        startedAt: startedAt.toISOString(),
        completedAt: new Date().toISOString(),
        durationMs,
        errorCategory: classified.category,
        errorMessage: classified.message,
        resultSummary: null,
      });

      return res;
    } finally {
      this.semaphore.release();
    }
  }

  private buildCacheKey(
    tool: RegisteredTool<unknown, unknown>,
    userId: string,
    validatedArgs: Record<string, unknown>,
  ): string | null {
    if (!tool.cachePolicy.enabled || tool.cachePolicy.scope === 'NONE') {
      return null;
    }
    const argsHash = hashToolArgs(validatedArgs);
    if (tool.cachePolicy.scope === 'USER_SCOPED') {
      return `user:${userId}:${tool.toolId}:${argsHash}`;
    }
    // GLOBAL scope permitted only for public/non-user-specific read tools
    if (tool.permissionLevel === 'PUBLIC_READ') {
      return `global:${tool.toolId}:${argsHash}`;
    }
    return `user:${userId}:${tool.toolId}:${argsHash}`;
  }

  private async invokeWithTimeout(
    tool: RegisteredTool<unknown, unknown>,
    args: Record<string, unknown>,
    ctxBase: Omit<Parameters<RegisteredTool['execute']>[1], 'signal'>,
    parentSignal?: AbortSignal,
  ): Promise<ToolProviderOutput<unknown>> {
    const controller = new AbortController();

    const onParentAbort = () => controller.abort();
    if (parentSignal) {
      if (parentSignal.aborted) {
        throw new ToolProviderError('cancelled', 'Tool execution was cancelled.', {
          retryable: false,
        });
      }
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new ToolProviderError(
            'timeout',
            `Tool "${tool.name}" timed out after ${ctxBase.timeoutMs}ms.`,
            { retryable: true, statusCode: 504 },
          ),
        );
      }, ctxBase.timeoutMs);
    });

    try {
      return await Promise.race([
        tool.execute(args, { ...ctxBase, signal: controller.signal }),
        timeoutPromise,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}
