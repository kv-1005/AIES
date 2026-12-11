import type { SystemHealthResponse } from '@aies/shared-types';
import type { AppEnv } from '../config/env.js';
import type { PostgresHealthResult } from '../database/postgres.js';
import type { RedisHealthResult } from '../database/redis.js';

export interface HealthDependencies {
  env: AppEnv;
  checkPostgres: () => Promise<PostgresHealthResult>;
  checkRedis: () => Promise<RedisHealthResult>;
  startedAtMs?: number;
}

export class HealthService {
  private readonly deps: HealthDependencies;
  private readonly startedAtMs: number;

  constructor(deps: HealthDependencies) {
    this.deps = deps;
    this.startedAtMs = deps.startedAtMs ?? Date.now();
  }

  public async getSystemHealth(): Promise<SystemHealthResponse> {
    const [pgResult, redisResult] = await Promise.all([
      this.deps.checkPostgres(),
      this.deps.checkRedis(),
    ]);

    const geminiConfigured = this.deps.env.GEMINI_API_KEY.trim().length > 0;

    const pgStatus = !pgResult.connected
      ? 'down'
      : pgResult.pgvectorEnabled
        ? 'up'
        : 'degraded';

    const redisStatus = redisResult.connected ? 'up' : 'down';
    const geminiStatus = geminiConfigured ? 'up' : 'unconfigured';

    let overall: SystemHealthResponse['status'] = 'healthy';
    if (pgStatus === 'down') {
      overall = 'unhealthy';
    } else if (pgStatus === 'degraded' || redisStatus === 'down' || geminiStatus === 'unconfigured') {
      overall = 'degraded';
    }

    return {
      status: overall,
      service: 'aies-backend',
      version: '0.1.0',
      environment: this.deps.env.NODE_ENV,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000)),
      alexaDeadlineMs: this.deps.env.ALEXA_MAX_LATENCY_MS,
      components: {
        postgres: {
          status: pgStatus,
          latencyMs: pgResult.latencyMs,
          pgvectorEnabled: pgResult.pgvectorEnabled,
          ...(pgResult.error
            ? { details: pgResult.error }
            : !pgResult.pgvectorEnabled && pgResult.connected
              ? { details: 'pgvector extension is not enabled' }
              : {}),
        },
        redis: {
          status: redisStatus,
          latencyMs: redisResult.latencyMs,
          ...(redisResult.error ? { details: redisResult.error } : {}),
        },
        gemini: {
          status: geminiStatus,
          defaultModel: this.deps.env.GEMINI_DEFAULT_MODEL,
          fallbackModel: this.deps.env.GEMINI_FALLBACK_MODEL,
          ...(!geminiConfigured
            ? { details: 'GEMINI_API_KEY is not configured yet' }
            : {}),
        },
      },
    };
  }
}
