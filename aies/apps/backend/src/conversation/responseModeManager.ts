import type {
  ConversationResponseMode,
  PersonalityPreset,
  ResponseLength,
  ResponseMode,
} from '@aies/shared-types';

export interface MappedAiStyle {
  aiMode: ResponseMode;
  responseLength: ResponseLength;
  personality: PersonalityPreset;
  voiceWordBudget: number;
  styleInstruction?: string;
}

export interface ModeResolutionResult {
  mode: ConversationResponseMode;
  changed: boolean;
  isModeSwitchOnly: boolean;
  mappedStyle: MappedAiStyle;
}

const MODE_SWITCH_PATTERNS: Array<{ pattern: RegExp; mode: ConversationResponseMode }> = [
  {
    pattern: /\b(switch|change|set|use)\b.*\b(voice[\s-]?friendly)\b|\bvoice[\s-]?friendly\s+mode\b/i,
    mode: 'VOICE_FRIENDLY',
  },
  {
    pattern: /\b(switch|change|set|use)\b.*\b(concise|brief|short)\b|\b(concise|brief)\s+mode\b|\bbe\s+more\s+concise\b/i,
    mode: 'CONCISE',
  },
  {
    pattern: /\b(switch|change|set|use)\b.*\b(detailed|comprehensive|in[\s-]?depth)\b|\bdetailed\s+mode\b|\bgive\s+detailed\s+answers\b/i,
    mode: 'DETAILED',
  },
  {
    pattern: /\b(switch|change|set|use)\b.*\b(technical|engineering)\b|\btechnical\s+mode\b|\bbe\s+more\s+technical\b/i,
    mode: 'TECHNICAL',
  },
  {
    pattern: /\b(switch|change|set|use)\b.*\b(normal|default|standard)\b|\bnormal\s+mode\b/i,
    mode: 'NORMAL',
  },
];

const MODE_STYLE_MAP: Record<ConversationResponseMode, MappedAiStyle> = {
  NORMAL: {
    aiMode: 'normal',
    responseLength: 'medium',
    personality: 'friendly_companion',
    voiceWordBudget: 110,
  },
  CONCISE: {
    aiMode: 'quick',
    responseLength: 'short',
    personality: 'concise_assistant',
    voiceWordBudget: 55,
    styleInstruction: 'Be maximally concise: answer in 1 to 2 crisp sentences.',
  },
  DETAILED: {
    aiMode: 'detailed',
    responseLength: 'detailed',
    personality: 'learning_assistant',
    voiceWordBudget: 140,
    styleInstruction: 'Provide thorough, structured explanations covering key details and examples.',
  },
  TECHNICAL: {
    aiMode: 'professional',
    responseLength: 'detailed',
    personality: 'technical_expert',
    voiceWordBudget: 120,
    styleInstruction: 'Use precise engineering terminology, trade-offs, and technical depth.',
  },
  VOICE_FRIENDLY: {
    aiMode: 'conversational',
    responseLength: 'short',
    personality: 'friendly_companion',
    voiceWordBudget: 85,
    styleInstruction:
      'Optimize strictly for spoken voice listening: short clear sentences, zero markdown, zero URLs, easy-to-follow cadence.',
  },
};

/**
 * Manages conversation-level response modes (NORMAL, CONCISE, DETAILED, TECHNICAL, VOICE_FRIENDLY),
 * detects natural-language mode switches, and maps cleanly onto Phase 3 AiService parameters.
 */
export class ResponseModeManager {
  public resolve(params: {
    currentMode: ConversationResponseMode;
    explicitMode?: ConversationResponseMode;
    message: string;
  }): ModeResolutionResult {
    if (params.explicitMode) {
      return {
        mode: params.explicitMode,
        changed: params.explicitMode !== params.currentMode,
        isModeSwitchOnly: false,
        mappedStyle: MODE_STYLE_MAP[params.explicitMode],
      };
    }

    const trimmed = params.message.trim();
    for (const entry of MODE_SWITCH_PATTERNS) {
      if (entry.pattern.test(trimmed)) {
        const wordCount = trimmed.split(/\s+/).length;
        return {
          mode: entry.mode,
          changed: entry.mode !== params.currentMode,
          isModeSwitchOnly: wordCount <= 8 && !trimmed.includes('?'),
          mappedStyle: MODE_STYLE_MAP[entry.mode],
        };
      }
    }

    return {
      mode: params.currentMode,
      changed: false,
      isModeSwitchOnly: false,
      mappedStyle: MODE_STYLE_MAP[params.currentMode],
    };
  }

  public getStyle(mode: ConversationResponseMode): MappedAiStyle {
    return MODE_STYLE_MAP[mode];
  }
}
