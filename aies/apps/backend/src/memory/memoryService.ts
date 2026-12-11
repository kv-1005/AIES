import crypto from 'node:crypto';
import type {
  AiChannel,
  CreateMemoryResponse,
  MemoryCategory,
  MemoryConsentPreferences,
  MemoryExportPayload,
  MemoryItem,
  MemorySearchResult,
} from '@aies/shared-types';
import type { Logger } from 'pino';
import { estimateTokenCount } from '../conversation/types.js';
import { AppError } from '../middleware/errorHandler.js';
import type { AsyncSummarizationWorker } from './asyncSummarizationWorker.js';
import type { MemoryExtractionEngine } from './memoryExtractionEngine.js';
import {
  computeMemoryContentHash,
  type MemoryLifecycleManager,
} from './memoryLifecycleManager.js';
import type { ValidatedCreateMemory, ValidatedUpdateConsent, ValidatedUpdateMemory } from './schemas.js';
import type { SemanticMemoryEngine } from './semanticMemoryEngine.js';
import type { SensitiveDataFilter } from './sensitiveDataFilter.js';
import {
  toPublicMemoryItem,
  type IMemoryCache,
  type IMemoryStore,
} from './types.js';

export interface MemoryServiceConfig {
  cacheTtlSeconds: number;
  defaultRetentionDays: number;
  voiceContextTokenBudget: number;
  webContextTokenBudget: number;
  summaryTriggerTurns: number;
  now?: () => number;
}

export interface MemoryServiceDeps {
  config: MemoryServiceConfig;
  store: IMemoryStore;
  cache: IMemoryCache;
  sensitiveFilter: SensitiveDataFilter;
  extractionEngine: MemoryExtractionEngine;
  semanticEngine: SemanticMemoryEngine;
  lifecycle: MemoryLifecycleManager;
  summarizationWorker?: AsyncSummarizationWorker;
  logger: Logger;
}

export interface ContextMemorySelection {
  memories: MemorySearchResult[];
  formattedBlock: string | null;
  estimatedTokens: number;
}

/**
 * Orchestrates user-owned long-term, semantic, and episodic memories with
 * explicit consent enforcement, sensitive-data screening, Redis caching,
 * lifecycle deduplication/conflict tracking, and non-blocking post-turn extraction.
 */
export class MemoryService {
  private readonly now: () => number;
  private readonly pendingPostTurnTasks = new Set<Promise<void>>();

  constructor(private readonly deps: MemoryServiceDeps) {
    this.now = deps.config.now ?? (() => Date.now());
  }

  public async getConsent(userId: string): Promise<MemoryConsentPreferences> {
    const existing = await this.deps.store.getConsent(userId);
    if (existing) return existing;

    return {
      userId,
      memoryEnabled: false,
      explicitConsentGranted: false,
      consentGrantedAt: null,
      consentWithdrawnAt: null,
      retentionDays: this.deps.config.defaultRetentionDays,
      allowEpisodicSummaries: true,
      updatedAt: new Date(this.now()).toISOString(),
    };
  }

  public async updateConsent(
    userId: string,
    input: ValidatedUpdateConsent,
  ): Promise<{ consent: MemoryConsentPreferences; deletedMemoriesCount: number }> {
    const current = await this.getConsent(userId);
    // Memory collection cannot remain enabled if explicit consent is withdrawn
    const effectiveEnabled = input.explicitConsentGranted ? input.memoryEnabled : false;

    const consent = await this.deps.store.upsertConsent({
      userId,
      memoryEnabled: effectiveEnabled,
      explicitConsentGranted: input.explicitConsentGranted,
      retentionDays: input.retentionDays ?? current.retentionDays,
      allowEpisodicSummaries: input.allowEpisodicSummaries ?? current.allowEpisodicSummaries,
      now: new Date(this.now()),
    });

    let deletedMemoriesCount = 0;
    if (!input.explicitConsentGranted && input.deleteExistingOnWithdraw) {
      deletedMemoriesCount = await this.deps.store.deleteAllByUser(userId);
    }

    await this.deps.cache.invalidateUser(userId).catch(() => {});

    this.deps.logger.info(
      {
        memoryEnabled: consent.memoryEnabled,
        explicitConsentGranted: consent.explicitConsentGranted,
        deletedMemoriesCount,
      },
      'Updated user memory consent preferences',
    );

    return { consent, deletedMemoriesCount };
  }

