import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import { createPostgresPool } from './postgres.js';

export interface MigrationFile {
  filename: string;
  fullPath: string;
  sql: string;
  checksum: string;
}

export interface MigrationRunSummary {
  applied: string[];
  skipped: string[];
}

export function getDefaultMigrationsDir(): string {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = path.dirname(currentFile);
  // Works from both src/database and dist/database -> infrastructure/database/migrations
  return path.resolve(currentDir, '../../../../infrastructure/database/migrations');
}

export async function loadMigrationFiles(migrationsDir: string): Promise<MigrationFile[]> {
  const entries = await fs.readdir(migrationsDir);
  const sqlFiles = entries.filter((name) => /^\d+_.*\.sql$/.test(name)).sort();

  const migrations: MigrationFile[] = [];
  for (const filename of sqlFiles) {
    const fullPath = path.join(migrationsDir, filename);
    const sql = await fs.readFile(fullPath, 'utf8');
    const checksum = crypto.createHash('sha256').update(sql, 'utf8').digest('hex');
    migrations.push({ filename, fullPath, sql, checksum });
  }

  return migrations;
}

export async function runMigrations(
  pool: Pool,
  migrationsDir = getDefaultMigrationsDir(),
): Promise<MigrationRunSummary> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   VARCHAR(255) PRIMARY KEY,
      checksum   VARCHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const appliedRes = await pool.query<{ filename: string; checksum: string }>(
    'SELECT filename, checksum FROM schema_migrations',
  );
  const appliedMap = new Map(appliedRes.rows.map((r) => [r.filename, r.checksum]));

  const migrations = await loadMigrationFiles(migrationsDir);
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const migration of migrations) {
    const existingChecksum = appliedMap.get(migration.filename);
    if (existingChecksum) {
      if (existingChecksum !== migration.checksum) {
        throw new Error(
          `Migration checksum mismatch for ${migration.filename}. Do not mutate applied migrations; create a new migration file instead.`,
        );
      }
      skipped.push(migration.filename);
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(migration.sql);
      await client.query(
        'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
        [migration.filename, migration.checksum],
      );
      await client.query('COMMIT');
      applied.push(migration.filename);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  return { applied, skipped };
}

async function main(): Promise<void> {
  // Load .env from monorepo root if present
  const rootEnvPath = path.resolve(fileURLToPath(import.meta.url), '../../../../../.env');
  dotenv.config({ path: rootEnvPath });
  dotenv.config();

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required to run database migrations.');
    process.exit(1);
  }

  const rawSsl = (process.env.DATABASE_SSL ?? '').trim().toLowerCase();
  const databaseSsl = rawSsl === 'true' || rawSsl === '1' || rawSsl === 'yes';

  const pool = createPostgresPool({
    DATABASE_URL: databaseUrl,
    DATABASE_SSL: databaseSsl,
    DATABASE_POOL_MAX: 5,
  });

  try {
    const summary = await runMigrations(pool);
    console.log(
      JSON.stringify({
        event: 'migrations_complete',
        applied: summary.applied,
        skipped: summary.skipped,
      }),
    );
  } finally {
    await pool.end();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  main().catch((err) => {
    console.error('Database migration failed:', err);
    process.exit(1);
  });
}
