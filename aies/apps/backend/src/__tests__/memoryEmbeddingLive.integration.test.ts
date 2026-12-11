import { describe, expect, it } from 'vitest';
import { GoogleGenAiEmbeddingClient } from '../memory/embeddingClient.js';

const hasLiveConfig =
  process.env.RUN_LIVE_GEMINI_TESTS === 'true' &&
  typeof process.env.GEMINI_API_KEY === 'string' &&
  process.env.GEMINI_API_KEY.trim().length > 0;

describe('Live Gemini Developer API Embedding integration (opt-in)', () => {
  it.runIf(hasLiveConfig)(
    'generates a real 768-dimensional embedding via gemini-embedding-001',
    async () => {
      const client = new GoogleGenAiEmbeddingClient({
        apiKey: process.env.GEMINI_API_KEY ?? '',
        model: process.env.GEMINI_EMBEDDING_MODEL ?? 'gemini-embedding-001',
        expectedDimensions: 768,
        timeoutMs: 8000,
        cacheTtlSeconds: 60,
      });

      const result = await client.embedText(
        'AIES Alexa Intelligence and Enhancement System semantic memory test.',
        'RETRIEVAL_DOCUMENT',
      );

      expect(result.dimensions).toBe(768);
      expect(result.values).toHaveLength(768);
      expect(result.cached).toBe(false);
    },
    15_000,
  );
});
