import crypto from 'node:crypto';
import type {
  ConversationMessage,
  MemoryJobRecord,
  MemoryJobStatus,
  MemoryJobType,
} from '@aies/shared-types';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { aiGenerateRequestSchema, type AiService } from '../ai/index.js';
import type { IConversationStore } from '../conversation/types.js';
import type { EpisodicMemoryManager } from './episodicMemoryManager.js';
import type { IMemoryJobStore } from './types.js';

const JOB_DEDUPE_PREFIX = 'aies:queue:memory:dedupe:';

interface JobRow {
  id: string;
  dedupe_key: string;
  job_type: MemoryJobType;
  user_id: string;
  conversation_id: string | null;
  status: MemoryJobStatus;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

function mapJobRow(row: JobRow): MemoryJobRecord {
  return {
    id: row.id,
    dedupeKey: row.dedupe_key,
    jobType: row.job_type,
    userId: row.user_id,
    conversationId: row.conversation_id,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    lastError: row.last_error,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
  };
}

export class PostgresMemoryJobStore implements IMemoryJobStore {
  constructor(
    private readonly pool: Pool,
    private readonly logger: Logger,
  ) {}

  public async enqueue(params: {
    id: string;
    dedupeKey: string;
    jobType: MemoryJobType;
    userId: string;
    conversationId?: string | null;
    maxAttempts: number;
  }): Promise<{ record: MemoryJobRecord; deduplicated: boolean }> {
    const existing = await this.pool.query<JobRow>(
      'SELECT * FROM memory_background_jobs WHERE dedupe_key = $1',
      [params.dedupeKey],
    );
    if (existing.rows[0]) {
      return { record: mapJobRow(existing.rows[0]), deduplicated: true };
    }

    try {
      const res = await this.pool.query<JobRow>(
        `INSERT INTO memory_background_jobs (
          id, dedupe_key, job_type, user_id, conversation_id, status, attempts, max_attempts
        ) VALUES ($1,$2,$3,$4,$5,'queued',0,$6)
        ON CONFLICT (dedupe_key) DO NOTHING
        RETURNING *`,
        [
          params.id,
          params.dedupeKey,
          params.jobType,
          params.userId,
          params.conversationId ?? null,
          params.maxAttempts,
        ],
      );
      if (res.rows[0]) {
        return { record: mapJobRow(res.rows[0]), deduplicated: false };
      }
      const conflictRow = await this.pool.query<JobRow>(
        'SELECT * FROM memory_background_jobs WHERE dedupe_key = $1',
        [params.dedupeKey],
      );
      if (!conflictRow.rows[0]) throw new Error('Job enqueue conflict row missing');
      return { record: mapJobRow(conflictRow.rows[0]), deduplicated: true };
    } catch (err) {
      this.logger.warn({ err, dedupeKey: params.dedupeKey }, 'Failed to persist memory background job');
      throw err;
    }
  }

  public async updateStatus(
    jobId: string,
    patch: {
      status: MemoryJobStatus;
      attempts?: number;
      lastError?: string | null;
      completedAt?: Date | null;
    },
  ): Promise<MemoryJobRecord | null> {
    const res = await this.pool.query<JobRow>(
      `UPDATE memory_background_jobs
       SET status = $1,
           attempts = COALESCE($2, attempts),
           last_error = $3,
           completed_at = COALESCE($4, completed_at),
           updated_at = NOW()
       WHERE id = $5
       RETURNING *`,
      [patch.status, patch.attempts ?? null, patch.lastError ?? null, patch.completedAt ?? null, jobId],
    );
    return res.rows[0] ? mapJobRow(res.rows[0]) : null;
  }

  public async getById(jobId: string): Promise<MemoryJobRecord | null> {
    const res = await this.pool.query<JobRow>(
      'SELECT * FROM memory_background_jobs WHERE id = $1',
      [jobId],
    );
    return res.rows[0] ? mapJobRow(res.rows[0]) : null;
  }

