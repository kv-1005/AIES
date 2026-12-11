import type { MemoryCategory, MemoryRecordType } from '@aies/shared-types';
import type { SensitiveDataFilter } from './sensitiveDataFilter.js';
import type { ExtractedMemoryCandidate } from './types.js';

interface ExtractionRule {
  category: MemoryCategory;
  memoryType: MemoryRecordType;
  factKey: string;
  confidence: number;
  importance: number;
  pattern: RegExp;
  format: (match: RegExpExecArray) => string;
}

const EXTRACTION_RULES: ExtractionRule[] = [
  {
    category: 'USER_PROFILE',
    memoryType: 'fact',
    factKey: 'user_name',
    confidence: 0.92,
    importance: 0.85,
    pattern: /\b(?:my\s+name\s+is|call\s+me)\s+([A-Za-z][A-Za-z\s'-]{1,40})/i,
    format: (m) => `User's preferred name is ${m[1]?.trim()}.`,
  },
  {
    category: 'USER_PROFILE',
    memoryType: 'fact',
    factKey: 'user_location',
    confidence: 0.88,
    importance: 0.75,
    pattern: /\b(?:i\s+live\s+in|i'?m\s+based\s+in|i\s+am\s+from)\s+([A-Za-z][A-Za-z\s,.-]{1,50})/i,
    format: (m) => `User lives in ${m[1]?.trim().replace(/[.,]+$/, '')}.`,
  },
  {
    category: 'EDUCATION',
    memoryType: 'fact',
    factKey: 'user_education',
    confidence: 0.87,
    importance: 0.78,
    pattern:
      /\b(?:i\s+am\s+studying|i'?m\s+studying|my\s+degree\s+is|i\s+graduated\s+in|i\s+study)\s+([^.!?]{3,90})/i,
    format: (m) => `User's education: ${m[1]?.trim()}.`,
  },
  {
    category: 'PROJECT',
    memoryType: 'fact',
    factKey: 'active_project',
    confidence: 0.86,
    importance: 0.85,
    pattern:
      /\b(?:i\s+am\s+building|i'?m\s+building|i\s+am\s+working\s+on\s+(?:a\s+)?project|my\s+project\s+is)\s+([^.!?]{4,120})/i,
    format: (m) => `User is working on project: ${m[1]?.trim()}.`,
  },
  {
    category: 'PROFESSIONAL_INTEREST',
    memoryType: 'fact',
    factKey: 'professional_role_or_interest',
    confidence: 0.84,
    importance: 0.78,
    pattern:
      /\b(?:i\s+work\s+as|i\s+am\s+a\s+(?:software|ai|ml|cloud|backend|frontend|full[\s-]?stack|data)\s+[a-z\s]{2,40}|i'?m\s+interested\s+in)\s+([^.!?]{3,100})/i,
    format: (m) => `User's professional background/interest: ${m[0]?.trim().replace(/[.,]+$/, '')}.`,
  },
  {
    category: 'COMMUNICATION_PREFERENCE',
    memoryType: 'preference',
    factKey: 'communication_style',
    confidence: 0.9,
    importance: 0.82,
    pattern:
      /\b(?:i\s+prefer\s+(?:concise|detailed|technical|short|voice[\s-]?friendly|brief)\s+(?:answers|responses|explanations)|always\s+(?:reply|respond|answer)\s+(?:in|with)\s+[^.!?]{3,60})/i,
    format: (m) => `User communication preference: ${m[0]?.trim().replace(/[.,]+$/, '')}.`,
  },
  {
    category: 'PERSONAL_PREFERENCE',
    memoryType: 'preference',
    factKey: 'personal_preference',
    confidence: 0.82,
    importance: 0.72,
    pattern:
      /\b(?:my\s+favorite\s+[a-z\s]{2,25}\s+is|i\s+prefer|i\s+really\s+like)\s+([^.!?]{2,80})/i,
    format: (m) => `User preference: ${m[0]?.trim().replace(/[.,]+$/, '')}.`,
  },
  {
    category: 'RECURRING_ACTIVITY',
    memoryType: 'fact',
    factKey: 'recurring_activity',
    confidence: 0.8,
    importance: 0.74,
    pattern:
      /\b(?:every\s+(?:morning|evening|day|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|weekly)\s+(?:i\s+)?([^.!?]{4,90})/i,
    format: (m) => `User recurring activity: ${m[0]?.trim().replace(/[.,]+$/, '')}.`,
  },
  {
    category: 'IMPORTANT_EVENT',
    memoryType: 'fact',
    factKey: 'important_event',
    confidence: 0.83,
    importance: 0.82,
    pattern:
      /\b(?:my\s+(?:exam|interview|deadline|launch|presentation|wedding|trip|flight)\s+is\s+(?:on|in|next|this)\s+[^.!?]{2,70})/i,
    format: (m) => `Important upcoming event: ${m[0]?.trim().replace(/[.,]+$/, '')}.`,
  },
];

const CHATTER_IGNORE_PATTERN =
  /^(hi|hello|hey|ok|okay|thanks|thank\s+you|bye|goodbye|yes|no|continue|tell\s+me\s+more|what\s+time\s+is\s+it)[!.,\s]*$/i;

/**
 * Identifies durable, high-value candidate memories across 8 categories without
 * saving casual chatter or sensitive secrets/credentials.
 */
export class MemoryExtractionEngine {
  constructor(private readonly sensitiveFilter: SensitiveDataFilter) {}

  public extractCandidates(params: {
    userMessage: string;
    sourceConversationId: string | null;
  }): ExtractedMemoryCandidate[] {
    const text = params.userMessage.trim();
    if (text.length < 8 || CHATTER_IGNORE_PATTERN.test(text)) {
      return [];
    }

    // Never extract anything from a message containing secrets, passwords, or tokens
    if (this.sensitiveFilter.inspect(text).isSensitive) {
      return [];
    }

    const candidates: ExtractedMemoryCandidate[] = [];
    const seenFactKeys = new Set<string>();

    for (const rule of EXTRACTION_RULES) {
      const match = rule.pattern.exec(text);
      if (!match) continue;

      const formatted = rule.format(match).trim();
      if (formatted.length < 8 || this.sensitiveFilter.inspect(formatted).isSensitive) {
        continue;
      }

      if (seenFactKeys.has(rule.factKey)) continue;
      seenFactKeys.add(rule.factKey);

      candidates.push({
        content: formatted,
        category: rule.category,
        memoryType: rule.memoryType,
        factKey: rule.factKey,
        confidenceScore: rule.confidence,
        importanceScore: rule.importance,
        sourceConversationId: params.sourceConversationId,
      });
    }

    return candidates;
  }
}
