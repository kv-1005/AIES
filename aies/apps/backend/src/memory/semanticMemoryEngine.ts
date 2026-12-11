import type { MemoryCategory, MemorySearchResult } from '@aies/shared-types';
import type { Logger } from 'pino';
import type { MemoryLifecycleManager } from './memoryLifecycleManager.js';
import {
  toPublicMemoryItem,
  type IEmbeddingClient,
  type IMemoryStore,
} from './types.js';

export interface SemanticMemoryConfig {
  similarityThreshold: number;
  minConfidence: number;
  defaultTopK: number;
}

export interface SemanticRetrievalInput {
  userId: string;
  query: string;
  topK?: number;
  category?: MemoryCategory;
  minSimilarity?: number;
}

/**
 * Executes the semantic retrieval pipeline:
 * Query -> 768-dim Embedding -> pgvector Cosine Search (user-scoped) ->
 * Confidence & Similarity Thresholds -> Deduplication -> Access Tracking.
 * Degrades cleanly to lexical fallback if the embedding API is unavailable.
 */
export class SemanticMemoryEngine {
  constructor(
    private readonly embeddingClient: IEmbeddingClient,
    private readonly store: IMemoryStore,
    private readonly lifecycle: MemoryLifecycleManager,
    private readonly logger: Logger,
    private readonly config: SemanticMemoryConfig,
  ) {}

  public async embedDocumentIfAvailable(text: string): Promise<number[] | null> {
    if (!this.embeddingClient.isConfigured()) {
      return null;
    }
    try {
      const result = await this.embeddingClient.embedText(text, 'RETRIEVAL_DOCUMENT');
      return result.values;
    } catch (err) {
      this.logger.warn(
        { errorCode: err instanceof Error ? err.name : 'embedding_error' },
        'Document embedding generation failed; storing memory without vector',
      );
      return null;
    }
  }

  public async retrieve(input: SemanticRetrievalInput): Promise<MemorySearchResult[]> {
    const query = input.query.trim();
    if (!query) return [];

    const topK = Math.min(Math.max(1, input.topK ?? this.config.defaultTopK), 20);
    const minSimilarity = input.minSimilarity ?? this.config.similarityThreshold;

    let results: MemorySearchResult[] = [];

    if (this.embeddingClient.isConfigured()) {
      try {
        const queryEmbedding = await this.embeddingClient.embedText(query, 'RETRIEVAL_QUERY');
        const matches = await this.store.searchByVector({
          userId: input.userId,
          queryVector: queryEmbedding.values,
          topK: topK * 2, // fetch slightly more before dedup/ranking
          minSimilarity,
          minConfidence: this.config.minConfidence,
          category: input.category,
        });

        results = matches
          // Defense-in-depth user ownership filter in application layer
          .filter((m) => m.record.userId === input.userId)
          .filter((m) => m.record.conflictStatus !== 'superseded')
          .map((m) => ({
            memory: toPublicMemoryItem(m.record),
            similarityScore: m.similarityScore,
            retrievalMode: 'semantic' as const,
          }));
      } catch (err) {
        this.logger.warn(
          { errorName: err instanceof Error ? err.name : 'embedding_failure' },
          'Semantic embedding search failed; degrading to lexical fallback retrieval',
        );
        results = await this.fallbackSearch(input, topK);
      }
    } else {
      results = await this.fallbackSearch(input, topK);
    }

    // Deduplicate by normalized content & rank by blended relevance + importance
    const deduped: MemorySearchResult[] = [];
    const seenNormalized = new Set<string>();

    const ranked = results.sort((a, b) => {
      const scoreA = a.similarityScore * 0.75 + a.memory.importanceScore * 0.15 + a.memory.confidenceScore * 0.1;
      const scoreB = b.similarityScore * 0.75 + b.memory.importanceScore * 0.15 + b.memory.confidenceScore * 0.1;
      return scoreB - scoreA;
    });

    for (const item of ranked) {
      const norm = item.memory.content.toLowerCase().replace(/\s+/g, ' ').trim();
      if (seenNormalized.has(norm)) continue;
      seenNormalized.add(norm);
      deduped.push(item);
      if (deduped.length >= topK) break;
    }

    if (deduped.length > 0) {
      void this.lifecycle
        .trackAccess(
          deduped.map((d) => d.memory.id),
          input.userId,
        )
        .catch(() => {});
    }

    return deduped;
  }

  private async fallbackSearch(
    input: SemanticRetrievalInput,
    topK: number,
  ): Promise<MemorySearchResult[]> {
    const matches = await this.store.searchFallbackLexical({
      userId: input.userId,
      query: input.query,
      topK,
      minConfidence: this.config.minConfidence,
      category: input.category,
    });

    return matches
      .filter((m) => m.record.userId === input.userId)
      .filter((m) => m.record.conflictStatus !== 'superseded')
      .map((m) => ({
        memory: toPublicMemoryItem(m.record),
        similarityScore: m.similarityScore,
        retrievalMode: 'fallback_lexical' as const,
      }));
  }
}
