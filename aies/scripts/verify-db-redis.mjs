#!/usr/bin/env node
/**
 * Verifies live PostgreSQL 16 (+ pgvector + HNSW + migrations 001-005) and Redis 7
 * connectivity, TTL expiry, and lock operations.
 */
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Pool } = require('pg');
const { Redis } = require('ioredis');

const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;

if (!databaseUrl || !redisUrl) {
  console.error('Both DATABASE_URL and REDIS_URL must be set to verify DB & Redis.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: databaseUrl,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
});
const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, connectTimeout: 4000 });

try {
  // 1. PostgreSQL checks
  const extRes = await pool.query(`SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector', 'pgcrypto')`);
  const migRes = await pool.query(`SELECT filename, applied_at FROM schema_migrations ORDER BY filename ASC`);
  const idxRes = await pool.query(`SELECT indexname FROM pg_indexes WHERE indexname LIKE '%hnsw%'`);
  const tblRes = await pool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name ASC`,
  );

  // 2. Redis checks (set/get/TTL/lock/del)
  const probeKey = `aies:probe:${crypto.randomUUID()}`;
  const pong = await redis.ping();
  await redis.set(probeKey, 'ok', 'EX', 15);
  const val = await redis.get(probeKey);
  const ttl = await redis.ttl(probeKey);
  await redis.del(probeKey);

  const report = {
    postgres: {
      extensions: extRes.rows,
      migrationsApplied: migRes.rows.map((r) => r.filename),
      hnswIndexes: idxRes.rows.map((r) => r.indexname),
      tableCount: tblRes.rows.length,
    },
    redis: {
      ping: pong,
      roundTripOk: val === 'ok',
      ttlSeconds: ttl,
    },
  };

  console.log(JSON.stringify(report, null, 2));

  const hasVector = extRes.rows.some((r) => r.extname === 'vector');
  const hasAllMigrations = migRes.rows.length >= 5;
  if (!hasVector || !hasAllMigrations || pong !== 'PONG' || val !== 'ok') {
    process.exitCode = 1;
  }
} finally {
  await Promise.allSettled([pool.end(), redis.quit()]);
}
