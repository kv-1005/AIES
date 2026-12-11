import type { IntentCategory, ResponseMode } from './ai.js';

export type ConversationChannel = 'alexa' | 'web' | 'api' | 'voice_lab';

export interface RetrievedMemoryTrace {
  id: string;
  memoryType: 'preference' | 'fact' | 'summary' | 'episode';
  content: string;
  similarityScore: number;
}

export interface ToolExecutionTrace {
  toolName: string;
  argumentsSanitized: Record<string, unknown>;
  status: 'success' | 'failed' | 'denied' | 'awaiting_confirmation' | 'timeout';
  durationMs: number;
  resultSummary?: unknown;
  errorMessage?: string;
}

export interface VoiceTestTrace {
  correlationId: string;
  timestamp: string;
  locale: string;
  alexaRequestRaw: Record<string, unknown>;
  resolvedIntent: string;
  slots: Record<string, string | undefined>;
  intentCategory: IntentCategory;
  responseMode: ResponseMode;
  memoriesRetrieved: RetrievedMemoryTrace[];
  toolExecutions: ToolExecutionTrace[];
  geminiModelUsed: string;
  fallbackTriggered: boolean;
  geminiResponseText: string;
  ssmlOutput: string;
  ssmlValid: boolean;
  hasMoreChunks: boolean;
  tokenUsage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
  timing: {
    totalMs: number;
    deadlineBudgetMs: number;
    withinAlexaDeadline: boolean;
    progressiveResponseSent: boolean;
  };
}

export interface OAuthAccountLinkStatus {
  linked: boolean;
  alexaUserId?: string;
  linkedAt?: string;
  scopes: string[];
}