  private async assertConsentForPersistence(userId: string): Promise<MemoryConsentPreferences> {
    const consent = await this.getConsent(userId);
    if (!consent.explicitConsentGranted || !consent.memoryEnabled) {
      throw new AppError(
        403,
        'MEMORY_CONSENT_REQUIRED',
        'Explicit user consent and enabled memory collection are required before storing persistent memories',
      );
    }
    return consent;
  }

  public async createMemory(
    userId: string,
    input: ValidatedCreateMemory,
  ): Promise<CreateMemoryResponse> {
    const consent = await this.assertConsentForPersistence(userId);

    const sensitive = this.deps.sensitiveFilter.inspect(input.content);
    if (sensitive.isSensitive) {
      throw new AppError(
        422,
        'SENSITIVE_MEMORY_REJECTED',
        'Memory content appears to contain secrets, credentials, or sensitive identifiers and cannot be stored',
      );
    }

    const contentHash = computeMemoryContentHash(input.content);
    const embedding = await this.deps.semanticEngine.embedDocumentIfAvailable(input.content);

    const lifecycleCheck = await this.deps.lifecycle.checkDuplicateAndConflict({
      userId,
      content: input.content,
      contentHash,
      factKey: input.factKey ?? null,
      embedding,
      confirmOverwriteConflict: input.confirmOverwriteConflict,
    });

    if (lifecycleCheck.duplicateOf) {
      return {
        memory: toPublicMemoryItem(lifecycleCheck.duplicateOf),
        duplicateDetected: true,
        conflictDetected: false,
        conflictingMemoryId: null,
      };
    }

    const inserted = await this.deps.store.insert({
      id: crypto.randomUUID(),
      userId,
      sourceConversationId: input.sourceConversationId ?? null,
      memoryType: input.isEpisodic ? 'episode' : input.memoryType,
      category: input.category,
      content: input.content,
      contentHash,
      factKey: input.factKey ?? null,
      embedding,
      confidenceScore: input.confidenceScore,
      importanceScore: input.importanceScore,
      consentGranted: true,
      conflictStatus: lifecycleCheck.conflictStatus,
      conflictsWithId: lifecycleCheck.conflictingMemory?.id ?? null,
      isEpisodic: input.isEpisodic,
      expiresAt: this.deps.lifecycle.computeExpirationDate(
        input.retentionDays ?? consent.retentionDays,
      ),
    });

    await this.deps.cache.invalidateUser(userId).catch(() => {});

    return {
      memory: toPublicMemoryItem(inserted),
      duplicateDetected: false,
      conflictDetected: lifecycleCheck.conflictingMemory !== null,
      conflictingMemoryId: lifecycleCheck.conflictingMemory?.id ?? null,
    };
  }

  public async getMemory(memoryId: string, userId: string): Promise<MemoryItem> {
    const found = await this.deps.store.getById(memoryId);
    if (!found) {
      throw new AppError(404, 'MEMORY_NOT_FOUND', 'Memory record not found');
    }
    if (found.userId !== userId) {
      throw new AppError(403, 'FORBIDDEN_MEMORY_ACCESS', 'You do not have access to this memory');
    }
    return toPublicMemoryItem(found);
  }

