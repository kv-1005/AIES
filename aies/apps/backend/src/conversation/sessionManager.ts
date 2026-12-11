import crypto from 'node:crypto';
import type {
  AiChannel,
  ConversationResponseMode,
  ConversationSession,
  SupportedLanguage,
} from '@aies/shared-types';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { AppError } from '../middleware/errorHandler.js';
import type {
  CachedSessionState,
  IConversationStore,
  ISessionCache,
  UpdateSessionInput,
} from './types.js';

const SESSION_KEY_PREFIX = 'aies:session:';

export class InMemorySessionCache implements ISessionCache {
  private readonly store = new Map<string, { data: CachedSessionState; expiresAtMs: number }>();
  private readonly locks = new Map<string, { token: string; expiresAtMs: number }>();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  public async get(sessionId: string): Promise<CachedSessionState | null> {
    const entry = this.store.get(sessionId);
    if (!entry) return null;
    if (this.now() >= entry.expiresAtMs) {
      this.store.delete(sessionId);
      return null;
    }
    return { ...entry.data };
  }

  public async set(session: CachedSessionState, ttlSeconds: number): Promise<void> {
    this.store.set(session.id, {
      data: { ...session },
      expiresAtMs: this.now() + ttlSeconds * 1000,
    });
  }

  public async delete(sessionId: string): Promise<void> {
    this.store.delete(sessionId);
  }

  public async acquireLock(sessionId: string, token: string, ttlMs: number): Promise<boolean> {
    const existing = this.locks.get(sessionId);
    if (existing && this.now() < existing.expiresAtMs) {
      return false;
    }
    this.locks.set(sessionId, { token, expiresAtMs: this.now() + ttlMs });
    return true;
  }

  public async releaseLock(sessionId: string, token: string): Promise<void> {
    const existing = this.locks.get(sessionId);
    if (existing && existing.token === token) {
      this.locks.delete(sessionId);
    }
  }
}

export class RedisSessionCache implements ISessionCache {
  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  private key(sessionId: string): string {
    return `${SESSION_KEY_PREFIX}${sessionId}`;
  }

  private lockKey(sessionId: string): string {
    return `${SESSION_KEY_PREFIX}${sessionId}:lock`;
  }

  public async get(sessionId: string): Promise<CachedSessionState | null> {
    try {
      if (this.redis.status !== 'ready') return null;
      const raw = await this.redis.get(this.key(sessionId));
      if (!raw) return null;
      return JSON.parse(raw) as CachedSessionState;
    } catch (err) {
      this.logger.warn({ err, sessionId }, 'Redis session get failed; falling back to PostgreSQL');
      return null;
    }
  }

  public async set(session: CachedSessionState, ttlSeconds: number): Promise<void> {
    try {
      if (this.redis.status !== 'ready') return;
      await this.redis.set(this.key(session.id), JSON.stringify(session), 'EX', ttlSeconds);
    } catch (err) {
      this.logger.warn({ err, sessionId: session.id }, 'Redis session set failed; continuing with DB state');
    }
  }

  public async delete(sessionId: string): Promise<void> {
    try {
      if (this.redis.status !== 'ready') return;
      await this.redis.del(this.key(sessionId));
    } catch (err) {
      this.logger.warn({ err, sessionId }, 'Redis session delete failed');
    }
  }

  public async acquireLock(sessionId: string, token: string, ttlMs: number): Promise<boolean> {
    try {
      if (this.redis.status !== 'ready') return true;
      const res = await this.redis.set(this.lockKey(sessionId), token, 'PX', ttlMs, 'NX');
      return res === 'OK';
    } catch (err) {
      this.logger.warn({ err, sessionId }, 'Redis session lock acquire failed; falling back to local queue');
      return true;
    }
  }

