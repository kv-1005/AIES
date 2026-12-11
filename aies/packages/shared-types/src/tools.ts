export type ToolPermissionLevel =
  | 'PUBLIC_READ'
  | 'AUTHENTICATED_READ'
  | 'USER_APPROVAL_REQUIRED'
  | 'ADMIN_ONLY';

export type ToolRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type ToolCacheScope = 'GLOBAL' | 'USER_SCOPED' | 'NONE';

export type ToolExecutionStatus =
  | 'success'
  | 'failed'
  | 'denied'
  | 'awaiting_confirmation'
  | 'timeout'
  | 'rate_limited';

export type ToolErrorCategory =
  | 'validation_error'
  | 'permission_denied'
  | 'approval_required'
  | 'timeout'
  | 'rate_limited'
  | 'provider_unavailable'
  | 'not_found'
  | 'cancelled'
  | 'unknown';

export type ToolCacheStatus = 'HIT' | 'MISS' | 'BYPASS';

export interface ToolCachePolicy {
  enabled: boolean;
  ttlSeconds: number;
  scope: ToolCacheScope;
}

export interface ToolRateLimitPolicy {
  maxRequests: number;
  windowSeconds: number;
}

export interface ToolSourceAttribution {
  provider: string;
  url?: string;
  title?: string;
  retrievedAt: string;
  note?: string;
}

export interface NormalizedToolError {
  category: ToolErrorCategory;
  message: string;
  retryable: boolean;
}

export interface NormalizedToolResult<T = unknown> {
  executionId: string;
  toolId: string;
  provider: string;
  success: boolean;
  data: T | null;
  voiceSummary?: string;
  sources: ToolSourceAttribution[];
  retrievedAt: string;
  durationMs: number;
  cacheStatus: ToolCacheStatus;
  error?: NormalizedToolError;
  requiresConfirmation?: boolean;
  confirmationId?: string;
}

export interface ToolMetadataPublic {
  toolId: string;
  name: string;
  description: string;
  provider: string;
  permissionLevel: ToolPermissionLevel;
  riskLevel: ToolRiskLevel;
  idempotent: boolean;
  timeoutMs: number;
  cachePolicy: ToolCachePolicy;
  rateLimit: ToolRateLimitPolicy;
  parametersSchema: Record<string, unknown>;
}

export interface ToolExecutionAuditRecord {
  executionId: string;
  userId: string;
  conversationId: string | null;
  sessionId: string | null;
  toolId: string;
  toolName: string;
  provider: string;
  riskLevel: ToolRiskLevel;
  argumentsSanitized: Record<string, unknown>;
  status: ToolExecutionStatus;
  requiresConfirmation: boolean;
  confirmedByUser: boolean | null;
  cacheHit: boolean;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  errorCategory: ToolErrorCategory | null;
  errorMessage: string | null;
  resultSummary: Record<string, unknown> | null;
}

export interface PendingToolConfirmation {
  id: string;
  userId: string;
  conversationId: string | null;
  toolId: string;
  toolName: string;
  argsHash: string;
  argumentsSanitized: Record<string, unknown>;
  promptText: string;
  status: 'pending' | 'confirmed' | 'rejected' | 'expired';
  expiresAt: string;
  createdAt: string;
}
