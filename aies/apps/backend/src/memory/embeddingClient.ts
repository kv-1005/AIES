import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type {
  EmbeddingResult,
  EmbeddingTaskType,
  IEmbeddingCache,
  IEmbeddingClient,
} from './types.js';

const EMBED_CACHE_PREFIX = 'aies:memory:embed:';

export class EmbeddingError extends Error {
  public readonly code:
    | 'EMBEDDING_UNCONFIGURED'
    | 'EMBEDDING_TIMEOUT'
    | 'EMBEDDING_DIMENSION_MISMATCH'
    | 'EMBEDDING_API_ERROR';

  constructor(
    code:
      | 'EMBEDDING_UNCONFIGURED'
      | 'EMBEDDING_TIMEOUT'
      | 'EMBEDDING_DIMENSION_MISMATCH'
      | 'EMBEDDING_API_ERROR',
    message: string,
  ) {
    super(message);
    this.name = 'EmbeddingError';
    this.code = code;
  }
}

export function validateEmbeddingVector(
  vector: unknown,
  expectedDimensions: number,
): number[] {
  if (!Array.isArray(vector) || vector.length !== expectedDimensions) {
    const actual = Array.isArray(vector) ? vector.length : typeof vector;
    throw new EmbeddingError(
      'EMBEDDING_DIMENSION_MISMATCH',
      `Expected ${expectedDimensions}-dimensional embedding vector, received ${String(actual)}`,
    );
  }

  for (let i = 0; i < vector.length; i++) {
    const v = vector[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new EmbeddingError(
        'EMBEDDING_DIMENSION_MISMATCH',
        `Embedding vector contains non-finite value at index ${i}`,
      );
    }
  }

  return vector as number[];
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export class InMemoryEmbeddingCache implements IEmbeddingCache {
  private readonly store = new Map<string, { vector: number[]; expiresAtMs: number }>();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  public async get(hashKey: string): Promise<number[] | null> {
    const entry = this.store.get(hashKey);
    if (!entry) return null;
    if (this.now() >= entry.expiresAtMs) {
      this.store.delete(hashKey);
      return null;
    }
    return [...entry.vector];
  }

  public async set(hashKey: string, vector: number[], ttlSeconds: number): Promise<void> {
    this.store.set(hashKey, {
      vector: [...vector],
      expiresAtMs: this.now() + ttlSeconds * 1000,
    });
  }
}

export class RedisEmbeddingCache implements IEmbeddingCache {
  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  public async get(hashKey: string): Promise<number[] | null> {
    try {
      if (this.redis.status !== 'ready') return null;
      const raw = await this.redis.get(`${EMBED_CACHE_PREFIX}${hashKey}`);
      if (!raw) return null;
      return JSON.parse(raw) as number[];
    } catch (err) {
      this.logger.warn({ err }, 'Redis embedding cache get failed');
      return null;
    }
  }

  public async set(hashKey: string, vector: number[], ttlSeconds: number): Promise<void> {
    try {
      if (this.redis.status !== 'ready') return;
      await this.redis.set(
        `${EMBED_CACHE_PREFIX}${hashKey}`,
        JSON.stringify(vector),
        'EX',
        ttlSeconds,
      );
    } catch (err) {
      this.logger.warn({ err }, 'Redis embedding cache set failed');
    }
  }
}

export interface GoogleGenAiEmbeddingClientOptions {
  apiKey: string;
  model: string;
  expectedDimensions: number;
  timeoutMs: number;
  cacheTtlSeconds: number;
  cache?: IEmbeddingCache;
}

/**
 * Official @google/genai embedding client (gemini-embedding-001, 768-dim).
 * Enforces strict dimension validation, timeouts, key scrubbing, and optional Redis caching.
 */
export class GoogleGenAiEmbeddingClient implements IEmbeddingClient {
  private readonly apiKey: string;
  private sdkClient: GoogleGenAI | null = null;

  constructor(private readonly options: GoogleGenAiEmbeddingClientOptions) {
    this.apiKey = options.apiKey.trim();
  }

  public isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  public getExpectedDimensions(): number {
    return this.options.expectedDimensions;
  }

  private getSdkClient(): GoogleGenAI {
    if (!this.isConfigured()) {
      throw new EmbeddingError(
        'EMBEDDING_UNCONFIGURED',
        'GEMINI_API_KEY is required for semantic embeddings',
      );
    }
    if (!this.sdkClient) {
      this.sdkClient = new GoogleGenAI({ apiKey: this.apiKey });
    }
    return this.sdkClient;
  }

  public async embedText(text: string, taskType: EmbeddingTaskType): Promise<EmbeddingResult> {
    const start = performance.now();
    const normalized = text.trim();
    const cacheHash = crypto
      .createHash('sha256')
      .update(`${this.options.model}:${this.options.expectedDimensions}:${taskType}:${normalized}`)
      .digest('hex');

    if (this.options.cache) {
      const cached = await this.options.cache.get(cacheHash).catch(() => null);
      if (cached) {
        const validated = validateEmbeddingVector(cached, this.options.expectedDimensions);
        return {
          values: validated,
          model: this.options.model,
          dimensions: this.options.expectedDimensions,
          cached: true,
          durationMs: Math.max(1, Math.round(performance.now() - start)),
        };
      }
    }

    const client = this.getSdkClient();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new EmbeddingError(
            'EMBEDDING_TIMEOUT',
            `Embedding request timed out after ${this.options.timeoutMs}ms`,
          ),
        );
      }, this.options.timeoutMs);
    });

    try {
      const response = await Promise.race([
        client.models.embedContent({
          model: this.options.model,
          contents: normalized,
          config: {
            taskType,
            outputDimensionality: this.options.expectedDimensions,
            abortSignal: controller.signal,
          },
        }),
        timeoutPromise,
      ]);

      const rawValues = response.embeddings?.[0]?.values;
      const validated = validateEmbeddingVector(rawValues, this.options.expectedDimensions);

      if (this.options.cache) {
        void this.options.cache
          .set(cacheHash, validated, this.options.cacheTtlSeconds)
          .catch(() => {});
      }

      return {
        values: validated,
        model: this.options.model,
        dimensions: this.options.expectedDimensions,
        cached: false,
        durationMs: Math.max(1, Math.round(performance.now() - start)),
      };
    } catch (err) {
      if (err instanceof EmbeddingError) {
        throw err;
      }
      const rawMsg = err instanceof Error ? err.message : 'Embedding API error';
      const safeMsg = this.apiKey ? rawMsg.split(this.apiKey).join('[REDACTED]') : rawMsg;
      throw new EmbeddingError(
        controller.signal.aborted ? 'EMBEDDING_TIMEOUT' : 'EMBEDDING_API_ERROR',
        safeMsg,
      );
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