  public async listMemories(params: {
    userId: string;
    category?: MemoryCategory;
    episodicOnly?: boolean;
    includeConflicting?: boolean;
    page: number;
    limit: number;
  }): Promise<{ items: MemoryItem[]; total: number }> {
    // Use Redis recent cache for default page-1 unfiltered list
    const isDefaultFirstPage =
      params.page === 1 &&
      !params.category &&
      !params.episodicOnly &&
      params.includeConflicting !== false;

    if (isDefaultFirstPage) {
      const cached = await this.deps.cache.getRecent(params.userId).catch(() => null);
      if (cached && cached.length <= params.limit) {
        return { items: cached, total: cached.length };
      }
    }

    const res = await this.deps.store.listByUser(params);
    const items = res.items.map(toPublicMemoryItem);

    if (isDefaultFirstPage && res.total <= params.limit) {
      void this.deps.cache
        .setRecent(params.userId, items, this.deps.config.cacheTtlSeconds)
        .catch(() => {});
    }

    return { items, total: res.total };
  }

  public async searchMemories(params: {
    userId: string;
    query: string;
    topK?: number;
    category?: MemoryCategory;
    minSimilarity?: number;
  }): Promise<MemorySearchResult[]> {
    const consent = await this.getConsent(params.userId);
    if (!consent.explicitConsentGranted || !consent.memoryEnabled) {
      return [];
    }
    return this.deps.semanticEngine.retrieve(params);
  }

  public async updateMemory(
    memoryId: string,
    userId: string,
    input: ValidatedUpdateMemory,
  ): Promise<MemoryItem> {
    // Verify existence & strict ownership first
    await this.getMemory(memoryId, userId);

    let contentHash: string | undefined;
    let embedding: number[] | null | undefined;

    if (input.content !== undefined) {
      const sensitive = this.deps.sensitiveFilter.inspect(input.content);
      if (sensitive.isSensitive) {
        throw new AppError(
          422,
          'SENSITIVE_MEMORY_REJECTED',
          'Updated memory content appears to contain secrets or sensitive identifiers',
        );
      }
      contentHash = computeMemoryContentHash(input.content);
      embedding = await this.deps.semanticEngine.embedDocumentIfAvailable(input.content);
    }

    const updated = await this.deps.store.update(memoryId, userId, {
      content: input.content,
      contentHash,
      category: input.category,
      factKey: input.factKey,
      embedding,
      confidenceScore: input.confidenceScore,
      importanceScore: input.importanceScore,
      conflictStatus: input.conflictStatus,
      expiresAt:
        input.expiresAt !== undefined
          ? input.expiresAt
            ? new Date(input.expiresAt)
            : null
          : undefined,
    });

    if (!updated) {
      throw new AppError(404, 'MEMORY_NOT_FOUND', 'Memory record not found');
    }

    await this.deps.cache.invalidateUser(userId).catch(() => {});
    return toPublicMemoryItem(updated);
  }

  public async deleteMemory(memoryId: string, userId: string): Promise<void> {
    // Enforce strict 403 vs 404 ownership check
    await this.getMemory(memoryId, userId);
    await this.deps.store.deleteById(memoryId, userId);
    await this.deps.cache.invalidateUser(userId).catch(() => {});
  }

  public async clearAllMemories(userId: string): Promise<{ deletedCount: number }> {
    const deletedCount = await this.deps.store.deleteAllByUser(userId);
    await this.deps.cache.invalidateUser(userId).catch(() => {});
    return { deletedCount };
  }

  public async exportMemories(userId: string): Promise<MemoryExportPayload> {
    const [consent, records] = await Promise.all([
      this.getConsent(userId),
      this.deps.store.listAllActiveByUser(userId),
    ]);
    const memories = records.map(toPublicMemoryItem);
    return {
      exportedAt: new Date(this.now()).toISOString(),
      userId,
      consent,
      totalMemories: memories.length,
      memories,
    };
  }

  public async cleanupExpired(): Promise<number> {
    return this.deps.lifecycle.cleanupExpiredMemories();
  }

