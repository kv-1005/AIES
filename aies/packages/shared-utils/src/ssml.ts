/**
 * Utilities for sanitizing, validating, and chunking voice responses
 * into Alexa-compatible SSML within Alexa's 8,000-character limit.
 */

export const ALEXA_MAX_SSML_LENGTH = 8000;

const ALLOWED_SSML_TAGS = new Set([
  'speak',
  'p',
  's',
  'break',
  'emphasis',
  'say-as',
  'prosody',
  'phoneme',
  'sub',
  'lang',
  'w',
  'amazon:effect',
  'amazon:emotion',
]);

export function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Strips Markdown formatting and URLs so spoken responses sound natural.
 */
export function stripMarkdownForVoice(text: string): string {
  return text
    // Remove fenced code blocks
    .replace(/```[\s\S]*?```/g, ' (code snippet omitted for voice) ')
    // Inline code -> keep content
    .replace(/`([^`]+)`/g, '$1')
    // Markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
    // Bare URLs
    .replace(/https?:\/\/\S+/g, '')
    // Headings
    .replace(/^#{1,6}\s+/gm, '')
    // Bold & italics
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    // Bullet points -> natural sentence separation
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    // Collapse whitespace
    .replace(/\r\n/g, '\n')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export interface SsmlValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validates that an SSML document starts/ends with <speak>, stays under Alexa's
 * 8,000-character cap, and uses only Alexa-supported SSML tags.
 */
export function validateAlexaSsml(ssml: string): SsmlValidationResult {
  const errors: string[] = [];
  const trimmed = ssml.trim();

  if (!trimmed.startsWith('<speak>') || !trimmed.endsWith('</speak>')) {
    errors.push('SSML must be wrapped in <speak>...</speak> tags.');
  }

  if (trimmed.length > ALEXA_MAX_SSML_LENGTH) {
    errors.push(
      `SSML exceeds Alexa maximum length of ${ALEXA_MAX_SSML_LENGTH} characters (got ${trimmed.length}).`,
    );
  }

  const tagPattern = /<\/?([a-zA-Z0-9:_-]+)(?:\s[^>]*)?\/?>/g;
  const stack: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = tagPattern.exec(trimmed)) !== null) {
    const fullTag = match[0];
    const tagName = match[1]?.toLowerCase() ?? '';
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = fullTag.endsWith('/>');

    if (!ALLOWED_SSML_TAGS.has(tagName)) {
      errors.push(`Unsupported SSML tag: <${tagName}>`);
      continue;
    }

    if (isSelfClosing) {
      continue;
    }

    if (isClosing) {
      const top = stack.pop();
      if (top !== tagName) {
        errors.push(`Mismatched closing tag </${tagName}> (expected </${top ?? 'none'}>).`);
      }
    } else {
      stack.push(tagName);
    }
  }

  if (stack.length > 0) {
    errors.push(`Unclosed SSML tags: ${stack.join(', ')}`);
  }

  return { valid: errors.length === 0, errors };
}

export function wrapPlainTextAsSsml(text: string): string {
  const cleaned = stripMarkdownForVoice(text);
  const escaped = escapeXml(cleaned);
  return `<speak>${escaped}</speak>`;
}

/**
 * Splits long text into sentence-boundary chunks for Alexa voice continuation.
 */
export function chunkTextForVoice(text: string, maxWordsPerChunk = 120): string[] {
  const cleaned = stripMarkdownForVoice(text);
  if (!cleaned) return [];

  const sentences = cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [cleaned];
  const chunks: string[] = [];
  let current = '';
  let currentWords = 0;

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;
    const words = sentence.split(/\s+/).length;

    if (currentWords > 0 && currentWords + words > maxWordsPerChunk) {
      chunks.push(current.trim());
      current = sentence;
      currentWords = words;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
      currentWords += words;
    }
  }

  if (current.trim()) {
    chunks.push(current.trim());
  }

  return chunks;
}
