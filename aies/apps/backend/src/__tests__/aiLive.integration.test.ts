import { describe, expect, it } from 'vitest';
import { GoogleGenAiClient } from '../ai/geminiClient.js';

const hasLiveConfig =
  process.env.RUN_LIVE_GEMINI_TESTS === 'true' &&
  typeof process.env.GEMINI_API_KEY === 'string' &&
  process.env.GEMINI_API_KEY.trim().length > 0;

describe('Live Gemini Developer API integration (opt-in)', () => {
  it.runIf(hasLiveConfig)(
    'executes a real request against the Gemini Developer API and returns actual usageMetadata',
    async () => {
      const client = new GoogleGenAiClient({
        apiKey: process.env.GEMINI_API_KEY ?? '',
      });
      const model = process.env.GEMINI_DEFAULT_MODEL ?? 'gemini-3.8-flash';

      const result = await client.generateContent({
        model,
        prompt: 'Reply with exactly the word: READY',
        systemInstruction: 'Follow the instruction literally.',
        temperature: 0,
        maxOutputTokens: 32,
        timeoutMs: 8000,
      });

      expect(result.text.toUpperCase()).toContain('READY');
      expect(result.usageMetadata?.totalTokenCount).toBeGreaterThan(0);
    },
    15_000,
  );
});