  public async releaseLock(sessionId: string, token: string): Promise<void> {
    try {
      if (this.redis.status !== 'ready') return;
      // Atomic compare-and-delete Lua script so we never release another worker's lock
      const script =
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
      await this.redis.eval(script, 1, this.lockKey(sessionId), token);
    } catch (err) {
      this.logger.warn({ err, sessionId }, 'Redis session lock release failed');
    }
  }
}

export interface SessionManagerOptions {
  sessionTtlSeconds: number;
  lockTtlMs: number;
  now?: () => number;
}

/**
 * Manages conversation session lifecycle, strict user ownership isolation,
 * Redis fast-path caching with TTL expiration, and per-session concurrency serialization.
 */
export class SessionManager {
  private readonly now: () => number;
  private readonly localQueues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: IConversationStore,
    private readonly cache: ISessionCache,
    private readonly logger: Logger,
    private readonly options: SessionManagerOptions,
  ) {
    this.now = options.now ?? (() => Date.now());
  }

  private toCachedState(session: ConversationSession): CachedSessionState {
    return {
      id: session.id,
      userId: session.userId,
      channel: session.channel,
      responseMode: session.responseMode,
      language: session.language,
      status: session.status,
      runningSummary: session.runningSummary ?? null,
      turnCount: session.turnCount,
      startedAt: session.startedAt,
      lastActivityAt: session.lastActivityAt,
      expiresAt: session.expiresAt,
      endedAt: session.endedAt ?? null,
    };
  }

  private isExpired(expiresAtIso: string): boolean {
    const expMs = Date.parse(expiresAtIso);
    if (Number.isNaN(expMs)) return false;
    return this.now() >= expMs;
  }

  public async createSession(params: {
    userId: string;
    channel: AiChannel;
    responseMode?: ConversationResponseMode;
    language?: SupportedLanguage;
    title?: string;
  }): Promise<ConversationSession> {
    const id = crypto.randomUUID();
    const expiresAt = new Date(this.now() + this.options.sessionTtlSeconds * 1000);

    const session = await this.store.createSession({
      id,
      userId: params.userId,
      channel: params.channel,
      responseMode: params.responseMode ?? (params.channel === 'alexa' ? 'VOICE_FRIENDLY' : 'NORMAL'),
      language: params.language ?? 'en',
      title: params.title,
      expiresAt,
    });

    await this.cache.set(this.toCachedState(session), this.options.sessionTtlSeconds);
    return session;
  }

  /**
   * Retrieves a session and strictly enforces ownership & active/non-expired state.
   */
  public async getOwnedSession(
    sessionId: string,
    userId: string,
    options?: { allowEndedOrExpired?: boolean },
  ): Promise<ConversationSession> {
    // Fast path: check Redis cache first
    let cached: CachedSessionState | null = null;
    try {
      cached = await this.cache.get(sessionId);
    } catch {
      cached = null;
    }

    if (cached) {
      if (cached.userId !== userId) {
        throw new AppError(403, 'FORBIDDEN_SESSION_ACCESS', 'You do not have access to this session');
      }

      if (cached.status === 'ended' && !options?.allowEndedOrExpired) {
        throw new AppError(410, 'SESSION_ENDED', 'Conversation session has been terminated');
      }

      if (this.isExpired(cached.expiresAt)) {
        await this.markExpired(sessionId);
        if (!options?.allowEndedOrExpired) {
          throw new AppError(410, 'SESSION_EXPIRED', 'Conversation session has expired');
        }
      }

      return {
        id: cached.id,
        userId: cached.userId,
        channel: cached.channel,
        primaryCategory: 'general_question',
        responseMode: cached.responseMode,
        language: cached.language,
        runningSummary: cached.runningSummary,
        turnCount: cached.turnCount,
        status: this.isExpired(cached.expiresAt) ? 'expired' : cached.status,
        startedAt: cached.startedAt,
        lastActivityAt: cached.lastActivityAt,
        expiresAt: cached.expiresAt,
        endedAt: cached.endedAt,
      };
    }

    // Durable fallback: load from PostgreSQL
    const dbSession = await this.store.getSessionById(sessionId);
    if (!dbSession) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Conversation session not found');
    }

    if (dbSession.userId !== userId) {
      throw new AppError(403, 'FORBIDDEN_SESSION_ACCESS', 'You do not have access to this session');
    }

    if (dbSession.status === 'ended' && !options?.allowEndedOrExpired) {
      throw new AppError(410, 'SESSION_ENDED', 'Conversation session has been terminated');
    }

    if (dbSession.status === 'expired' || this.isExpired(dbSession.expiresAt)) {
      if (dbSession.status !== 'expired') {
        await this.markExpired(sessionId);
      }
      if (!options?.allowEndedOrExpired) {
        throw new AppError(410, 'SESSION_EXPIRED', 'Conversation session has expired');
      }
      return { ...dbSession, status: 'expired' };
    }

    // Re-hydrate Redis cache with remaining TTL
    const remainingSec = Math.max(
      1,
      Math.floor((Date.parse(dbSession.expiresAt) - this.now()) / 1000),
    );
    await this.cache.set(this.toCachedState(dbSession), remainingSec);
    return dbSession;
  }

  public async updateSessionState(
    sessionId: string,
    patch: UpdateSessionInput,
  ): Promise<ConversationSession> {
    const newExpiresAt =
      patch.expiresAt ?? new Date(this.now() + this.options.sessionTtlSeconds * 1000);

    const updated = await this.store.updateSession(sessionId, {
      ...patch,
      expiresAt: newExpiresAt,
    });

    if (!updated) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Conversation session not found');
    }

    if (updated.status === 'active') {
      await this.cache.set(this.toCachedState(updated), this.options.sessionTtlSeconds);
    } else {
      await this.cache.delete(sessionId);
    }

    return updated;
  }

  public async listUserSessions(
    userId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ConversationSession[]; total: number }> {
    return this.store.listSessionsByUser(userId, page, limit);
  }

  public async terminateSession(sessionId: string, userId: string): Promise<void> {
    // Enforce ownership first
    await this.getOwnedSession(sessionId, userId, { allowEndedOrExpired: true });
    await this.store.terminateSession(sessionId, userId);
    await this.cache.delete(sessionId);
  }

  private async markExpired(sessionId: string): Promise<void> {
    try {
      await this.store.updateSession(sessionId, { status: 'expired' });
      await this.cache.delete(sessionId);
    } catch (err) {
      this.logger.warn({ err, sessionId }, 'Failed to mark expired session');
    }
  }

  /**
   * Serializes concurrent messages within the same session using an in-process promise
   * queue combined with a Redis distributed lock (when available) so message ordering
   * and turn counts remain deterministic.
   */
  public async withSessionLock<T>(
    sessionId: string,
    fn: () => Promise<T>,
    waitTimeoutMs = 4500,
  ): Promise<T> {
    const previous = this.localQueues.get(sessionId) ?? Promise.resolve();
    let releaseLocal!: () => void;
    const currentGate = new Promise<void>((resolve) => {
      releaseLocal = resolve;
    });
    const chained = previous.then(() => currentGate);
    this.localQueues.set(sessionId, chained);

    await previous;

    const lockToken = crypto.randomUUID();
    const waitStart = this.now();
    let acquired = false;

    try {
      while (!acquired) {
        try {
          acquired = await this.cache.acquireLock(sessionId, lockToken, this.options.lockTtlMs);
        } catch {
          // Redis degraded: rely on local serialization queue
          acquired = true;
          break;
        }

        if (!acquired) {
          if (this.now() - waitStart >= waitTimeoutMs) {
            throw new AppError(
              409,
              'SESSION_BUSY',
              'Another message is currently being processed for this session. Please retry shortly.',
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }

      return await fn();
    } finally {
      if (acquired) {
        await this.cache.releaseLock(sessionId, lockToken).catch(() => {});
      }
      releaseLocal();
      if (this.localQueues.get(sessionId) === chained) {
        this.localQueues.delete(sessionId);
      }
    }
  }
}
