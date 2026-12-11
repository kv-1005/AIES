import type {
  AiChannel,
  NormalizedToolResult,
  PendingToolConfirmation,
  ToolCachePolicy,
  ToolErrorCategory,
  ToolExecutionAuditRecord,
  ToolPermissionLevel,
  ToolRateLimitPolicy,
  ToolRiskLevel,
  ToolSourceAttribution,
  UserRole,
} from '@aies/shared-types';
import type { z } from 'zod';

export class ToolProviderError extends Error {
  public readonly category: ToolErrorCategory;
  public readonly retryable: boolean;
  public readonly statusCode?: number;

  constructor(
    category: ToolErrorCategory,
    message: string,
    options?: { retryable?: boolean; statusCode?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ToolProviderError';
    this.category = category;
    this.retryable = options?.retryable ?? false;
    this.statusCode = options?.statusCode;
  }
}

export interface ToolExecutionContext {
  executionId: string;
  userId: string;
  userRole: UserRole;
  channel: AiChannel;
  conversationId?: string;
  sessionId?: string;
  signal: AbortSignal;
  timeoutMs: number;
}

export interface ToolProviderOutput<T = unknown> {
  data: T;
  voiceSummary?: string;
  sources: ToolSourceAttribution[];
  retrievedAt?: string;
  /** Optional override for cache TTL based on request parameters (e.g., forecast vs current weather) */
  cacheTtlSecondsOverride?: number;
  /** Safe minimal summary saved in tool_execution_logs (avoids storing raw/large payloads) */
  auditSummary?: Record<string, unknown>;
}

export interface RegisteredTool<TInput = unknown, TOutput = unknown> {
  toolId: string;
  name: string;
  description: string;
  provider: string;
  inputSchema: z.ZodType<TInput>;
  /** JSON Schema passed to @google/genai FunctionDeclaration.parametersJsonSchema */
  parametersJsonSchema: Record<string, unknown>;
  permissionLevel: ToolPermissionLevel;
  riskLevel: ToolRiskLevel;
  idempotent: boolean;
  timeoutMs: number;
  maxRetries?: number;
  cachePolicy: ToolCachePolicy;
  rateLimit: ToolRateLimitPolicy;
  confirmationPrompt?: (args: TInput) => string;
  execute: (args: TInput, ctx: ToolExecutionContext) => Promise<ToolProviderOutput<TOutput>>;
}

export interface IToolCache {
  get<T>(cacheKey: string): Promise<ToolProviderOutput<T> | null>;
  set<T>(cacheKey: string, value: ToolProviderOutput<T>, ttlSeconds: number): Promise<void>;
}

export interface IToolRateLimiter {
  consume(
    key: string,
    maxRequests: number,
    windowSeconds: number,
  ): Promise<{ allowed: boolean; remaining: number }>;
}

export interface IToolAuditStore {
  record(entry: ToolExecutionAuditRecord): Promise<void>;
  getById(executionId: string): Promise<ToolExecutionAuditRecord | null>;
  listByUser(params: {
    userId: string;
    toolId?: string;
    page: number;
    limit: number;
  }): Promise<{ items: ToolExecutionAuditRecord[]; total: number }>;
}

export interface IToolConfirmationStore {
  create(confirmation: PendingToolConfirmation): Promise<PendingToolConfirmation>;
  getById(confirmationId: string): Promise<PendingToolConfirmation | null>;
  updateStatus(
    confirmationId: string,
    userId: string,
    status: 'confirmed' | 'rejected' | 'expired',
  ): Promise<PendingToolConfirmation | null>;
}

export interface ExecuteToolParams {
  toolIdOrName: string;
  rawArguments: Record<string, unknown>;
  userId: string;
  userRole: UserRole;
  channel: AiChannel;
  conversationId?: string;
  sessionId?: string;
  confirmationId?: string;
  deadlineRemainingMs?: number;
  signal?: AbortSignal;
}

export type ToolExecutionOutcome<T = unknown> = NormalizedToolResult<T>;
