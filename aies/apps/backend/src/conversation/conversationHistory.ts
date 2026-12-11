import type {
  AiChannel,
  ConversationMessage,
  ConversationResponseMode,
  ConversationSession,
  ConversationSessionStatus,
  SupportedLanguage,
} from '@aies/shared-types';
import type { Pool } from 'pg';
import { AppError } from '../middleware/errorHandler.js';
import {
  estimateTokenCount,
  type AppendMessageInput,
  type CreateSessionInput,
  type IConversationStore,
  type UpdateSessionInput,
} from './types.js';

interface ConversationRow {
  id: string;
  user_id: string;
  channel: AiChannel;
  alexa_session_id: string | null;
  title: string | null;
  primary_category: string;
  response_mode: ConversationResponseMode;
  language: SupportedLanguage;
  running_summary: string | null;
  turn_count: number;
  status: ConversationSessionStatus;
  started_at: Date;
  last_activity_at: Date;
  expires_at: Date | null;
  ended_at: Date | null;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  user_id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content_text: string;
  spoken_ssml: string | null;
  intent_category: string | null;
  language_detected: string | null;
  response_mode: string | null;
  token_input: number | null;
  token_output: number | null;
  estimated_tokens: number | null;
  latency_ms: number | null;
  client_request_id: string | null;
  resolved_reference: string | null;
  metadata: Record<string, unknown> | null;
  created_at: Date;
}

function mapSessionRow(row: ConversationRow): ConversationSession {
  const defaultExpiry = new Date(row.last_activity_at.getTime() + 1800 * 1000);
  return {
    id: row.id,
    userId: row.user_id,
    channel: row.channel,
    alexaSessionId: row.alexa_session_id,
    title: row.title,
    primaryCategory: row.primary_category,
    responseMode: row.response_mode ?? 'NORMAL',
    language: row.language ?? 'en',
    runningSummary: row.running_summary,
    turnCount: row.turn_count,
    status: row.status,
    startedAt: row.started_at.toISOString(),
    lastActivityAt: row.last_activity_at.toISOString(),
    expiresAt: (row.expires_at ?? defaultExpiry).toISOString(),
    endedAt: row.ended_at ? row.ended_at.toISOString() : null,
  };
}

function mapMessageRow(row: MessageRow): ConversationMessage {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    userId: row.user_id,
    role: row.role,
    contentText: row.content_text,
    spokenSsml: row.spoken_ssml,
    intentCategory: row.intent_category,
    languageDetected: row.language_detected,
    responseMode: row.response_mode,
    tokenInput: row.token_input,
    tokenOutput: row.token_output,
    estimatedTokens: row.estimated_tokens,
    latencyMs: row.latency_ms,
    clientRequestId: row.client_request_id,
    resolvedReference: row.resolved_reference,
    metadata: row.metadata ?? {},
    createdAt: row.created_at.toISOString(),
  };
}

export class PostgresConversationStore implements IConversationStore {
  constructor(private readonly pool: Pool) {}

  public async createSession(input: CreateSessionInput): Promise<ConversationSession> {
    try {
      const res = await this.pool.query<ConversationRow>(
        `INSERT INTO conversations (
          id, user_id, channel, title, response_mode, language, status, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)
        RETURNING *`,
        [
          input.id,
          input.userId,
          input.channel,
          input.title ?? null,
          input.responseMode,
          input.language,
          input.expiresAt,
        ],
      );
      const row = res.rows[0];
      if (!row) {
        throw new Error('Insert conversation returned no rows');
      }
      return mapSessionRow(row);
    } catch (err) {
      throw new AppError(
        503,
        'DATABASE_UNAVAILABLE',
        'Unable to create conversation session right now',
        { cause: err instanceof Error ? err.name : 'db_error' },
      );
    }
  }

  public async getSessionById(sessionId: string): Promise<ConversationSession | null> {
    try {
      const res = await this.pool.query<ConversationRow>(
        'SELECT * FROM conversations WHERE id = $1',
        [sessionId],
      );
      return res.rows[0] ? mapSessionRow(res.rows[0]) : null;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to retrieve conversation session');
    }
  }

