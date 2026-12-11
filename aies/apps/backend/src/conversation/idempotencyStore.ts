import type { ChatResponse } from '@aies/shared-types';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { IIdempotencyStore } from './types.js';

const IDEMPOTENCY_PREFIX = 'aies:idempotency:';

export class InMemoryIdempotencyStore implements IIdempotencyStore {
  private readonly store = new Map<string, { value: ChatResponse; expiresAtMs: number }>();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  public async get(key: string): Promise<ChatResponse | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (this.now() >= entry.expiresAtMs) {
      this.store.delete(key);
      return null;
    }
    return { ...entry.value };
  }

  public async set(key: string, response: ChatResponse, ttlSeconds: number): Promise<void> {
    this.store.set(key, {
      value: { ...response },
      expiresAtMs: this.now() + ttlSeconds * 1000,
    });
  }
}

export class RedisIdempotencyStore implements IIdempotencyStore {
  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  public async get(key: string): Promise<ChatResponse | null> {
    try {
      if (this.redis.status !== 'ready') return null;
      const raw = await this.redis.get(`${IDEMPOTENCY_PREFIX}${key}`);
      return raw ? (JSON.parse(raw) as ChatResponse) : null;
    } catch (err) {
      this.logger.warn({ err }, 'Redis idempotency get failed');
      return null;
    }
  }

  public async set(key: string, response: ChatResponse, ttlSeconds: number): Promise<void> {
    try {
      if (this.redis.status !== 'ready') return;
      await this.redis.set(
        `${IDEMPOTENCY_PREFIX}${key}`,
        JSON.stringify(response),
        'EX',
        ttlSeconds,
      );
    } catch (err) {
      this.logger.warn({ err }, 'Redis idempotency set failed');
    }
  }
}
