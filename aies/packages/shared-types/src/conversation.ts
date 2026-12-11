import type { AiChannel, AiErrorCategory, AiRequestStatus, AiUsageMetrics } from './ai.js';

export type ConversationIntent =
  | 'GENERAL_QUESTION'
  | 'FOLLOW_UP'
  | 'GREETING'
  | 'FAREWELL'
  | 'KNOWLEDGE_QUERY'
  | 'CODING_HELP'
  | 'EXPLANATION'
  | 'TASK_REQUEST'
  | 'CLARIFICATION'
  | 'UNKNOWN';

export type ConversationResponseMode =
  | 'NORMAL'
  | 'CONCISE'
  | 'DETAILED'
  | 'TECHNICAL'
  | 'VOICE_FRIENDLY';

export type SupportedLanguage = 'en' | 'hi' | 'ta' | 'tanglish';

export type ConversationSessionStatus = 'active' | 'archived' | 'ended' | 'expired';

export interface ConversationTurnMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ConversationSession {
  id: string;
  userId: string;
  channel: AiChannel;
  alexaSessionId?: string | null;
  title?: string | null;
  primaryCategory: string;
  responseMode: ConversationResponseMode;
  language: SupportedLanguage;
  runningSummary?: string | null;
  turnCount: number;
  status: ConversationSessionStatus;
  startedAt: string;
  lastActivityAt: string;
  expiresAt: string;
  endedAt?: string | null;
}

export interface ConversationMessage {
  id: string;
  conversationId: string;
  userId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  contentText: string;
  spokenSsml?: string | null;
  intentCategory?: ConversationIntent | string | null;
  languageDetected?: SupportedLanguage | string | null;
  responseMode?: ConversationResponseMode | string | null;
  tokenInput?: number | null;
  tokenOutput?: number | null;
  estimatedTokens?: number | null;
  latencyMs?: number | null;
  clientRequestId?: string | null;
  resolvedReference?: string | null;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface VoiceContinuationState {
  sessionId: string;
  userId: string;
  messageId: string;
  chunks: string[];
  currentIndex: number;
  totalChunks: number;
  createdAt: string;
  expiresAt: string;
}

export interface LanguageCompatibilityInfo {
  language: SupportedLanguage;
  bcp47Hint: string;
  alexaNativeTtsSupported: boolean;
  note?: string;
}

export interface ChatRequest {
  sessionId?: string;
  message: string;
  channel?: AiChannel;
  responseMode?: ConversationResponseMode;
  language?: SupportedLanguage;
  includeSsml?: boolean;
  requestId?: string;
}

export interface ChatResponse {
  sessionId: string;
  messageId: string;
  reply: string;
  spokenText?: string;
  ssml?: string;
  ssmlValid?: boolean;
  intent: ConversationIntent;
  responseMode: ConversationResponseMode;
  language: SupportedLanguage;
  languageCompatibility: LanguageCompatibilityInfo;
  referenceResolved?: string;
  modelId: string;
  status: AiRequestStatus;
  fallbackUsed: boolean;
  fallbackReason?: AiErrorCategory;
  isContinuation: boolean;
  hasMoreChunks: boolean;
  remainingChunks: number;
  idempotentReplay: boolean;
  turnCount: number;
  durationMs: number;
  usage: AiUsageMetrics;
}
