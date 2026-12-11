import type { VoiceContinuationState } from '@aies/shared-types';
import {
  ALEXA_MAX_SSML_LENGTH,
  validateAlexaSsml,
  wrapPlainTextAsSsml,
} from '@aies/shared-utils';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { IContinuationStore } from './types.js';

const CONTINUATION_KEY_PREFIX = 'aies:session:';

const CONTINUATION_REQUEST_PATTERN =
  /^(continue|tell\s+me\s+more|go\s+on|next|next\s+part|keep\s+going|more|yes[,.\s]*(continue|please|go\s+on)?|read\s+more|aage\s+batao|melum\s+sollu)[!.,\s]*$/i;

export class InMemoryContinuationStore implements IContinuationStore {
  private readonly store = new Map<
    string,
    { state: VoiceContinuationState; expiresAtMs: number }
  >();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  public async get(sessionId: string): Promise<VoiceContinuationState | null> {
    const entry = this.store.get(sessionId);
    if (!entry) return null;
    if (this.now() >= entry.expiresAtMs) {
      this.store.delete(sessionId);
      return null;
    }
    return { ...entry.state, chunks: [...entry.state.chunks] };
  }

  public async set(state: VoiceContinuationState, ttlSeconds: number): Promise<void> {
    this.store.set(state.sessionId, {
      state: { ...state, chunks: [...state.chunks] },
      expiresAtMs: this.now() + ttlSeconds * 1000,
    });
  }

  public async delete(sessionId: string): Promise<void> {
    this.store.delete(sessionId);
  }
}

export class RedisContinuationStore implements IContinuationStore {
  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  private key(sessionId: string): string {
    return `${CONTINUATION_KEY_PREFIX}${sessionId}:continuation`;
  }

  public async get(sessionId: string): Promise<VoiceContinuationState | null> {
    try {
      if (this.redis.status !== 'ready') return null;
      const raw = await this.redis.get(this.key(sessionId));
      if (!raw) return null;
      return JSON.parse(raw) as VoiceContinuationState;
    } catch (err) {
      this.logger.warn({ err, sessionId }, 'Redis continuation get failed');
      return null;
    }
  }

  public async set(state: VoiceContinuationState, ttlSeconds: number): Promise<void> {
    try {
      if (this.redis.status !== 'ready') return;
      await this.redis.set(this.key(state.sessionId), JSON.stringify(state), 'EX', ttlSeconds);
    } catch (err) {
      this.logger.warn({ err, sessionId: state.sessionId }, 'Redis continuation set failed');
    }
  }

  public async delete(sessionId: string): Promise<void> {
    try {
      if (this.redis.status !== 'ready') return;
      await this.redis.del(this.key(sessionId));
    } catch (err) {
      this.logger.warn({ err, sessionId }, 'Redis continuation delete failed');
    }
  }
}

export interface ContinuationChunkResult {
  found: boolean;
  expiredOrEmpty: boolean;
  chunkText: string;
  spokenText: string;
  ssml: string;
  ssmlValid: boolean;
  hasMoreChunks: boolean;
  remainingChunks: number;
  messageId?: string;
}

/**
 * Manages multi-part voice response continuations in Redis with strict TTL expiration,
 * Alexa SSML & payload size compliance, and owner verification.
 */
export class VoiceContinuationManager {
  private readonly now: () => number;

  constructor(
    private readonly store: IContinuationStore,
    private readonly ttlSeconds: number,
    now?: () => number,
  ) {
    this.now = now ?? (() => Date.now());
  }

  public isContinuationRequest(message: string): boolean {
    return CONTINUATION_REQUEST_PATTERN.test(message.trim());
  }

  public async savePendingChunks(params: {
    sessionId: string;
    userId: string;
    messageId: string;
    chunks: string[];
  }): Promise<void> {
    // Index 0 was already spoken; store only if there is at least chunk 1+
    if (params.chunks.length <= 1) {
      await this.store.delete(params.sessionId);
      return;
    }

    const safeChunks = params.chunks.map((c) => this.truncateToAlexaLimit(c));
    const createdAt = new Date(this.now()).toISOString();
    const expiresAt = new Date(this.now() + this.ttlSeconds * 1000).toISOString();

    await this.store.set(
      {
        sessionId: params.sessionId,
        userId: params.userId,
        messageId: params.messageId,
        chunks: safeChunks,
        currentIndex: 1, // next chunk to serve
        totalChunks: safeChunks.length,
        createdAt,
        expiresAt,
      },
      this.ttlSeconds,
    );
  }

  public async consumeNextChunk(
    sessionId: string,
    userId: string,
  ): Promise<ContinuationChunkResult> {
    const state = await this.store.get(sessionId);

    if (!state || state.userId !== userId || Date.parse(state.expiresAt) <= this.now()) {
      await this.store.delete(sessionId);
      const fallback = "There isn't anything left to continue from the previous answer. What would you like to ask next?";
      const ssml = wrapPlainTextAsSsml(fallback);
      return {
        found: false,
        expiredOrEmpty: true,
        chunkText: fallback,
        spokenText: fallback,
        ssml,
        ssmlValid: validateAlexaSsml(ssml).valid,
        hasMoreChunks: false,
        remainingChunks: 0,
      };
    }

    const chunk = state.chunks[state.currentIndex];
    if (!chunk) {
      await this.store.delete(sessionId);
      const doneText = "That's everything from my previous answer.";
      const ssml = wrapPlainTextAsSsml(doneText);
      return {
        found: false,
        expiredOrEmpty: true,
        chunkText: doneText,
        spokenText: doneText,
        ssml,
        ssmlValid: validateAlexaSsml(ssml).valid,
        hasMoreChunks: false,
        remainingChunks: 0,
      };
    }

    const nextIndex = state.currentIndex + 1;
    const remainingChunks = Math.max(0, state.totalChunks - nextIndex);
    const hasMoreChunks = remainingChunks > 0;

    if (hasMoreChunks) {
      await this.store.set(
        {
          ...state,
          currentIndex: nextIndex,
          expiresAt: new Date(this.now() + this.ttlSeconds * 1000).toISOString(),
        },
        this.ttlSeconds,
      );
    } else {
      await this.store.delete(sessionId);
    }

    const spokenText = hasMoreChunks
      ? `${chunk} Would you like me to continue?`
      : chunk;
    const ssml = wrapPlainTextAsSsml(spokenText);
    const validation = validateAlexaSsml(ssml);

    return {
      found: true,
      expiredOrEmpty: false,
      chunkText: chunk,
      spokenText,
      ssml: validation.valid ? ssml : '<speak>Continuing the response.</speak>',
      ssmlValid: validation.valid,
      hasMoreChunks,
      remainingChunks,
      messageId: state.messageId,
    };
  }

  public async clear(sessionId: string): Promise<void> {
    await this.store.delete(sessionId);
  }

  private truncateToAlexaLimit(chunk: string): string {
    // Keep ample headroom below Alexa's 8,000-char SSML & 24 KB payload limit
    const maxSafePlainChars = Math.floor(ALEXA_MAX_SSML_LENGTH * 0.45);
    if (chunk.length <= maxSafePlainChars) {
      return chunk;
    }
    return `${chunk.slice(0, maxSafePlainChars - 3).trim()}...`;
  }
}
