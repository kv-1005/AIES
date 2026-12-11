import { describe, expect, it } from 'vitest';
import { getDefaultMigrationsDir, loadMigrationFiles } from '../database/migrate.js';

describe('Database SQL migrations integrity', () => {
  it('loads ordered SQL migration files including 001 through 005', async () => {
    const migrations = await loadMigrationFiles(getDefaultMigrationsDir());
    expect(migrations.length).toBeGreaterThanOrEqual(5);
    expect(migrations[0]?.filename).toBe('001_initial_schema.sql');
    expect(migrations[1]?.filename).toBe('002_conversation_engine.sql');
    expect(migrations[2]?.filename).toBe('003_memory_engine.sql');
    expect(migrations[3]?.filename).toBe('004_tool_engine.sql');
    expect(migrations[4]?.filename).toBe('005_auth_oauth_alexa.sql');
    expect(migrations[4]?.sql).toContain('auth_refresh_tokens');
    expect(migrations[4]?.sql).toContain('alexa_account_links');
    expect(migrations[4]?.sql).toContain('code_challenge');
  });

  it('contains all required core tables, pgvector extension, OAuth 2.0 tables, and usage_limits', async () => {
    const migrations = await loadMigrationFiles(getDefaultMigrationsDir());
    const initialSql = migrations[0]?.sql ?? '';

    const requiredFragments = [
      'CREATE EXTENSION IF NOT EXISTS vector',
      'CREATE TABLE IF NOT EXISTS users',
      'CREATE TABLE IF NOT EXISTS user_preferences',
      'CREATE TABLE IF NOT EXISTS conversations',
      'CREATE TABLE IF NOT EXISTS messages',
      'CREATE TABLE IF NOT EXISTS memory_records',
      'VECTOR(768)',
      'USING hnsw',
      'CREATE TABLE IF NOT EXISTS reminders',
      'CREATE TABLE IF NOT EXISTS tasks',
      'CREATE TABLE IF NOT EXISTS notes',
      'CREATE TABLE IF NOT EXISTS integrations',
      'CREATE TABLE IF NOT EXISTS tool_execution_logs',
      'CREATE TABLE IF NOT EXISTS api_usage',
      'CREATE TABLE IF NOT EXISTS usage_limits',
      'CREATE TABLE IF NOT EXISTS system_events',
      'CREATE TABLE IF NOT EXISTS notification_preferences',
      'CREATE TABLE IF NOT EXISTS smart_devices',
      'CREATE TABLE IF NOT EXISTS pending_confirmations',
      'CREATE TABLE IF NOT EXISTS oauth_clients',
      'CREATE TABLE IF NOT EXISTS oauth_authorization_codes',
      'CREATE TABLE IF NOT EXISTS oauth_tokens',
    ];

    for (const fragment of requiredFragments) {
      expect(initialSql).toContain(fragment);
    }
  });
});
