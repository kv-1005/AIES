import crypto from 'node:crypto';
import type { MemoryCategory, MemoryItem } from '@aies/shared-types';
import {
  computeMemoryContentHash,
  type MemoryLifecycleManager,
} from './memoryLifecycleManager.js';
import type { SemanticMemoryEngine } from './semanticMemoryEngine.js';
import type { SensitiveDataFilter } from './sensitiveDataFilter.js';
import { toPublicMemoryItem, type IMemoryStore } from './types.js';

export interface CreateEpisodicSummaryInput {
  userId: string;
  conversationId: string;
  summaryText: string;
  category?: MemoryCategory;
  importanceScore?: number;
  retentionDays?: number;
}

/**
 * Manages episodic memories: meaningful summaries of project discussions,
 * decisions, recurring objectives, and milestones linked to source conversations.
 */
export class EpisodicMemoryManager {
  constructor(
    private readonly store: IMemoryStore,
    private readonly semanticEngine: SemanticMemoryEngine,
    private readonly lifecycle: MemoryLifecycleManager,
    private readonly sensitiveFilter: SensitiveDataFilter,
  ) {}

  public async storeEpisode(input: CreateEpisodicSummaryInput): Promise<MemoryItem | null> {
    const text = input.summaryText.trim();
    if (text.length < 12) return null;

    if (this.sensitiveFilter.inspect(text).isSensitive) {
      return null;
    }

    const contentHash = computeMemoryContentHash(text);
    const embedding = await this.semanticEngine.embedDocumentIfAvailable(text);

    const check = await this.lifecycle.checkDuplicateAndConflict({
      userId: input.userId,
      content: text,
      contentHash,
      embedding,
    });

    if (check.duplicateOf) {
      return toPublicMemoryItem(check.duplicateOf);
    }

    const inserted = await this.store.insert({
      id: crypto.randomUUID(),
      userId: input.userId,
      sourceConversationId: input.conversationId,
      memoryType: 'episode',
      category: input.category ?? 'PROJECT',
      content: text,
      contentHash,
      factKey: null,
      embedding,
      confidenceScore: 0.85,
      importanceScore: input.importanceScore ?? 0.78,
      consentGranted: true,
      conflictStatus: 'none',
      isEpisodic: true,
      expiresAt: this.lifecycle.computeExpirationDate(input.retentionDays),
      metadata: { episodic: true },
    });

    return toPublicMemoryItem(inserted);
  }
}
