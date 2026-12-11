import { Pool } from 'pg';
import type { AppEnv } from '../config/env.js';

export interface PostgresHealthResult {
  connected: boolean;
  pgvectorEnabled: boolean;
  latencyMs: number;
  error?: string;
}

export function createPostgresPool(env: Pick<AppEnv, 'DATABASE_URL' | 'DATABASE_SSL' | 'DATABASE_POOL_MAX'>): Pool {
  return new Pool({
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 3_000,
    ssl: env.DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
  });
}

export async function checkPostgresHealth(pool: Pool): Promise<PostgresHealthResult> {
  const start = performance.now();
  try {
    const res = await pool.query<{ has_vector: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS has_vector`,
    );
    const latencyMs = Math.round(performance.now() - start);
    return {
      connected: true,
      pgvectorEnabled: Boolean(res.rows[0]?.has_vector),
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    return {
      connected: false,
      pgvectorEnabled: false,
      latencyMs,
      error: err instanceof Error ? err.message : 'Unknown PostgreSQL error',
    };
  }
}
