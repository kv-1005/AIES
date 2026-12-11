export type ResponseMode =
  | 'normal'
  | 'detailed'
  | 'learning'
  | 'professional'
  | 'quick'
  | 'conversational';

export type ResponseLength = 'short' | 'medium' | 'detailed';

export type PersonalityPreset =
  | 'professional_assistant'
  | 'friendly_companion'
  | 'technical_expert'
  | 'learning_assistant'
  | 'concise_assistant';

export type IntentCategory =
  | 'general_question'
  | 'technical_question'
  | 'real_time_info'
  | 'personal_task'
  | 'reminder'
  | 'smart_home'
  | 'entertainment'
  | 'search_request'
  | 'follow_up'
  | 'unknown';

export type FallbackBehavior =
  | 'fallback_model'
  | 'cached_response'
  | 'graceful_message';

export type UsageLimitAction = 'warn' | 'downgrade_model' | 'block';

export type CircuitBreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export type AiChannel = 'alexa' | 'web' | 'api' | 'voice_lab';

export type AiErrorCategory =
  | 'rate_limit'
  | 'timeout'
  | 'invalid_api_key'
  | 'model_unavailable'
  | 'network_error'
  | 'safety_blocked'
  | 'circuit_open'
  | 'usage_limit_exceeded'
  | 'unknown';

export type AiRequestStatus = 'success' | 'fallback_success' | 'degraded_fallback' | 'failed';

export interface GeminiModelConfig {
  defaultModel: string;
  reasoningModel: string;
  fastModel: string;
  fallbackModel: string;
  embeddingModel: string;
  embeddingDimensions: number;
  allowedModels: string[];
  searchGroundingEnabled: boolean;
}

export interface UsageLimitConfig {
  dailyTokenLimit: number;
  monthlyCostLimitUsd: number;
  softWarningPercent: number;
  action: UsageLimitAction;
}

export interface AiUsageMetrics {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  usageEstimated: boolean;
}

export interface AiGenerateRequest {
  prompt: string;
  channel?: AiChannel;
  mode?: ResponseMode;
  personality?: PersonalityPreset;
  responseLength?: ResponseLength;
  language?: string;
  modelOverride?: string;
  temperature?: number;
  maxOutputTokens?: number;
  customSystemInstruction?: string;
  enableSearchGrounding?: boolean;
  includeSsml?: boolean;
  userId?: string;
  conversationId?: string;
}

export interface AiGenerateResponse {
  text: string;
  spokenText?: string;
  ssml?: string;
  ssmlValid?: boolean;
  chunks?: string[];
  hasMoreChunks: boolean;
  modelId: string;
  primaryModelId: string;
  status: AiRequestStatus;
  fallbackUsed: boolean;
  fallbackReason?: AiErrorCategory;
  durationMs: number;
  usage: AiUsageMetrics;
  sources?: Array<{ title?: string; uri: string }>;
  usageLimitWarning?: string;
}

export interface CircuitBreakerSnapshot {
  key: string;
  state: CircuitBreakerState;
  consecutiveFailures: number;
  openedAt: string | null;
  nextAttemptAt: string | null;
}

export interface AiUsageSummary {
  dailyTokensUsed: number;
  dailyTokenLimit: number;
  dailyTokenPercent: number;
  monthlyCostUsd: number;
  monthlyCostLimitUsd: number;
  monthlyCostPercent: number;
  totalRequests: number;
  failedRequests: number;
  fallbackRequests: number;
  softWarningActive: boolean;
  limitExceeded: boolean;
  enforcementAction: UsageLimitAction;
}