  /**
   * Retrieval hook invoked by ConversationService / ContextBuilder.
   * Respects consent, similarity & confidence thresholds, and channel token budgets.
   */
  public async retrieveRelevantForContext(params: {
    userId: string;
    query: string;
    channel: AiChannel;
  }): Promise<ContextMemorySelection> {
    const consent = await this.getConsent(params.userId);
    if (!consent.explicitConsentGranted || !consent.memoryEnabled) {
      return { memories: [], formattedBlock: null, estimatedTokens: 0 };
    }

    const matches = await this.deps.semanticEngine.retrieve({
      userId: params.userId,
      query: params.query,
    });

    if (matches.length === 0) {
      return { memories: [], formattedBlock: null, estimatedTokens: 0 };
    }

    const isVoice = params.channel === 'alexa' || params.channel === 'voice_lab';
    const tokenBudget = isVoice
      ? this.deps.config.voiceContextTokenBudget
      : this.deps.config.webContextTokenBudget;

    const selected: MemorySearchResult[] = [];
    const lines: string[] = [];
    let usedTokens = 0;

    for (const match of matches) {
      const conflictTag =
        match.memory.conflictStatus === 'conflicting' ? ' [CONFLICTING - verify with user]' : '';
      const line = `- [${match.memory.category}] ${match.memory.content}${conflictTag}`;
      const lineTokens = estimateTokenCount(line);

      if (usedTokens + lineTokens > tokenBudget) {
        break;
      }

      selected.push(match);
      lines.push(line);
      usedTokens += lineTokens;
    }

    return {
      memories: selected,
      formattedBlock: lines.length > 0 ? lines.join('\n') : null,
      estimatedTokens: usedTokens,
    };
  }

  /**
   * Schedules asynchronous, non-blocking post-turn memory extraction and
   * semantic conversation summarization without delaying Alexa or chat turns.
   */
  public schedulePostTurnProcessing(params: {
    userId: string;
    conversationId: string;
    userMessage: string;
    turnCount: number;
  }): void {
    const task = this.runPostTurnProcessing(params).catch((err) => {
      this.deps.logger.warn(
        { err: err instanceof Error ? err.name : 'post_turn_error', conversationId: params.conversationId },
        'Async post-turn memory processing failed non-fatally',
      );
    }).finally(() => {
      this.pendingPostTurnTasks.delete(task);
    });

    this.pendingPostTurnTasks.add(task);
  }

  public async drainBackgroundWork(): Promise<void> {
    await Promise.allSettled(Array.from(this.pendingPostTurnTasks));
    if (this.deps.summarizationWorker) {
      await this.deps.summarizationWorker.drain();
    }
  }

  private async runPostTurnProcessing(params: {
    userId: string;
    conversationId: string;
    userMessage: string;
    turnCount: number;
  }): Promise<void> {
    const consent = await this.getConsent(params.userId);
    if (!consent.explicitConsentGranted || !consent.memoryEnabled) {
      return;
    }

    // 1. Extract candidate memories from user message
    const candidates = this.deps.extractionEngine.extractCandidates({
      userMessage: params.userMessage,
      sourceConversationId: params.conversationId,
    });

    for (const candidate of candidates) {
      await this.createMemory(params.userId, {
        content: candidate.content,
        category: candidate.category,
        memoryType: candidate.memoryType,
        factKey: candidate.factKey ?? undefined,
        sourceConversationId: candidate.sourceConversationId ?? undefined,
        confidenceScore: candidate.confidenceScore,
        importanceScore: candidate.importanceScore,
        isEpisodic: false,
        confirmOverwriteConflict: false,
      });
    }

    // 2. Schedule async semantic summarization when conversation reaches trigger threshold
    if (
      this.deps.summarizationWorker &&
      params.turnCount > 0 &&
      params.turnCount % this.deps.config.summaryTriggerTurns === 0
    ) {
      await this.deps.summarizationWorker.scheduleSummarization({
        userId: params.userId,
        conversationId: params.conversationId,
        turnCount: params.turnCount,
        allowEpisodicSummaries: consent.allowEpisodicSummaries,
        retentionDays: consent.retentionDays,
      });
    }
  }
}
