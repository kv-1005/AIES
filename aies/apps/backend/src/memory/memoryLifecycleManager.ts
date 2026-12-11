import crypto from 'node:crypto';
import type { MemoryConflictStatus } from '@aies/shared-types';
import type { IMemoryStore, StoredMemoryRecord } from './types.js';

export interface LifecycleConfig {
  duplicateThreshold: number;
  defaultRetentionDays: number;
  now?: () => number;
}

export interface DuplicateAndConflictCheck {
  duplicateOf: StoredMemoryRecord | null;
  conflictingMemory: StoredMemoryRecord | null;
  conflictStatus: MemoryConflictStatus;
}

export function normalizeMemoryText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function computeMemoryContentHash(text: string): string {
  return crypto.createHash('sha256').update(normalizeMemoryText(text), 'utf8').digest('hex');
}

/**
 * Manages memory lifecycle: deduplication, conflict detection (never silently
 * overwriting important facts), retention expiration, access tracking, and cleanup.
 */
export class MemoryLifecycleManager {
  private readonly now: () => number;

  constructor(
    private readonly store: IMemoryStore,
    private readonly config: LifecycleConfig,
  ) {
    this.now = config.now ?? (() => Date.now());
  }

  public computeExpirationDate(retentionDays?: number): Date {
    const days = retentionDays ?? this.config.defaultRetentionDays;
    return new Date(this.now() + days * 86_400_000);
  }

  public async checkDuplicateAndConflict(params: {
    userId: string;
    content: string;
    contentHash: string;
    factKey?: string | null;
    embedding: number[] | null;
    confirmOverwriteConflict?: boolean;
  }): Promise<DuplicateAndConflictCheck> {
    // 1. Exact normalized content hash deduplication
    const exactMatch = await this.store.findByContentHash(params.userId, params.contentHash);
    if (exactMatch) {
      return {
        duplicateOf: exactMatch,
        conflictingMemory: null,
        conflictStatus: exactMatch.conflictStatus,
      };
    }

    // 2. High-similarity semantic duplicate check (when embedding is available)
    if (params.embedding) {
      const nearDuplicates = await this.store.searchByVector({
        userId: params.userId,
        queryVector: params.embedding,
        topK: 1,
        minSimilarity: this.config.duplicateThreshold,
        minConfidence: 0,
      });
      if (nearDuplicates[0]) {
        return {
          duplicateOf: nearDuplicates[0].record,
          conflictingMemory: null,
          conflictStatus: nearDuplicates[0].record.conflictStatus,
        };
      }
    }

    // 3. Conflict detection by semantic factKey
    if (params.factKey) {
      const sameKeyRecords = await this.store.findByFactKey(params.userId, params.factKey);
      const activePrior = sameKeyRecords.find(
        (r) =>
          r.conflictStatus !== 'superseded' &&
          normalizeMemoryText(r.content) !== normalizeMemoryText(params.content),
      );

      if (activePrior) {
        if (params.confirmOverwriteConflict) {
          await this.store.update(activePrior.id, params.userId, {
            conflictStatus: 'superseded',
          });
          return {
            duplicateOf: null,
            conflictingMemory: activePrior,
            conflictStatus: 'confirmed',
          };
        }

        // Preserve both memories with explicit conflict status rather than silently overwriting
        await this.store.update(activePrior.id, params.userId, {
          conflictStatus: 'conflicting',
        });
        return {
          duplicateOf: null,
          conflictingMemory: activePrior,
          conflictStatus: 'conflicting',
        };
      }
    }

    return {
      duplicateOf: null,
      conflictingMemory: null,
      conflictStatus: 'none',
    };
  }

  public async trackAccess(memoryIds: string[], userId: string): Promise<void> {
    await this.store.recordAccess(memoryIds, userId);
  }

  public async cleanupExpiredMemories(): Promise<number> {
    return this.store.deleteExpired();
  }
}
