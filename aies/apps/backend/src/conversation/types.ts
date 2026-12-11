import type {
  AiChannel,
  ChatResponse,
  ConversationMessage,
  ConversationResponseMode,
  ConversationSession,
  ConversationSessionStatus,
  SupportedLanguage,
  VoiceContinuationState,
} from '@aies/shared-types';

export interface CachedSessionState {
  id: string;
  userId: string;
  channel: AiChannel;
  responseMode: ConversationResponseMode;
  language: SupportedLanguage;
  status: ConversationSessionStatus;
  runningSummary: string | null;
  turnCount: number;
  startedAt: string;
  lastActivityAt: string;
  expiresAt: string;
  endedAt: string | null;
}

export interface ISessionCache {
  get(sessionId: string): Promise<CachedSessionState | null>;
  set(session: CachedSessionState, ttlSeconds: number): Promise<void>;
  delete(sessionId: string): Promise<void>;
  acquireLock(sessionId: string, token: string, ttlMs: number): Promise<boolean>;
  releaseLock(sessionId: string, token: string): Promise<void>;
}

export interface CreateSessionInput {
  id: string;
  userId: string;
  channel: AiChannel;
  responseMode: ConversationResponseMode;
  language: SupportedLanguage;
  title?: string;
  expiresAt: Date;
}

export interface AppendMessageInput {
  id: string;
  conversationId: string;
  userId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  contentText: string;
  spokenSsml?: string | null;
  intentCategory?: string | null;
  languageDetected?: string | null;
  responseMode?: string | null;
  tokenInput?: number | null;
  tokenOutput?: number | null;
  estimatedTokens: number;
  latencyMs?: number | null;
  clientRequestId?: string | null;
  resolvedReference?: string | null;
  metadata?: Record<string, unknown>;
}

export interface UpdateSessionInput {
  responseMode?: ConversationResponseMode;
  language?: SupportedLanguage;
  runningSummary?: string | null;
  turnCountDelta?: number;
  primaryCategory?: string;
  title?: string;
  status?: ConversationSessionStatus;
  expiresAt?: Date;
  endedAt?: Date | null;
}

export interface IConversationStore {
  createSession(input: CreateSessionInput): Promise<ConversationSession>;
  getSessionById(sessionId: string): Promise<ConversationSession | null>;
  listSessionsByUser(
    userId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ConversationSession[]; total: number }>;
  updateSession(sessionId: string, patch: UpdateSessionInput): Promise<ConversationSession | null>;
  terminateSession(sessionId: string, userId: string): Promise<boolean>;
  appendMessage(input: AppendMessageInput): Promise<ConversationMessage>;
  getRecentMessages(conversationId: string, limit: number): Promise<ConversationMessage[]>;
  listMessagesPaginated(
    conversationId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ConversationMessage[]; total: number }>;
}

export interface IContinuationStore {
  get(sessionId: string): Promise<VoiceContinuationState | null>;
  set(state: VoiceContinuationState, ttlSeconds: number): Promise<void>;
  delete(sessionId: string): Promise<void>;
}

export interface IIdempotencyStore {
  get(key: string): Promise<ChatResponse | null>;
  set(key: string, response: ChatResponse, ttlSeconds: number): Promise<void>;
}

export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}
