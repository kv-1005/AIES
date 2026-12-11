import type {
  MemoryCategory,
  MemoryConflictStatus,
  MemoryConsentPreferences,
  MemoryItem,
  MemoryJobRecord,
  MemoryJobStatus,
  MemoryJobType,
  MemoryRecordType,
} from '@aies/shared-types';

/**
 * Internal stored record including embedding vector and deduplication hash.
 * MUST be mapped via toPublicMemoryItem() before leaving the backend.
 */
export interface StoredMemoryRecord extends MemoryItem {
  contentHash: string;
  embedding: number[] | null;
  consentGranted: boolean;
  isSensitive: boolean;
  isActive: boolean;
  metadata: Record<string, unknown>;
}

export function toPublicMemoryItem(record: StoredMemoryRecord): MemoryItem {
  return {
    id: record.id,
    userId: record.userId,
    sourceConversationId: record.sourceConversationId,
    memoryType: record.memoryType,
    category: record.category,
    content: record.content,
    factKey: record.factKey,
    confidenceScore: record.confidenceScore,
    importanceScore: record.importanceScore,
    conflictStatus: record.conflictStatus,
    conflictsWithId: record.conflictsWithId,
    isEpisodic: record.isEpisodic,
    accessCount: record.accessCount,
    lastAccessedAt: record.lastAccessedAt,
    expiresAt: record.expiresAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

export interface EmbeddingResult {
  values: number[];
  model: string;
  dimensions: number;
  cached: boolean;
  durationMs: number;
}

export interface IEmbeddingClient {
  isConfigured(): boolean;
  getExpectedDimensions(): number;
  embedText(text: string, taskType: EmbeddingTaskType): Promise<EmbeddingResult>;
}

export interface IEmbeddingCache {
  get(hashKey: string): Promise<number[] | null>;
  set(hashKey: string, vector: number[], ttlSeconds: number): Promise<void>;
}

export interface IMemoryCache {
  getRecent(userId: string): Promise<MemoryItem[] | null>;
  setRecent(userId: string, items: MemoryItem[], ttlSeconds: number): Promise<void>;
  invalidateUser(userId: string): Promise<void>;
}

export interface InsertMemoryRecordInput {
  id: string;
  userId: string;
  sourceConversationId?: string | null;
  memoryType: MemoryRecordType;
  category: MemoryCategory;
  content: string;
  contentHash: string;
  factKey?: string | null;
  embedding: number[] | null;
  confidenceScore: number;
  importanceScore: number;
  consentGranted: boolean;
  conflictStatus: MemoryConflictStatus;
  conflictsWithId?: string | null;
  isEpisodic: boolean;
  expiresAt?: Date | null;
  metadata?: Record<string, unknown>;
}

export interface PatchMemoryRecordInput {
  content?: string;
  contentHash?: string;
  category?: MemoryCategory;
  factKey?: string | null;
  embedding?: number[] | null;
  confidenceScore?: number;
  importanceScore?: number;
  conflictStatus?: MemoryConflictStatus;
  conflictsWithId?: string | null;
  expiresAt?: Date | null;
}

export interface SemanticSearchMatch {
  record: StoredMemoryRecord;
  similarityScore: number;
}

export interface IMemoryStore {
  insert(input: InsertMemoryRecordInput): Promise<StoredMemoryRecord>;
  getById(memoryId: string): Promise<StoredMemoryRecord | null>;
  findByContentHash(userId: string, contentHash: string): Promise<StoredMemoryRecord | null>;
  findByFactKey(userId: string, factKey: string): Promise<StoredMemoryRecord[]>;
  listByUser(params: {
    userId: string;
    category?: MemoryCategory;
    episodicOnly?: boolean;
    includeConflicting?: boolean;
    page: number;
    limit: number;
  }): Promise<{ items: StoredMemoryRecord[]; total: number }>;
  listAllActiveByUser(userId: string): Promise<StoredMemoryRecord[]>;
  update(memoryId: string, userId: string, patch: PatchMemoryRecordInput): Promise<StoredMemoryRecord | null>;
  deleteById(memoryId: string, userId: string): Promise<boolean>;
  deleteAllByUser(userId: string): Promise<number>;
  searchByVector(params: {
    userId: string;
    queryVector: number[];
    topK: number;
    minSimilarity: number;
    minConfidence: number;
    category?: MemoryCategory;
  }): Promise<SemanticSearchMatch[]>;
  searchFallbackLexical(params: {
    userId: string;
    query: string;
    topK: number;
    minConfidence: number;
    category?: MemoryCategory;
  }): Promise<SemanticSearchMatch[]>;
  recordAccess(memoryIds: string[], userId: string): Promise<void>;
  deleteExpired(): Promise<number>;
  getConsent(userId: string): Promise<MemoryConsentPreferences | null>;
  upsertConsent(params: {
    userId: string;
    memoryEnabled: boolean;
    explicitConsentGranted: boolean;
    retentionDays: number;
    allowEpisodicSummaries: boolean;
    now: Date;
  }): Promise<MemoryConsentPreferences>;
}

export interface IMemoryJobStore {
  enqueue(params: {
    id: string;
    dedupeKey: string;
    jobType: MemoryJobType;
    userId: string;
    conversationId?: string | null;
    maxAttempts: number;
  }): Promise<{ record: MemoryJobRecord; deduplicated: boolean }>;
  updateStatus(
    jobId: string,
    patch: { status: MemoryJobStatus; attempts?: number; lastError?: string | null; completedAt?: Date | null },
  ): Promise<MemoryJobRecord | null>;
  getById(jobId: string): Promise<MemoryJobRecord | null>;
  listByUser(userId: string, limit?: number): Promise<MemoryJobRecord[]>;
}

export interface ExtractedMemoryCandidate {
  content: string;
  category: MemoryCategory;
  memoryType: MemoryRecordType;
  factKey: string | null;
  confidenceScore: number;
  importanceScore: number;
  sourceConversationId: string | null;
}