  public async listSessionsByUser(
    userId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ConversationSession[]; total: number }> {
    try {
      const offset = (page - 1) * limit;
      const [itemsRes, countRes] = await Promise.all([
        this.pool.query<ConversationRow>(
          `SELECT * FROM conversations
           WHERE user_id = $1
           ORDER BY last_activity_at DESC
           LIMIT $2 OFFSET $3`,
          [userId, limit, offset],
        ),
        this.pool.query<{ total: string }>(
          'SELECT COUNT(*)::text AS total FROM conversations WHERE user_id = $1',
          [userId],
        ),
      ]);

      return {
        items: itemsRes.rows.map(mapSessionRow),
        total: Number(countRes.rows[0]?.total ?? 0),
      };
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to list conversation sessions');
    }
  }

  public async updateSession(
    sessionId: string,
    patch: UpdateSessionInput,
  ): Promise<ConversationSession | null> {
    try {
      const sets: string[] = ['last_activity_at = NOW()'];
      const values: unknown[] = [];
      let idx = 1;

      if (patch.responseMode !== undefined) {
        sets.push(`response_mode = $${idx++}`);
        values.push(patch.responseMode);
      }
      if (patch.language !== undefined) {
        sets.push(`language = $${idx++}`);
        values.push(patch.language);
      }
      if (patch.runningSummary !== undefined) {
        sets.push(`running_summary = $${idx++}`);
        values.push(patch.runningSummary);
      }
      if (patch.turnCountDelta !== undefined) {
        sets.push(`turn_count = turn_count + $${idx++}`);
        values.push(patch.turnCountDelta);
      }
      if (patch.primaryCategory !== undefined) {
        sets.push(`primary_category = $${idx++}`);
        values.push(patch.primaryCategory);
      }
      if (patch.title !== undefined) {
        sets.push(`title = COALESCE(title, $${idx++})`);
        values.push(patch.title);
      }
      if (patch.status !== undefined) {
        sets.push(`status = $${idx++}`);
        values.push(patch.status);
      }
      if (patch.expiresAt !== undefined) {
        sets.push(`expires_at = $${idx++}`);
        values.push(patch.expiresAt);
      }
      if (patch.endedAt !== undefined) {
        sets.push(`ended_at = $${idx++}`);
        values.push(patch.endedAt);
      }

      values.push(sessionId);
      const res = await this.pool.query<ConversationRow>(
        `UPDATE conversations SET ${sets.join(', ')} WHERE id = $${idx} RETURNING *`,
        values,
      );
      return res.rows[0] ? mapSessionRow(res.rows[0]) : null;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to update conversation session');
    }
  }

  public async terminateSession(sessionId: string, userId: string): Promise<boolean> {
    try {
      const res = await this.pool.query(
        `UPDATE conversations
         SET status = 'ended', ended_at = NOW(), last_activity_at = NOW()
         WHERE id = $1 AND user_id = $2`,
        [sessionId, userId],
      );
      return (res.rowCount ?? 0) > 0;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to terminate conversation session');
    }
  }

  public async appendMessage(input: AppendMessageInput): Promise<ConversationMessage> {
    try {
      const res = await this.pool.query<MessageRow>(
        `INSERT INTO messages (
          id, conversation_id, user_id, role, content_text, spoken_ssml,
          intent_category, language_detected, response_mode,
          token_input, token_output, estimated_tokens, latency_ms,
          client_request_id, resolved_reference, metadata
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        RETURNING *`,
        [
          input.id,
          input.conversationId,
          input.userId,
          input.role,
          input.contentText,
          input.spokenSsml ?? null,
          input.intentCategory ?? null,
          input.languageDetected ?? null,
          input.responseMode ?? null,
          input.tokenInput ?? null,
          input.tokenOutput ?? null,
          input.estimatedTokens,
          input.latencyMs ?? null,
          input.clientRequestId ?? null,
          input.resolvedReference ?? null,
          JSON.stringify(input.metadata ?? {}),
        ],
      );
      const row = res.rows[0];
      if (!row) {
        throw new Error('Insert message returned no rows');
      }
      return mapMessageRow(row);
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to persist conversation message');
    }
  }