  public async listByUser(userId: string, limit = 20): Promise<MemoryJobRecord[]> {
    const res = await this.pool.query<JobRow>(
      `SELECT * FROM memory_background_jobs
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [userId, limit],
    );
    return res.rows.map(mapJobRow);
  }
}

export class InMemoryMemoryJobStore implements IMemoryJobStore {
  private readonly jobs = new Map<string, MemoryJobRecord>();
  private readonly byDedupe = new Map<string, string>();

  public async enqueue(params: {
    id: string;
    dedupeKey: string;
    jobType: MemoryJobType;
    userId: string;
    conversationId?: string | null;
    maxAttempts: number;
  }): Promise<{ record: MemoryJobRecord; deduplicated: boolean }> {
    const existingId = this.byDedupe.get(params.dedupeKey);
    if (existingId) {
      const existing = this.jobs.get(existingId);
      if (existing) {
        return { record: { ...existing }, deduplicated: true };
      }
    }

    const nowIso = new Date().toISOString();
    const record: MemoryJobRecord = {
      id: params.id,
      dedupeKey: params.dedupeKey,
      jobType: params.jobType,
      userId: params.userId,
      conversationId: params.conversationId ?? null,
      status: 'queued',
      attempts: 0,
      maxAttempts: params.maxAttempts,
      lastError: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    };
    this.jobs.set(record.id, record);
    this.byDedupe.set(params.dedupeKey, record.id);
    return { record: { ...record }, deduplicated: false };
  }

  public async updateStatus(
    jobId: string,
    patch: {
      status: MemoryJobStatus;
      attempts?: number;
      lastError?: string | null;
      completedAt?: Date | null;
    },
  ): Promise<MemoryJobRecord | null> {
    const existing = this.jobs.get(jobId);
    if (!existing) return null;
    const updated: MemoryJobRecord = {
      ...existing,
      status: patch.status,
      attempts: patch.attempts ?? existing.attempts,
      lastError: patch.lastError !== undefined ? patch.lastError : existing.lastError,
      completedAt:
        patch.completedAt !== undefined
          ? patch.completedAt
            ? patch.completedAt.toISOString()
            : null
          : existing.completedAt,
      updatedAt: new Date().toISOString(),
    };
    this.jobs.set(jobId, updated);
    return { ...updated };
  }

  public async getById(jobId: string): Promise<MemoryJobRecord | null> {
    const found = this.jobs.get(jobId);
    return found ? { ...found } : null;
  }

  public async listByUser(userId: string, limit = 20): Promise<MemoryJobRecord[]> {
    return Array.from(this.jobs.values())
      .filter((j) => j.userId === userId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
      .map((j) => ({ ...j }));
  }
}

export interface AsyncSummarizationWorkerDeps {
  jobStore: IMemoryJobStore;
  conversationStore: IConversationStore;
  episodicManager: EpisodicMemoryManager;
  aiService?: AiService;
  redis?: Redis;
  logger: Logger;
  maxAttempts: number;
  baseBackoffMs?: number;
}

/**
 * Non-blocking asynchronous worker for semantic conversation summarization and
 * episodic memory generation. Deduplicates jobs, retries transient failures with
 * bounded exponential backoff, and never corrupts conversation records on error.
 */
export class AsyncSummarizationWorker {
  private readonly baseBackoffMs: number;
  private readonly inFlightPromises = new Set<Promise<void>>();

  constructor(private readonly deps: AsyncSummarizationWorkerDeps) {
    this.baseBackoffMs = deps.baseBackoffMs ?? 150;
  }

  public async scheduleSummarization(params: {
    userId: string;
    conversationId: string;
    turnCount: number;
    allowEpisodicSummaries: boolean;
    retentionDays: number;
  }): Promise<{ job: MemoryJobRecord; deduplicated: boolean }> {
    const dedupeKey = `summarize:${params.userId}:${params.conversationId}:turn-${params.turnCount}`;

    // Optional fast Redis dedupe guard
    if (this.deps.redis && this.deps.redis.status === 'ready') {
      try {
        const setOk = await this.deps.redis.set(
          `${JOB_DEDUPE_PREFIX}${dedupeKey}`,
          '1',
          'EX',
          300,
          'NX',
        );
        if (setOk !== 'OK') {
          const existing = await this.deps.jobStore.enqueue({
            id: crypto.randomUUID(),
            dedupeKey,
            jobType: 'summarize_conversation',
            userId: params.userId,
            conversationId: params.conversationId,
            maxAttempts: this.deps.maxAttempts,
          });
          return { job: existing.record, deduplicated: true };
        }
      } catch {
        // Fall back cleanly to durable jobStore dedupe
      }
    }

    const { record, deduplicated } = await this.deps.jobStore.enqueue({
      id: crypto.randomUUID(),
      dedupeKey,
      jobType: 'summarize_conversation',
      userId: params.userId,
      conversationId: params.conversationId,
      maxAttempts: this.deps.maxAttempts,
    });

    if (deduplicated) {
      return { job: record, deduplicated: true };
    }

    // Fire-and-forget asynchronously so Alexa / Chat responses are NEVER blocked
    const task = this.executeWithRetries(record.id, params).finally(() => {
      this.inFlightPromises.delete(task);
    });
    this.inFlightPromises.add(task);

    return { job: record, deduplicated: false };
  }

  /**
   * Awaits all currently running background jobs (useful for graceful shutdown & tests).
   */
  public async drain(): Promise<void> {
    await Promise.allSettled(Array.from(this.inFlightPromises));
  }

  public async getJob(jobId: string): Promise<MemoryJobRecord | null> {
    return this.deps.jobStore.getById(jobId);
  }

  private async executeWithRetries(
    jobId: string,
    params: {
      userId: string;
      conversationId: string;
      allowEpisodicSummaries: boolean;
      retentionDays: number;
    },
  ): Promise<void> {
    let attempt = 0;

    while (attempt < this.deps.maxAttempts) {
      attempt += 1;
      await this.deps.jobStore.updateStatus(jobId, {
        status: 'processing',
        attempts: attempt,
        lastError: null,
      });

      try {
        await this.runSummarization(params);
        await this.deps.jobStore.updateStatus(jobId, {
          status: 'completed',
          attempts: attempt,
          lastError: null,
          completedAt: new Date(),
        });
        return;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Summarization worker error';
        this.deps.logger.warn(
          { jobId, attempt, maxAttempts: this.deps.maxAttempts },
          'Background summarization attempt failed',
        );

        if (attempt >= this.deps.maxAttempts) {
          await this.deps.jobStore.updateStatus(jobId, {
            status: 'failed',
            attempts: attempt,
            lastError: errMsg.slice(0, 300),
          });
          return;
        }

        const backoffMs = Math.min(2000, this.baseBackoffMs * 2 ** (attempt - 1));
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }
  }

  private async runSummarization(params: {
    userId: string;
    conversationId: string;
    allowEpisodicSummaries: boolean;
    retentionDays: number;
  }): Promise<void> {
    const messages = await this.deps.conversationStore.getRecentMessages(params.conversationId, 16);
    if (messages.length < 2) return;

    const summary = await this.generateSummaryText(messages, params.userId, params.conversationId);
    if (!summary) return;

    // Update running summary safely without touching or deleting existing messages
    await this.deps.conversationStore.updateSession(params.conversationId, {
      runningSummary: summary,
    });

    if (params.allowEpisodicSummaries) {
      await this.deps.episodicManager.storeEpisode({
        userId: params.userId,
        conversationId: params.conversationId,
        summaryText: summary,
        category: 'PROJECT',
        retentionDays: params.retentionDays,
      });
    }
  }

  private async generateSummaryText(
    messages: ConversationMessage[],
    userId: string,
    conversationId: string,
  ): Promise<string> {
    const transcript = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.contentText.slice(0, 180)}`)
      .join('\n');

    if (this.deps.aiService) {
      const res = await this.deps.aiService.generate(
        aiGenerateRequestSchema.parse({
          prompt: `Summarize the key facts, decisions, and goals from this conversation in 2 concise sentences without including any secrets or sensitive personal identifiers:\n${transcript}`,
          channel: 'api',
          mode: 'quick',
          personality: 'concise_assistant',
          responseLength: 'short',
          userId,
          conversationId,
        }),
      );
      if (res.status === 'success' || res.status === 'fallback_success') {
        const cleaned = res.text.trim();
        if (cleaned.length >= 12) {
          return cleaned.slice(0, 500);
        }
      }
    }

    // Deterministic fallback summary if AiService is unavailable
    const keyLines = messages
      .filter((m) => m.role === 'user')
      .slice(-4)
      .map((m) => m.contentText.replace(/\s+/g, ' ').trim().slice(0, 100));
    return `Conversation summary: ${keyLines.join('; ')}`.slice(0, 500);
  }
}
