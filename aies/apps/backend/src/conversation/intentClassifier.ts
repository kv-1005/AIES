import type { AiChannel, ConversationIntent } from '@aies/shared-types';

export interface IntentClassificationInput {
  message: string;
  hasHistory: boolean;
  hasResolvedReference: boolean;
  channel?: AiChannel;
}

const GREETING_PATTERN =
  /^(hi|hello|hey|good\s+(morning|afternoon|evening)|namaste|vanakkam|hola|greetings)[!.,\s]*$/i;

const FAREWELL_PATTERN =
  /^(bye|goodbye|see\s+you|good\s+night|take\s+care|thanks[,!\s]*(bye|goodbye)|stop|exit|quit)[!.,\s]*$/i;

const CLARIFICATION_PATTERN =
  /\b(what\s+do\s+you\s+mean|clarify|rephrase|say\s+that\s+again|i\s+don'?t\s+understand|confused|simpler\s+terms|in\s+simple\s+words|can\s+you\s+repeat)\b/i;

const CODING_PATTERN =
  /\b(typescript|javascript|python|java|sql|react|node\.?js|express|docker|kubernetes|git|regex|algorithm|function|compile|debug|stack\s*trace|bug|refactor|api\s+endpoint|code|snippet|class|interface|async|await)\b/i;

const TASK_PATTERN =
  /\b(remind\s+me|set\s+a\s+reminder|add\s+(a\s+)?task|create\s+(a\s+)?(task|note|event|meeting)|todo|to-do|schedule\s+(a\s+)?meeting|save\s+(a\s+)?note|turn\s+(on|off)\s+the)\b/i;

const EXPLANATION_PATTERN =
  /\b(explain|how\s+does|how\s+do|why\s+does|why\s+is|walk\s+me\s+through|difference\s+between|compare|break\s+down|teach\s+me|na\s+enna)\b/i;

const KNOWLEDGE_PATTERN =
  /^(who|what|when|where|which|how\s+many|how\s+much|define|capital\s+of|population\s+of)\b/i;

const FOLLOW_UP_PATTERN =
  /\b(it|that|this|they|them|he|she|his|her|there|the\s+previous\s+one|the\s+(first|second|third|last)\s+option|what\s+you\s+mentioned|and\s+what\s+about|also|more\s+about|go\s+deeper|elaborate|continue|tell\s+me\s+more)\b/i;

/**
 * Fast, lightweight, deterministic intent classifier requiring ZERO extra Gemini API calls.
 */
export class IntentClassifier {
  public classify(input: IntentClassificationInput): ConversationIntent {
    const text = input.message.trim();
    if (!text) {
      return 'UNKNOWN';
    }

    if (GREETING_PATTERN.test(text)) {
      return 'GREETING';
    }

    if (FAREWELL_PATTERN.test(text)) {
      return 'FAREWELL';
    }

    if (CLARIFICATION_PATTERN.test(text)) {
      return 'CLARIFICATION';
    }

    if (TASK_PATTERN.test(text)) {
      return 'TASK_REQUEST';
    }

    if (CODING_PATTERN.test(text)) {
      return 'CODING_HELP';
    }

    if (input.hasHistory && (input.hasResolvedReference || FOLLOW_UP_PATTERN.test(text))) {
      return 'FOLLOW_UP';
    }

    if (EXPLANATION_PATTERN.test(text)) {
      return 'EXPLANATION';
    }

    if (KNOWLEDGE_PATTERN.test(text)) {
      return 'KNOWLEDGE_QUERY';
    }

    if (text.includes('?') || text.split(/\s+/).length >= 3) {
      return 'GENERAL_QUESTION';
    }

    // Alexa's AMAZON.SearchQuery strips carrier phrases ("what is", "who is", "explain"),
    // frequently leaving a 1-2 word topic without "?". Classify meaningful voice queries
    // as GENERAL_QUESTION rather than UNKNOWN.
    const isVoice = input.channel === 'alexa' || input.channel === 'voice_lab';
    if (isVoice && /[a-z0-9\u0900-\u097F\u0B80-\u0BFF]/i.test(text)) {
      return 'GENERAL_QUESTION';
    }

    return 'UNKNOWN';
  }
}
