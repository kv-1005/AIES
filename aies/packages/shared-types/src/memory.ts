export type MemoryCategory =
  | 'PERSONAL_PREFERENCE'
  | 'USER_PROFILE'
  | 'EDUCATION'
  | 'PROFESSIONAL_INTEREST'
  | 'PROJECT'
  | 'COMMUNICATION_PREFERENCE'
  | 'RECURRING_ACTIVITY'
  | 'IMPORTANT_EVENT';

export type MemoryRecordType = 'preference' | 'fact' | 'summary' | 'episode';

export type MemoryConflictStatus = 'none' | 'conflicting' | 'superseded' | 'confirmed';

export type MemoryJobType = 'summarize_conversation' | 'extract_memories' | 'cleanup_expired';

export type MemoryJobStatus = 'queued' | 'processing' | 'completed' | 'failed';

/**
 * Public API representation of a stored memory.
 * Deliberately excludes raw embedding vectors and internal content hashes.
 */
export interface MemoryItem {
  id: string;
  userId: string;
  sourceConversationId: string | null;
  memoryType: MemoryRecordType;
  category: MemoryCategory;
  content: string;
  factKey: string | null;
  confidenceScore: number;
  importanceScore: number;
  conflictStatus: MemoryConflictStatus;
  conflictsWithId: string | null;
  isEpisodic: boolean;
  accessCount: number;
  lastAccessedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemorySearchResult {
  memory: MemoryItem;
  similarityScore: number;
  retrievalMode: 'semantic' | 'fallback_lexical';
}

export interface MemoryConsentPreferences {
  userId: string;
  memoryEnabled: boolean;
  explicitConsentGranted: boolean;
  consentGrantedAt: string | null;
  consentWithdrawnAt: string | null;
  retentionDays: number;
  allowEpisodicSummaries: boolean;
  updatedAt: string;
}

export interface MemoryExportPayload {
  exportedAt: string;
  userId: string;
  consent: MemoryConsentPreferences;
  totalMemories: number;
  memories: MemoryItem[];
}

export interface MemoryJobRecord {
  id: string;
  dedupeKey: string;
  jobType: MemoryJobType;
  userId: string;
  conversationId: string | null;
  status: MemoryJobStatus;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CreateMemoryResponse {
  memory: MemoryItem;
  duplicateDetected: boolean;
  conflictDetected: boolean;
  conflictingMemoryId: string | null;
}