  public async getRecentMessages(
    conversationId: string,
    limit: number,
  ): Promise<ConversationMessage[]> {
    try {
      const res = await this.pool.query<MessageRow>(
        `SELECT * FROM (
           SELECT * FROM messages
           WHERE conversation_id = $1
           ORDER BY created_at DESC
           LIMIT $2
         ) recent
         ORDER BY created_at ASC`,
        [conversationId, limit],
      );
      return res.rows.map(mapMessageRow);
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to retrieve conversation history');
    }
  }

  public async listMessagesPaginated(
    conversationId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ConversationMessage[]; total: number }> {
    try {
      const offset = (page - 1) * limit;
      const [itemsRes, countRes] = await Promise.all([
        this.pool.query<MessageRow>(
          `SELECT * FROM messages
           WHERE conversation_id = $1
           ORDER BY created_at ASC
           LIMIT $2 OFFSET $3`,
          [conversationId, limit, offset],
        ),
        this.pool.query<{ total: string }>(
          'SELECT COUNT(*)::text AS total FROM messages WHERE conversation_id = $1',
          [conversationId],
        ),
      ]);

      return {
        items: itemsRes.rows.map(mapMessageRow),
        total: Number(countRes.rows[0]?.total ?? 0),
      };
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to list conversation messages');
    }
  }
}

/**
 * In-memory conversation store for deterministic unit & integration testing.
 */
export class InMemoryConversationStore implements IConversationStore {
  private readonly sessions = new Map<string, ConversationSession>();
  private readonly messages = new Map<string, ConversationMessage[]>();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  public async createSession(input: CreateSessionInput): Promise<ConversationSession> {
    const nowIso = new Date(this.now()).toISOString();
    const session: ConversationSession = {
      id: input.id,
      userId: input.userId,
      channel: input.channel,
      alexaSessionId: null,
      title: input.title ?? null,
      primaryCategory: 'GENERAL_QUESTION',
      responseMode: input.responseMode,
      language: input.language,
      runningSummary: null,
      turnCount: 0,
      status: 'active',
      startedAt: nowIso,
      lastActivityAt: nowIso,
      expiresAt: input.expiresAt.toISOString(),
      endedAt: null,
    };
    this.sessions.set(session.id, session);
    this.messages.set(session.id, []);
    return { ...session };
  }

  public async getSessionById(sessionId: string): Promise<ConversationSession | null> {
    const found = this.sessions.get(sessionId);
    return found ? { ...found } : null;
  }

  public async listSessionsByUser(
    userId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ConversationSession[]; total: number }> {
    const owned = Array.from(this.sessions.values())
      .filter((s) => s.userId === userId)
      .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));
    const offset = (page - 1) * limit;
    return {
      items: owned.slice(offset, offset + limit).map((s) => ({ ...s })),
      total: owned.length,
    };
  }

  public async updateSession(
    sessionId: string,
    patch: UpdateSessionInput,
  ): Promise<ConversationSession | null> {
    const existing = this.sessions.get(sessionId);
    if (!existing) return null;

    const updated: ConversationSession = {
      ...existing,
      responseMode: patch.responseMode ?? existing.responseMode,
      language: patch.language ?? existing.language,
      runningSummary:
        patch.runningSummary !== undefined ? patch.runningSummary : existing.runningSummary,
      turnCount: existing.turnCount + (patch.turnCountDelta ?? 0),
      primaryCategory: patch.primaryCategory ?? existing.primaryCategory,
      title: existing.title ?? patch.title ?? null,
      status: patch.status ?? existing.status,
      expiresAt: patch.expiresAt ? patch.expiresAt.toISOString() : existing.expiresAt,
      endedAt:
        patch.endedAt !== undefined
          ? patch.endedAt
            ? patch.endedAt.toISOString()
            : null
          : existing.endedAt,
      lastActivityAt: new Date(this.now()).toISOString(),
    };
    this.sessions.set(sessionId, updated);
    return { ...updated };
  }

  public async terminateSession(sessionId: string, userId: string): Promise<boolean> {
    const existing = this.sessions.get(sessionId);
    if (!existing || existing.userId !== userId) return false;
    const nowIso = new Date(this.now()).toISOString();
    this.sessions.set(sessionId, {
      ...existing,
      status: 'ended',
      endedAt: nowIso,
      lastActivityAt: nowIso,
    });
    return true;
  }

  public async appendMessage(input: AppendMessageInput): Promise<ConversationMessage> {
    const msg: ConversationMessage = {
      id: input.id,
      conversationId: input.conversationId,
      userId: input.userId,
      role: input.role,
      contentText: input.contentText,
      spokenSsml: input.spokenSsml ?? null,
      intentCategory: input.intentCategory ?? null,
      languageDetected: input.languageDetected ?? null,
      responseMode: input.responseMode ?? null,
      tokenInput: input.tokenInput ?? null,
      tokenOutput: input.tokenOutput ?? null,
      estimatedTokens: input.estimatedTokens,
      latencyMs: input.latencyMs ?? null,
      clientRequestId: input.clientRequestId ?? null,
      resolvedReference: input.resolvedReference ?? null,
      metadata: input.metadata ?? {},
      createdAt: new Date(this.now()).toISOString(),
    };
    const list = this.messages.get(input.conversationId) ?? [];
    list.push(msg);
    this.messages.set(input.conversationId, list);
    return { ...msg };
  }

  public async getRecentMessages(
    conversationId: string,
    limit: number,
  ): Promise<ConversationMessage[]> {
    const list = this.messages.get(conversationId) ?? [];
    return list.slice(-limit).map((m) => ({ ...m }));
  }

  public async listMessagesPaginated(
    conversationId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ConversationMessage[]; total: number }> {
    const list = this.messages.get(conversationId) ?? [];
    const offset = (page - 1) * limit;
    return {
      items: list.slice(offset, offset + limit).map((m) => ({ ...m })),
      total: list.length,
    };
  }
}

