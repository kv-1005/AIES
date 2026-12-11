import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { IToolCache, IToolRateLimiter, ToolProviderOutput } from './types.js';

const TOOL_CACHE_PREFIX = 'aies:cache:tool:';
const TOOL_RL_PREFIX = 'aies:rl:tool:';

export class InMemoryToolCache implements IToolCache {
  private readonly store = new Map<string, { value: ToolProviderOutput<unknown>; expiresAtMs: number }>();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  public async get<T>(cacheKey: string): Promise<ToolProviderOutput<T> | null> {
    const entry = this.store.get(cacheKey);
    if (!entry) return null;
    if (this.now() >= entry.expiresAtMs) {
      this.store.delete(cacheKey);
      return null;
    }
    return entry.value as ToolProviderOutput<T>;
  }

  public async set<T>(
    cacheKey: string,
    value: ToolProviderOutput<T>,
    ttlSeconds: number,
  ): Promise<void> {
    this.store.set(cacheKey, {
      value: value as ToolProviderOutput<unknown>,
      expiresAtMs: this.now() + ttlSeconds * 1000,
    });
  }
}

export class RedisToolCache implements IToolCache {
  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  public async get<T>(cacheKey: string): Promise<ToolProviderOutput<T> | null> {
    try {
      if (this.redis.status !== 'ready') return null;
      const raw = await this.redis.get(`${TOOL_CACHE_PREFIX}${cacheKey}`);
      return raw ? (JSON.parse(raw) as ToolProviderOutput<T>) : null;
    } catch (err) {
      this.logger.warn({ err }, 'Redis tool cache get failed');
      return null;
    }
  }

  public async set<T>(
    cacheKey: string,
    value: ToolProviderOutput<T>,
    ttlSeconds: number,
  ): Promise<void> {
    try {
      if (this.redis.status !== 'ready') return;
      await this.redis.set(
        `${TOOL_CACHE_PREFIX}${cacheKey}`,
        JSON.stringify(value),
        'EX',
        ttlSeconds,
      );
    } catch (err) {
      this.logger.warn({ err }, 'Redis tool cache set failed');
    }
  }
}

export class InMemoryToolRateLimiter implements IToolRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  public async consume(
    key: string,
    maxRequests: number,
    windowSeconds: number,
  ): Promise<{ allowed: boolean; remaining: number }> {
    const currentMs = this.now();
    const existing = this.buckets.get(key);

    if (!existing || currentMs >= existing.resetAtMs) {
      this.buckets.set(key, {
        count: 1,
        resetAtMs: currentMs + windowSeconds * 1000,
      });
      return { allowed: true, remaining: Math.max(0, maxRequests - 1) };
    }

    if (existing.count >= maxRequests) {
      return { allowed: false, remaining: 0 };
    }

    existing.count += 1;
    return { allowed: true, remaining: Math.max(0, maxRequests - existing.count) };
  }
}

export class RedisToolRateLimiter implements IToolRateLimiter {
  private readonly fallback = new InMemoryToolRateLimiter();

  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  public async consume(
    key: string,
    maxRequests: number,
    windowSeconds: number,
  ): Promise<{ allowed: boolean; remaining: number }> {
    try {
      if (this.redis.status !== 'ready') {
        return this.fallback.consume(key, maxRequests, windowSeconds);
      }
      const redisKey = `${TOOL_RL_PREFIX}${key}`;
      const count = await this.redis.incr(redisKey);
      if (count === 1) {
        await this.redis.expire(redisKey, windowSeconds);
      }
      const allowed = count <= maxRequests;
      return { allowed, remaining: Math.max(0, maxRequests - count) };
    } catch (err) {
      this.logger.warn({ err }, 'Redis tool rate limiter failed; using in-memory fallback');
      return this.fallback.consume(key, maxRequests, windowSeconds);
    }
  }
}
