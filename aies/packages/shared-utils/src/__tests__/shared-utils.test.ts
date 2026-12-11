import { describe, expect, it } from 'vitest';
import {
  chunkTextForVoice,
  estimateGeminiCostUsd,
  redactSecrets,
  stripMarkdownForVoice,
  validateAlexaSsml,
  wrapPlainTextAsSsml,
} from '../index.js';

describe('@aies/shared-utils', () => {
  describe('SSML utilities', () => {
    it('strips markdown syntax and URLs for natural speech', () => {
      const input =
        '## Heading\nHere is **bold** text and [a link](https://example.com) with `inline` code.';
      const cleaned = stripMarkdownForVoice(input);
      expect(cleaned).not.toContain('##');
      expect(cleaned).not.toContain('**');
      expect(cleaned).not.toContain('https://');
      expect(cleaned).toContain('bold');
      expect(cleaned).toContain('a link');
    });

    it('wraps and escapes plain text into valid Alexa SSML', () => {
      const ssml = wrapPlainTextAsSsml('R&D costs < $5 & > $1.');
      expect(ssml).toBe('<speak>R&amp;D costs &lt; $5 &amp; &gt; $1.</speak>');
      expect(validateAlexaSsml(ssml).valid).toBe(true);
    });

    it('rejects unsupported SSML tags and unclosed tags', () => {
      const invalidTag = validateAlexaSsml('<speak><script>alert(1)</script></speak>');
      expect(invalidTag.valid).toBe(false);
      expect(invalidTag.errors.some((e) => e.includes('Unsupported SSML tag'))).toBe(true);

      const unclosed = validateAlexaSsml('<speak><emphasis level="strong">Hi</speak>');
      expect(unclosed.valid).toBe(false);
    });

    it('accepts valid Alexa SSML with breaks, emphasis, and lang', () => {
      const validSsml =
        '<speak>Hello! <break time="300ms"/> <emphasis level="moderate">Welcome</emphasis> to <lang xml:lang="hi-IN">नमस्ते</lang>.</speak>';
      const result = validateAlexaSsml(validSsml);
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
    });

    it('splits long text into sentence-boundary chunks', () => {
      const longText = Array.from(
        { length: 20 },
        (_, i) => `Sentence number ${i + 1} explains an important detail about voice engineering.`,
      ).join(' ');
      const chunks = chunkTextForVoice(longText, 40);
      expect(chunks.length).toBeGreaterThan(2);
      expect(chunks.every((c) => c.endsWith('.'))).toBe(true);
    });
  });

  describe('Cost estimation', () => {
    it('calculates USD cost accurately for configured Gemini models', () => {
      const cost = estimateGeminiCostUsd('gemini-3.8-flash', 1_000_000, 1_000_000);
      expect(cost).toBe(4.5);
    });

    it('handles zero or negative tokens gracefully', () => {
      expect(estimateGeminiCostUsd('gemini-3.1-flash-lite', -100, 0)).toBe(0);
    });
  });

  describe('Secret redaction', () => {
    it('redacts nested secrets while preserving non-sensitive fields', () => {
      const payload = {
        user: 'alice',
        apiKey: 'AIzaSySecret',
        nested: {
          authorization: 'Bearer abc',
          dbPassword: 'hidden',
          model: 'gemini-3.8-flash',
        },
      };
      const sanitized = redactSecrets(payload);
      expect(sanitized.user).toBe('alice');
      expect(sanitized.apiKey).toBe('[REDACTED]');
      expect(sanitized.nested.authorization).toBe('[REDACTED]');
      expect(sanitized.nested.dbPassword).toBe('[REDACTED]');
      expect(sanitized.nested.model).toBe('gemini-3.8-flash');
    });
  });
});
