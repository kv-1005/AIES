import type {
  MemoryCategory,
  MemoryConflictStatus,
  MemoryConsentPreferences,
  MemoryItem,
  MemoryRecordType,
} from '@aies/shared-types';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { AppError } from '../middleware/errorHandler.js';
import { cosineSimilarity } from './embeddingClient.js';
import type {
  IMemoryCache,
  IMemoryStore,
  InsertMemoryRecordInput,
  PatchMemoryRecordInput,
  SemanticSearchMatch,
  StoredMemoryRecord,
} from './types.js';

const MEMORY_CACHE_PREFIX = 'aies:memory:user:';

interface MemoryRow {
  id: string;
  user_id: string;
  source_conversation_id: string | null;
  memory_type: MemoryRecordType;
  category: MemoryCategory;
  content: string;
  content_hash: string | null;
  fact_key: string | null;
  confidence_score: string | number;
  importance_score: string | number;
  consent_granted: boolean;
  is_sensitive: boolean;
  is_active: boolean;
  conflict_status: MemoryConflictStatus;
  conflicts_with_id: string | null;
  is_episodic: boolean;
  access_count: number;
  last_accessed_at: Date | null;
  expires_at: Date | null;
  metadata: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
}

interface ConsentRow {
  user_id: string;
  memory_enabled: boolean;
  explicit_consent_granted: boolean;
  consent_granted_at: Date | null;
  consent_withdrawn_at: Date | null;
  retention_days: number;
  allow_episodic_summaries: boolean;
  updated_at: Date;
}

function toPgVectorLiteral(vector: number[] | null): string | null {
  if (!vector) return null;
  return `[${vector.join(',')}]`;
}

