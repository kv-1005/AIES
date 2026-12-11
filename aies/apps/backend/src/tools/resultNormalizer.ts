import type {
  NormalizedToolResult,
  ToolCacheStatus,
  ToolErrorCategory,
  ToolSourceAttribution,
} from '@aies/shared-types';

/**
 * Guarantees a uniform NormalizedToolResult envelope across all external providers
 * so provider-specific payloads never leak into ConversationService or Alexa handlers.
 */
export class ResultNormalizer {
  public success<T>(params: {
    executionId: string;
    toolId: string;
    provider: string;
    data: T;
    voiceSummary?: string;
    sources: ToolSourceAttribution[];
    retrievedAt?: string;
    durationMs: number;
    cacheStatus: ToolCacheStatus;
  }): NormalizedToolResult<T> {
    return {
      executionId: params.executionId,
      toolId: params.toolId,
      provider: params.provider,
      success: true,
      data: params.data,
      ...(params.voiceSummary ? { voiceSummary: params.voiceSummary } : {}),
      sources: params.sources,
      retrievedAt: params.retrievedAt ?? new Date().toISOString(),
      durationMs: Math.max(0, Math.round(params.durationMs)),
      cacheStatus: params.cacheStatus,
    };
  }

  public failure<T = null>(params: {
    executionId: string;
    toolId: string;
    provider: string;
    category: ToolErrorCategory;
    message: string;
    retryable: boolean;
    durationMs: number;
    requiresConfirmation?: boolean;
    confirmationId?: string;
  }): NormalizedToolResult<T> {
    return {
      executionId: params.executionId,
      toolId: params.toolId,
      provider: params.provider,
      success: false,
      data: null,
      sources: [],
      retrievedAt: new Date().toISOString(),
      durationMs: Math.max(0, Math.round(params.durationMs)),
      cacheStatus: 'BYPASS',
      error: {
        category: params.category,
        message: params.message,
        retryable: params.retryable,
      },
      ...(params.requiresConfirmation ? { requiresConfirmation: true } : {}),
      ...(params.confirmationId ? { confirmationId: params.confirmationId } : {}),
    };
  }
}
