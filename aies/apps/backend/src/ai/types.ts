import type {
  AiChannel,
  AiErrorCategory,
  AiRequestStatus,
  ConversationTurnMessage,
  FallbackBehavior,
  ResponseLength,
  ResponseMode,
} from '@aies/shared-types';
import type { FunctionDeclaration } from '@google/genai';

export interface GeminiFunctionCall {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface GeminiFunctionTurn {
  calls: GeminiFunctionCall[];
  responses: Array<{
    id?: string;
    name: string;
    response: Record<string, unknown>;
  }>;
}

export interface GeminiGenerationParams {
  model: string;
  prompt: string;
  history?: ConversationTurnMessage[];
  systemInstruction: string;
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
  enableSearchGrounding?: boolean;
  functionDeclarations?: FunctionDeclaration[];
  toolTurns?: GeminiFunctionTurn[];
}

export interface GeminiRawUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  totalTokenCount?: number;
}

export interface GroundingSource {
  title?: string;
  uri: string;
}

export interface GeminiRawResult {
  text: string;
  model: string;
  finishReason?: string;
  usageMetadata?: GeminiRawUsage;
  sources?: GroundingSource[];
  functionCalls?: GeminiFunctionCall[];
  durationMs: number;
}

export interface IGeminiClient {
  isConfigured(): boolean;
  generateContent(params: GeminiGenerationParams): Promise<GeminiRawResult>;
}

export interface ICachedResponseProvider {
  get(cacheKey: string): Promise<string | null>;
  set?(cacheKey: string, value: string, ttlSeconds: number): Promise<void>;
}

export interface UsageLogEntry {
  userId?: string;
  conversationId?: string;
  provider: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  usageEstimated: boolean;
  durationMs: number;
  status: AiRequestStatus;
  fallbackUsed: boolean;
  errorCategory?: AiErrorCategory;
  createdAt: Date;
}

export interface UsageAggregate {
  dailyTokensUsed: number;
  monthlyCostUsd: number;
  totalRequests: number;
  failedRequests: number;
  fallbackRequests: number;
}

export interface IUsageStore {
  record(entry: UsageLogEntry): Promise<void>;
  getAggregate(userId?: string): Promise<UsageAggregate>;
}

export interface ModelRoutingDecision {
  primaryModel: string;
  fallbackModel: string | null;
  downgradedByUsageLimit: boolean;
  reason: string;
}

export interface PromptBuildResult {
  systemInstruction: string;
  userPrompt: string;
  temperature: number;
  maxOutputTokens: number;
  voiceWordBudget: number;
  channel: AiChannel;
  mode: ResponseMode;
  responseLength: ResponseLength;
}

export interface FallbackExecutionInput {
  channel: AiChannel;
  primaryModel: string;
  fallbackModel: string | null;
  fallbackBehavior: FallbackBehavior;
  promptBuild: PromptBuildResult;
  history?: ConversationTurnMessage[];
  enableSearchGrounding: boolean;
  deadlineMs: number;
  primaryTimeoutMs: number;
  fallbackTimeoutMs: number;
  cacheKey?: string;
  /**
   * When an upstream orchestrator (e.g. FunctionCallingOrchestrator) already attempted
   * primaryModel and failed, pass its failure here so FallbackManager does NOT waste
   * remaining Alexa deadline budget retrying the exact same primaryModel a second time.
   */
  priorPrimaryFailure?: {
    errorCategory: AiErrorCategory;
    durationMs: number;
  };
}

export interface FallbackExecutionResult {
  status: AiRequestStatus;
  text: string;
  modelId: string;
  primaryModelId: string;
  fallbackUsed: boolean;
  fallbackReason?: AiErrorCategory;
  usageMetadata?: GeminiRawUsage;
  sources?: GroundingSource[];
  durationMs: number;
  attempts: Array<{
    modelId: string;
    durationMs: number;
    success: boolean;
    errorCategory?: AiErrorCategory;
  }>;
}