function mapMemoryRow(row: MemoryRow): StoredMemoryRecord {
  return {
    id: row.id,
    userId: row.user_id,
    sourceConversationId: row.source_conversation_id,
    memoryType: row.memory_type,
    category: row.category,
    content: row.content,
    contentHash: row.content_hash ?? '',
    factKey: row.fact_key,
    embedding: null, // Never hydrate raw vectors unnecessarily into API paths
    confidenceScore: Number(row.confidence_score),
    importanceScore: Number(row.importance_score),
    consentGranted: row.consent_granted,
    isSensitive: row.is_sensitive,
    isActive: row.is_active,
    conflictStatus: row.conflict_status,
    conflictsWithId: row.conflicts_with_id,
    isEpisodic: row.is_episodic,
    accessCount: row.access_count,
    lastAccessedAt: row.last_accessed_at ? row.last_accessed_at.toISOString() : null,
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
    metadata: row.metadata ?? {},
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapConsentRow(row: ConsentRow): MemoryConsentPreferences {
  return {
    userId: row.user_id,
    memoryEnabled: row.memory_enabled,
    explicitConsentGranted: row.explicit_consent_granted,
    consentGrantedAt: row.consent_granted_at ? row.consent_granted_at.toISOString() : null,
    consentWithdrawnAt: row.consent_withdrawn_at ? row.consent_withdrawn_at.toISOString() : null,
    retentionDays: row.retention_days,
    allowEpisodicSummaries: row.allow_episodic_summaries,
    updatedAt: row.updated_at.toISOString(),
  };
}

export class PostgresMemoryStore implements IMemoryStore {
  constructor(private readonly pool: Pool) {}

  public async insert(input: InsertMemoryRecordInput): Promise<StoredMemoryRecord> {
    try {
      const res = await this.pool.query<MemoryRow>(
        `INSERT INTO memory_records (
          id, user_id, source_conversation_id, memory_type, category,
          content, content_hash, fact_key, embedding,
          confidence_score, importance_score, consent_granted, is_sensitive,
          is_active, conflict_status, conflicts_with_id, is_episodic,
          expires_at, metadata
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9::vector,
          $10,$11,$12,FALSE,TRUE,$13,$14,$15,$16,$17
        ) RETURNING *`,
        [
          input.id,
          input.userId,
          input.sourceConversationId ?? null,
          input.memoryType,
          input.category,
          input.content,
          input.contentHash,
          input.factKey ?? null,
          toPgVectorLiteral(input.embedding),
          input.confidenceScore,
          input.importanceScore,
          input.consentGranted,
          input.conflictStatus,
          input.conflictsWithId ?? null,
          input.isEpisodic,
          input.expiresAt ?? null,
          JSON.stringify(input.metadata ?? {}),
        ],
      );
      const row = res.rows[0];
      if (!row) throw new Error('Memory insert returned no row');
      return mapMemoryRow(row);
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to store memory right now');
    }
  }

  public async getById(memoryId: string): Promise<StoredMemoryRecord | null> {
    try {
      const res = await this.pool.query<MemoryRow>(
        'SELECT * FROM memory_records WHERE id = $1 AND is_active = TRUE',
        [memoryId],
      );
      return res.rows[0] ? mapMemoryRow(res.rows[0]) : null;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to retrieve memory');
    }
  }

  public async findByContentHash(
    userId: string,
    contentHash: string,
  ): Promise<StoredMemoryRecord | null> {
    try {
      const res = await this.pool.query<MemoryRow>(
        `SELECT * FROM memory_records
         WHERE user_id = $1 AND content_hash = $2 AND is_active = TRUE
           AND (expires_at IS NULL OR expires_at > NOW())
         LIMIT 1`,
        [userId, contentHash],
      );
      return res.rows[0] ? mapMemoryRow(res.rows[0]) : null;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to check duplicate memories');
    }
  }

  public async findByFactKey(userId: string, factKey: string): Promise<StoredMemoryRecord[]> {
    try {
      const res = await this.pool.query<MemoryRow>(
        `SELECT * FROM memory_records
         WHERE user_id = $1 AND fact_key = $2 AND is_active = TRUE
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY updated_at DESC`,
        [userId, factKey],
      );
      return res.rows.map(mapMemoryRow);
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to check memory conflicts');
    }
  }

  public async listByUser(params: {
    userId: string;
    category?: MemoryCategory;
    episodicOnly?: boolean;
    includeConflicting?: boolean;
    page: number;
    limit: number;
  }): Promise<{ items: StoredMemoryRecord[]; total: number }> {
    try {
      const filters: string[] = [
        'user_id = $1',
        'is_active = TRUE',
        '(expires_at IS NULL OR expires_at > NOW())',
      ];
      const values: unknown[] = [params.userId];
      let idx = 2;

      if (params.category) {
        filters.push(`category = $${idx++}`);
        values.push(params.category);
      }
      if (params.episodicOnly) {
        filters.push('is_episodic = TRUE');
      }
      if (params.includeConflicting === false) {
        filters.push(`conflict_status != 'conflicting'`);
      }

      const whereSql = filters.join(' AND ');
      const offset = (params.page - 1) * params.limit;

      const [itemsRes, countRes] = await Promise.all([
        this.pool.query<MemoryRow>(
          `SELECT * FROM memory_records
           WHERE ${whereSql}
           ORDER BY updated_at DESC
           LIMIT $${idx++} OFFSET $${idx}`,
          [...values, params.limit, offset],
        ),
        this.pool.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total FROM memory_records WHERE ${whereSql}`,
          values,
        ),
      ]);

      return {
        items: itemsRes.rows.map(mapMemoryRow),
        total: Number(countRes.rows[0]?.total ?? 0),
      };
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to list user memories');
    }
  }

  public async listAllActiveByUser(userId: string): Promise<StoredMemoryRecord[]> {
    try {
      const res = await this.pool.query<MemoryRow>(
        `SELECT * FROM memory_records
         WHERE user_id = $1 AND is_active = TRUE
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY created_at ASC`,
        [userId],
      );
      return res.rows.map(mapMemoryRow);
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to export user memories');
    }
  }

  public async update(
    memoryId: string,
    userId: string,
    patch: PatchMemoryRecordInput,
  ): Promise<StoredMemoryRecord | null> {
    try {
      const sets: string[] = ['updated_at = NOW()'];
      const values: unknown[] = [];
      let idx = 1;

      if (patch.content !== undefined) {
        sets.push(`content = $${idx++}`);
        values.push(patch.content);
      }
      if (patch.contentHash !== undefined) {
        sets.push(`content_hash = $${idx++}`);
        values.push(patch.contentHash);
      }
      if (patch.category !== undefined) {
        sets.push(`category = $${idx++}`);
        values.push(patch.category);
      }
      if (patch.factKey !== undefined) {
        sets.push(`fact_key = $${idx++}`);
        values.push(patch.factKey);
      }
      if (patch.embedding !== undefined) {
        sets.push(`embedding = $${idx++}::vector`);
        values.push(toPgVectorLiteral(patch.embedding));
      }
      if (patch.confidenceScore !== undefined) {
        sets.push(`confidence_score = $${idx++}`);
        values.push(patch.confidenceScore);
      }
      if (patch.importanceScore !== undefined) {
        sets.push(`importance_score = $${idx++}`);
        values.push(patch.importanceScore);
      }
      if (patch.conflictStatus !== undefined) {
        sets.push(`conflict_status = $${idx++}`);
        values.push(patch.conflictStatus);
      }
      if (patch.conflictsWithId !== undefined) {
        sets.push(`conflicts_with_id = $${idx++}`);
        values.push(patch.conflictsWithId);
      }
      if (patch.expiresAt !== undefined) {
        sets.push(`expires_at = $${idx++}`);
        values.push(patch.expiresAt);
      }

      values.push(memoryId, userId);
      const res = await this.pool.query<MemoryRow>(
        `UPDATE memory_records
         SET ${sets.join(', ')}
         WHERE id = $${idx++} AND user_id = $${idx} AND is_active = TRUE
         RETURNING *`,
        values,
      );
      return res.rows[0] ? mapMemoryRow(res.rows[0]) : null;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to update memory');
    }
  }

  public async deleteById(memoryId: string, userId: string): Promise<boolean> {
    try {
      const res = await this.pool.query(
        'DELETE FROM memory_records WHERE id = $1 AND user_id = $2',
        [memoryId, userId],
      );
      return (res.rowCount ?? 0) > 0;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to delete memory');
    }
  }

  public async deleteAllByUser(userId: string): Promise<number> {
    try {
      const res = await this.pool.query('DELETE FROM memory_records WHERE user_id = $1', [userId]);
      return res.rowCount ?? 0;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to clear user memories');
    }
  }

  public async searchByVector(params: {
    userId: string;
    queryVector: number[];
    topK: number;
    minSimilarity: number;
    minConfidence: number;
    category?: MemoryCategory;
  }): Promise<SemanticSearchMatch[]> {
    try {
      const values: unknown[] = [
        toPgVectorLiteral(params.queryVector),
        params.userId,
        params.minConfidence,
        params.minSimilarity,
      ];
      let categoryFilter = '';
      if (params.category) {
        values.push(params.category);
        categoryFilter = `AND category = $${values.length}`;
      }
      values.push(params.topK);

      // Strictly scoped by user_id at SQL level using pgvector HNSW cosine distance (<=>)
      const res = await this.pool.query<MemoryRow & { similarity: number }>(
        `SELECT *, (1 - (embedding <=> $1::vector))::float AS similarity
         FROM memory_records
         WHERE user_id = $2
           AND is_active = TRUE
           AND consent_granted = TRUE
           AND embedding IS NOT NULL
           AND confidence_score >= $3
           AND (expires_at IS NULL OR expires_at > NOW())
           AND (1 - (embedding <=> $1::vector)) >= $4
           ${categoryFilter}
         ORDER BY embedding <=> $1::vector ASC
         LIMIT $${values.length}`,
        values,
      );

      return res.rows.map((row) => ({
        record: mapMemoryRow(row),
        similarityScore: Number(Number(row.similarity).toFixed(4)),
      }));
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to search semantic memories');
    }
  }

  public async searchFallbackLexical(params: {
    userId: string;
    query: string;
    topK: number;
    minConfidence: number;
    category?: MemoryCategory;
  }): Promise<SemanticSearchMatch[]> {
    try {
      const terms = params.query
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 3)
        .slice(0, 6);
      if (terms.length === 0) return [];

      const values: unknown[] = [params.userId, params.minConfidence];
      const ilikeClauses = terms.map((term) => {
        values.push(`%${term}%`);
        return `LOWER(content) LIKE $${values.length}`;
      });

      let categoryFilter = '';
      if (params.category) {
        values.push(params.category);
        categoryFilter = `AND category = $${values.length}`;
      }
      values.push(params.topK);

      const res = await this.pool.query<MemoryRow>(
        `SELECT * FROM memory_records
         WHERE user_id = $1
           AND is_active = TRUE
           AND consent_granted = TRUE
           AND confidence_score >= $2
           AND (expires_at IS NULL OR expires_at > NOW())
           AND (${ilikeClauses.join(' OR ')})
           ${categoryFilter}
         ORDER BY importance_score DESC, updated_at DESC
         LIMIT $${values.length}`,
        values,
      );

      return res.rows.map((row) => {
        const lower = row.content.toLowerCase();
        const matches = terms.filter((t) => lower.includes(t)).length;
        return {
          record: mapMemoryRow(row),
          similarityScore: Number((0.5 + (matches / terms.length) * 0.4).toFixed(4)),
        };
      });
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to run lexical memory search');
    }
  }

  public async recordAccess(memoryIds: string[], userId: string): Promise<void> {
    if (memoryIds.length === 0) return;
    try {
      await this.pool.query(
        `UPDATE memory_records
         SET access_count = access_count + 1, last_accessed_at = NOW()
         WHERE user_id = $1 AND id = ANY($2::uuid[])`,
        [userId, memoryIds],
      );
    } catch {
      // Non-fatal telemetry update
    }
  }

  public async deleteExpired(): Promise<number> {
    try {
      const res = await this.pool.query(
        'DELETE FROM memory_records WHERE expires_at IS NOT NULL AND expires_at <= NOW()',
      );
      return res.rowCount ?? 0;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to clean up expired memories');
    }
  }

  public async getConsent(userId: string): Promise<MemoryConsentPreferences | null> {
    try {
      const res = await this.pool.query<ConsentRow>(
        'SELECT * FROM memory_consent_preferences WHERE user_id = $1',
        [userId],
      );
      return res.rows[0] ? mapConsentRow(res.rows[0]) : null;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to retrieve memory consent');
    }
  }

  public async upsertConsent(params: {
    userId: string;
    memoryEnabled: boolean;
    explicitConsentGranted: boolean;
    retentionDays: number;
    allowEpisodicSummaries: boolean;
    now: Date;
  }): Promise<MemoryConsentPreferences> {
    try {
      const grantedAt = params.explicitConsentGranted ? params.now : null;
      const withdrawnAt = !params.explicitConsentGranted ? params.now : null;
      const res = await this.pool.query<ConsentRow>(
        `INSERT INTO memory_consent_preferences (
          user_id, memory_enabled, explicit_consent_granted,
          consent_granted_at, consent_withdrawn_at,
          retention_days, allow_episodic_summaries
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (user_id) DO UPDATE SET
          memory_enabled = EXCLUDED.memory_enabled,
          explicit_consent_granted = EXCLUDED.explicit_consent_granted,
          consent_granted_at = COALESCE(EXCLUDED.consent_granted_at, memory_consent_preferences.consent_granted_at),
          consent_withdrawn_at = CASE
            WHEN EXCLUDED.explicit_consent_granted = FALSE THEN EXCLUDED.consent_withdrawn_at
            ELSE NULL
          END,
          retention_days = EXCLUDED.retention_days,
          allow_episodic_summaries = EXCLUDED.allow_episodic_summaries,
          updated_at = NOW()
        RETURNING *`,
        [
          params.userId,
          params.memoryEnabled,
          params.explicitConsentGranted,
          grantedAt,
          withdrawnAt,
          params.retentionDays,
          params.allowEpisodicSummaries,
        ],
      );
      const row = res.rows[0];
      if (!row) throw new Error('Consent upsert returned no row');
      return mapConsentRow(row);
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to update memory consent');
    }
  }
}

/**
 * In-memory memory store implementing exact pgvector cosine similarity,
 * user-ownership isolation, expiration, deduplication, and consent semantics for deterministic tests.
 */
export class InMemoryMemoryStore implements IMemoryStore {
  private readonly records = new Map<string, StoredMemoryRecord>();
  private readonly consents = new Map<string, MemoryConsentPreferences>();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  private isExpired(rec: StoredMemoryRecord): boolean {
    if (!rec.expiresAt) return false;
    return this.now() >= Date.parse(rec.expiresAt);
  }

  public async insert(input: InsertMemoryRecordInput): Promise<StoredMemoryRecord> {
    const nowIso = new Date(this.now()).toISOString();
    const record: StoredMemoryRecord = {
      id: input.id,
      userId: input.userId,
      sourceConversationId: input.sourceConversationId ?? null,
      memoryType: input.memoryType,
      category: input.category,
      content: input.content,
      contentHash: input.contentHash,
      factKey: input.factKey ?? null,
      embedding: input.embedding ? [...input.embedding] : null,
      confidenceScore: input.confidenceScore,
      importanceScore: input.importanceScore,
      consentGranted: input.consentGranted,
      isSensitive: false,
      isActive: true,
      conflictStatus: input.conflictStatus,
      conflictsWithId: input.conflictsWithId ?? null,
      isEpisodic: input.isEpisodic,
      accessCount: 0,
      lastAccessedAt: null,
      expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
      metadata: input.metadata ?? {},
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.records.set(record.id, record);
    return { ...record };
  }

  public async getById(memoryId: string): Promise<StoredMemoryRecord | null> {
    const rec = this.records.get(memoryId);
    if (!rec || !rec.isActive || this.isExpired(rec)) return null;
    return { ...rec };
  }

  public async findByContentHash(
    userId: string,
    contentHash: string,
  ): Promise<StoredMemoryRecord | null> {
    for (const rec of this.records.values()) {
      if (
        rec.userId === userId &&
        rec.isActive &&
        !this.isExpired(rec) &&
        rec.contentHash === contentHash
      ) {
        return { ...rec };
      }
    }
    return null;
  }

  public async findByFactKey(userId: string, factKey: string): Promise<StoredMemoryRecord[]> {
    return Array.from(this.records.values())
      .filter(
        (rec) =>
          rec.userId === userId &&
          rec.isActive &&
          !this.isExpired(rec) &&
          rec.factKey === factKey,
      )
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map((r) => ({ ...r }));
  }

  public async listByUser(params: {
    userId: string;
    category?: MemoryCategory;
    episodicOnly?: boolean;
    includeConflicting?: boolean;
    page: number;
    limit: number;
  }): Promise<{ items: StoredMemoryRecord[]; total: number }> {
    const filtered = Array.from(this.records.values())
      .filter((rec) => {
        if (rec.userId !== params.userId || !rec.isActive || this.isExpired(rec)) return false;
        if (params.category && rec.category !== params.category) return false;
        if (params.episodicOnly && !rec.isEpisodic) return false;
        if (params.includeConflicting === false && rec.conflictStatus === 'conflicting') {
          return false;
        }
        return true;
      })
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

    const offset = (params.page - 1) * params.limit;
    return {
      items: filtered.slice(offset, offset + params.limit).map((r) => ({ ...r })),
      total: filtered.length,
    };
  }

  public async listAllActiveByUser(userId: string): Promise<StoredMemoryRecord[]> {
    return Array.from(this.records.values())
      .filter((r) => r.userId === userId && r.isActive && !this.isExpired(r))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .map((r) => ({ ...r }));
  }

  public async update(
    memoryId: string,
    userId: string,
    patch: PatchMemoryRecordInput,
  ): Promise<StoredMemoryRecord | null> {
    const existing = this.records.get(memoryId);
    if (!existing || existing.userId !== userId || !existing.isActive) return null;

    const updated: StoredMemoryRecord = {
      ...existing,
      content: patch.content ?? existing.content,
      contentHash: patch.contentHash ?? existing.contentHash,
      category: patch.category ?? existing.category,
      factKey: patch.factKey !== undefined ? patch.factKey : existing.factKey,
      embedding:
        patch.embedding !== undefined
          ? patch.embedding
            ? [...patch.embedding]
            : null
          : existing.embedding,
      confidenceScore: patch.confidenceScore ?? existing.confidenceScore,
      importanceScore: patch.importanceScore ?? existing.importanceScore,
      conflictStatus: patch.conflictStatus ?? existing.conflictStatus,
      conflictsWithId:
        patch.conflictsWithId !== undefined ? patch.conflictsWithId : existing.conflictsWithId,
      expiresAt:
        patch.expiresAt !== undefined
          ? patch.expiresAt
            ? patch.expiresAt.toISOString()
            : null
          : existing.expiresAt,
      updatedAt: new Date(this.now()).toISOString(),
    };

    this.records.set(memoryId, updated);
    return { ...updated };
  }

  public async deleteById(memoryId: string, userId: string): Promise<boolean> {
    const existing = this.records.get(memoryId);
    if (!existing || existing.userId !== userId) return false;
    return this.records.delete(memoryId);
  }

  public async deleteAllByUser(userId: string): Promise<number> {
    let deleted = 0;
    for (const [id, rec] of this.records.entries()) {
      if (rec.userId === userId) {
        this.records.delete(id);
        deleted += 1;
      }
    }
    return deleted;
  }

  public async searchByVector(params: {
    userId: string;
    queryVector: number[];
    topK: number;
    minSimilarity: number;
    minConfidence: number;
    category?: MemoryCategory;
  }): Promise<SemanticSearchMatch[]> {
    const matches: SemanticSearchMatch[] = [];

    for (const rec of this.records.values()) {
      if (
        rec.userId !== params.userId ||
        !rec.isActive ||
        !rec.consentGranted ||
        this.isExpired(rec) ||
        !rec.embedding ||
        rec.confidenceScore < params.minConfidence
      ) {
        continue;
      }
      if (params.category && rec.category !== params.category) {
        continue;
      }

      const sim = cosineSimilarity(params.queryVector, rec.embedding);
      if (sim >= params.minSimilarity) {
        matches.push({
          record: { ...rec },
          similarityScore: Number(sim.toFixed(4)),
        });
      }
    }

    return matches
      .sort((a, b) => b.similarityScore - a.similarityScore)
      .slice(0, params.topK);
  }

  public async searchFallbackLexical(params: {
    userId: string;
    query: string;
    topK: number;
    minConfidence: number;
    category?: MemoryCategory;
  }): Promise<SemanticSearchMatch[]> {
    const terms = params.query
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 3);
    if (terms.length === 0) return [];

    const matches: SemanticSearchMatch[] = [];
    for (const rec of this.records.values()) {
      if (
        rec.userId !== params.userId ||
        !rec.isActive ||
        !rec.consentGranted ||
        this.isExpired(rec) ||
        rec.confidenceScore < params.minConfidence
      ) {
        continue;
      }
      if (params.category && rec.category !== params.category) continue;
      const lower = rec.content.toLowerCase();
      const hits = terms.filter((t) => lower.includes(t)).length;
      if (hits > 0) {
        matches.push({
          record: { ...rec },
          similarityScore: Number((0.5 + (hits / terms.length) * 0.4).toFixed(4)),
        });
      }
    }

    return matches
      .sort((a, b) => b.similarityScore - a.similarityScore)
      .slice(0, params.topK);
  }

  public async recordAccess(memoryIds: string[], userId: string): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    for (const id of memoryIds) {
      const rec = this.records.get(id);
      if (rec && rec.userId === userId) {
        rec.accessCount += 1;
        rec.lastAccessedAt = nowIso;
      }
    }
  }

  public async deleteExpired(): Promise<number> {
    let removed = 0;
    for (const [id, rec] of this.records.entries()) {
      if (this.isExpired(rec)) {
        this.records.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  public async getConsent(userId: string): Promise<MemoryConsentPreferences | null> {
    const found = this.consents.get(userId);
    return found ? { ...found } : null;
  }

  public async upsertConsent(params: {
    userId: string;
    memoryEnabled: boolean;
    explicitConsentGranted: boolean;
    retentionDays: number;
    allowEpisodicSummaries: boolean;
    now: Date;
  }): Promise<MemoryConsentPreferences> {
    const prev = this.consents.get(params.userId);
    const nowIso = params.now.toISOString();
    const updated: MemoryConsentPreferences = {
      userId: params.userId,
      memoryEnabled: params.memoryEnabled,
      explicitConsentGranted: params.explicitConsentGranted,
      consentGrantedAt: params.explicitConsentGranted
        ? prev?.consentGrantedAt ?? nowIso
        : prev?.consentGrantedAt ?? null,
      consentWithdrawnAt: params.explicitConsentGranted ? null : nowIso,
      retentionDays: params.retentionDays,
      allowEpisodicSummaries: params.allowEpisodicSummaries,
      updatedAt: nowIso,
    };
    this.consents.set(params.userId, updated);
    return { ...updated };
  }
}

export class InMemoryMemoryCache implements IMemoryCache {
  private readonly store = new Map<string, { items: MemoryItem[]; expiresAtMs: number }>();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  public async getRecent(userId: string): Promise<MemoryItem[] | null> {
    const entry = this.store.get(userId);
    if (!entry) return null;
    if (this.now() >= entry.expiresAtMs) {
      this.store.delete(userId);
      return null;
    }
    return entry.items.map((i) => ({ ...i }));
  }

  public async setRecent(userId: string, items: MemoryItem[], ttlSeconds: number): Promise<void> {
    this.store.set(userId, {
      items: items.map((i) => ({ ...i })),
      expiresAtMs: this.now() + ttlSeconds * 1000,
    });
  }

  public async invalidateUser(userId: string): Promise<void> {
    this.store.delete(userId);
  }
}

export class RedisMemoryCache implements IMemoryCache {
  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  private key(userId: string): string {
    return `${MEMORY_CACHE_PREFIX}${userId}:recent`;
  }

  public async getRecent(userId: string): Promise<MemoryItem[] | null> {
    try {
      if (this.redis.status !== 'ready') return null;
      const raw = await this.redis.get(this.key(userId));
      return raw ? (JSON.parse(raw) as MemoryItem[]) : null;
    } catch (err) {
      this.logger.warn({ err }, 'Redis memory cache get failed');
      return null;
    }
  }

  public async setRecent(userId: string, items: MemoryItem[], ttlSeconds: number): Promise<void> {
    try {
      if (this.redis.status !== 'ready') return;
      await this.redis.set(this.key(userId), JSON.stringify(items), 'EX', ttlSeconds);
    } catch (err) {
      this.logger.warn({ err }, 'Redis memory cache set failed');
    }
  }

  public async invalidateUser(userId: string): Promise<void> {
    try {
      if (this.redis.status !== 'ready') return;
      await this.redis.del(this.key(userId));
    } catch (err) {
      this.logger.warn({ err }, 'Redis memory cache invalidation failed');
    }
  }
}
