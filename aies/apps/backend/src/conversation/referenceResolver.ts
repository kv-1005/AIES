import type { ConversationMessage } from '@aies/shared-types';

export interface ReferenceResolutionResult {
  hasReference: boolean;
  matchedCue?: string;
  resolvedHint?: string;
}

const ORDINAL_MAP: Record<string, number> = {
  first: 0,
  '1st': 0,
  one: 0,
  second: 1,
  '2nd': 1,
  two: 1,
  third: 2,
  '3rd': 2,
  three: 2,
  fourth: 3,
  '4th': 3,
  fifth: 4,
  '5th': 4,
};

const ORDINAL_OPTION_PATTERN =
  /\b(?:the\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|last)\s+(?:option|one|choice|item|point|suggestion)\b/i;

const PREVIOUS_REF_PATTERN =
  /\b(the\s+previous\s+one|what\s+you\s+mentioned\s+earlier|earlier\s+option|last\s+thing\s+you\s+said|that\s+one)\b/i;

const PRONOUN_REF_PATTERN =
  /\b(it|its|that|this|they|them|he|him|his|she|her|there)\b/i;

/**
 * Resolves contextual references ("it", "that", "the second option", "what you mentioned earlier")
 * against recent conversation history to give Gemini crisp disambiguation hints.
 */
export class ReferenceResolver {
  public resolve(
    currentMessage: string,
    recentMessages: ConversationMessage[],
  ): ReferenceResolutionResult {
    if (recentMessages.length === 0) {
      return { hasReference: false };
    }

    const lastAssistant = [...recentMessages].reverse().find((m) => m.role === 'assistant');
    const lastUser = [...recentMessages].reverse().find((m) => m.role === 'user');
    const text = currentMessage.trim();

    // 1. Check ordinal option reference ("the second option", "the last choice")
    const ordinalMatch = ORDINAL_OPTION_PATTERN.exec(text);
    if (ordinalMatch && lastAssistant) {
      const ordinalWord = (ordinalMatch[1] ?? '').toLowerCase();
      const options = this.extractListOptions(lastAssistant.contentText);
      if (options.length > 0) {
        const index =
          ordinalWord === 'last' ? options.length - 1 : ORDINAL_MAP[ordinalWord];
        const chosen = index !== undefined ? options[index] : undefined;
        if (chosen) {
          return {
            hasReference: true,
            matchedCue: ordinalMatch[0],
            resolvedHint: `User's "${ordinalMatch[0]}" refers to option: "${chosen}".`,
          };
        }
      }
      return {
        hasReference: true,
        matchedCue: ordinalMatch[0],
        resolvedHint: `User refers to "${ordinalMatch[0]}" from the assistant's previous reply: "${this.snippet(lastAssistant.contentText)}".`,
      };
    }

    // 2. Check explicit back-reference ("the previous one", "what you mentioned earlier")
    const prevMatch = PREVIOUS_REF_PATTERN.exec(text);
    if (prevMatch) {
      const anchor = lastAssistant?.contentText ?? lastUser?.contentText ?? '';
      return {
        hasReference: true,
        matchedCue: prevMatch[0],
        resolvedHint: `User's "${prevMatch[0]}" refers to earlier discussion: "${this.snippet(anchor)}".`,
      };
    }

    // 3. Check demonstrative/personal pronoun references ("it", "that", "this", "he", "she", "there")
    const pronounMatch = PRONOUN_REF_PATTERN.exec(text);
    if (pronounMatch) {
      const subject = this.extractPrimarySubject(lastUser?.contentText, lastAssistant?.contentText);
      if (subject) {
        return {
          hasReference: true,
          matchedCue: pronounMatch[0],
          resolvedHint: `User's pronoun "${pronounMatch[0]}" likely refers to "${subject}" from the previous turn.`,
        };
      }
    }

    return { hasReference: false };
  }

  private extractListOptions(assistantText: string): string[] {
    const lines = assistantText.split(/\r?\n/);
    const options: string[] = [];

    for (const line of lines) {
      const match = /^\s*(?:\d+[.)]|[-*•])\s+(.+)$/.exec(line);
      if (match?.[1]) {
        options.push(match[1].trim().slice(0, 140));
      }
    }

    if (options.length > 0) return options;

    // Also support inline numbered lists: "1. Python 2. TypeScript 3. Go"
    const inlineMatches = assistantText.match(/\d+[.)]\s*[^0-9\n]+/g);
    if (inlineMatches && inlineMatches.length >= 2) {
      return inlineMatches.map((item) => item.replace(/^\d+[.)]\s*/, '').trim().slice(0, 140));
    }

    return [];
  }

  private extractPrimarySubject(userText?: string, assistantText?: string): string | null {
    if (userText) {
      // Look for "who is X", "what is X", "tell me about X", "planning a trip to X"
      const topicPatterns = [
        /(?:who\s+is|what\s+is|what\s+are|explain|about|trip\s+to|visit|learn)\s+([^?.!,]{2,60})/i,
      ];
      for (const pattern of topicPatterns) {
        const match = pattern.exec(userText);
        if (match?.[1]) {
          return match[1].trim();
        }
      }
      return this.snippet(userText, 80);
    }

    if (assistantText) {
      return this.snippet(assistantText, 80);
    }

    return null;
  }

  private snippet(text: string, maxLen = 140): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > maxLen ? `${clean.slice(0, maxLen)}...` : clean;
  }
}
