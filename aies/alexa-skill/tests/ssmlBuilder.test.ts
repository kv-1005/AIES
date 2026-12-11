import { describe, expect, it } from 'vitest';
import { buildAlexaSsml } from '../services/ssmlBuilder.js';

describe('Alexa SSML Response Builder', () => {
  it('escapes XML entities, strips Markdown, and produces valid SSML', () => {
    const out = buildAlexaSsml({
      text: '**Breaking**: R&D costs < $5 & > $1! See https://example.com',
      locale: 'en-IN',
    });
    expect(out.valid).toBe(true);
    expect(out.ssml).toBe('<speak>Breaking: R&amp;D costs &lt; $5 &amp; &gt; $1! See</speak>');
  });

  it('rejects unvalidated raw Gemini SSML containing disallowed tags and falls back safely', () => {
    const out = buildAlexaSsml({
      text: 'Safe plain text answer.',
      preValidatedSsml: '<speak><script>alert("xss")</script>Bad</speak>',
    });
    expect(out.valid).toBe(true);
    expect(out.ssml).not.toContain('<script>');
    expect(out.ssml).toBe('<speak>Safe plain text answer.</speak>');
  });

  it('wraps Hindi Devanagari text in <lang xml:lang="hi-IN"> when device locale is en-IN', () => {
    const out = buildAlexaSsml({
      text: 'नमस्ते दुनिया',
      locale: 'en-IN',
    });
    expect(out.valid).toBe(true);
    expect(out.ssml).toContain('<lang xml:lang="hi-IN">नमस्ते दुनिया</lang>');
  });
});