/**
 * High-level repository providing token-budget-aware history retrieval over IConversationStore.
 */
export class ConversationHistoryRepository {
  constructor(
    private readonly store: IConversationStore,
    private readonly maxHistoryMessages: number,
  ) {}

  public async appendMessage(
    input: Omit<AppendMessageInput, 'estimatedTokens'> & { estimatedTokens?: number },
  ): Promise<ConversationMessage> {
    return this.store.appendMessage({
      ...input,
      estimatedTokens: input.estimatedTokens ?? estimateTokenCount(input.contentText),
    });
  }

  public async getRecentMessages(
    conversationId: string,
    limit = this.maxHistoryMessages,
  ): Promise<ConversationMessage[]> {
    const bounded = Math.min(Math.max(1, limit), this.maxHistoryMessages);
    return this.store.getRecentMessages(conversationId, bounded);
  }

  public async listMessagesPaginated(
    conversationId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ConversationMessage[]; total: number }> {
    return this.store.listMessagesPaginated(conversationId, page, limit);
  }

  /**
   * Selects the most recent user/assistant messages that fit within maxTokenBudget
   * while preserving chronological order.
   */
  public selectWithinTokenBudget(
    messages: ConversationMessage[],
    maxTokenBudget: number,
  ): {
    selected: ConversationMessage[];
    omitted: ConversationMessage[];
    tokensUsed: number;
  } {
    const chatMessages = messages.filter(
      (m): m is ConversationMessage & { role: 'user' | 'assistant' } =>
        m.role === 'user' || m.role === 'assistant',
    );

    const selectedReversed: ConversationMessage[] = [];
    let tokensUsed = 0;
    let cutoffIndex = chatMessages.length;

    for (let i = chatMessages.length - 1; i >= 0; i--) {
      const msg = chatMessages[i];
      if (!msg) continue;
      const msgTokens = msg.estimatedTokens ?? estimateTokenCount(msg.contentText);

      if (tokensUsed + msgTokens > maxTokenBudget && selectedReversed.length > 0) {
        break;
      }

      if (msgTokens > maxTokenBudget && selectedReversed.length === 0) {
        // Always include at least a truncated slice of the single latest turn if oversized
        selectedReversed.push(msg);
        tokensUsed += maxTokenBudget;
        cutoffIndex = i;
        break;
      }

      selectedReversed.push(msg);
      tokensUsed += msgTokens;
      cutoffIndex = i;
    }

    const selected = selectedReversed.reverse();
    const omitted = chatMessages.slice(0, cutoffIndex);

    return { selected, omitted, tokensUsed };
  }
}
