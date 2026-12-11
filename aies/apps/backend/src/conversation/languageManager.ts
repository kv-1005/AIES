import type {
  AiChannel,
  LanguageCompatibilityInfo,
  SupportedLanguage,
} from '@aies/shared-types';

export interface LanguageResolutionResult {
  language: SupportedLanguage;
  changed: boolean;
  isLanguageSwitchOnly: boolean;
  compatibility: LanguageCompatibilityInfo;
  promptInstruction: string;
  bcp47: string;
}

const LANGUAGE_SWITCH_PATTERNS: Array<{ pattern: RegExp; language: SupportedLanguage }> = [
  {
    pattern: /\b(switch|change|speak|reply|talk|respond|use)\b.*\b(tanglish|tamil[\s-]?english)\b|\bin\s+tanglish\b/i,
    language: 'tanglish',
  },
  {
    pattern: /\b(switch|change|speak|reply|talk|respond|use)\b.*\b(tamil)\b|\bin\s+tamil\b/i,
    language: 'ta',
  },
  {
    pattern: /\b(switch|change|speak|reply|talk|respond|use)\b.*\b(hindi)\b|\bin\s+hindi\b/i,
    language: 'hi',
  },
  {
    pattern: /\b(switch|change|speak|reply|talk|respond|use)\b.*\b(english)\b|\bin\s+english\b/i,
    language: 'en',
  },
];

// Unicode script ranges for Hindi (Devanagari) and Tamil
const DEVANAGARI_PATTERN = /[\u0900-\u097F]/;
const TAMIL_SCRIPT_PATTERN = /[\u0B80-\u0BFF]/;
const TANGLISH_CUE_PATTERN =
  /\b(na\s+enna|epdi|eppadi|sollu|sollunga|vanakkam|nandri|romba|irukku|iruku|pannu|panna|theriyuma|puriyala|enna\s+panra)\b/i;

const LANGUAGE_META: Record<
  SupportedLanguage,
  { bcp47: string; alexaNativeTtsSupported: boolean; note?: string }
> = {
  en: {
    bcp47: 'en-IN',
    alexaNativeTtsSupported: true,
  },
  hi: {
    bcp47: 'hi-IN',
    alexaNativeTtsSupported: true,
  },
  ta: {
    bcp47: 'ta-IN',
    alexaNativeTtsSupported: false,
    note: 'Amazon Alexa does not natively support Tamil ASR/TTS; full Tamil script is returned for text/dashboard while Alexa voice output uses en-IN fallback/transliteration.',
  },
  tanglish: {
    bcp47: 'en-IN',
    alexaNativeTtsSupported: false,
    note: 'Tanglish uses en-IN Alexa speech recognition/synthesis with natural Romanized Tamil-English phrasing.',
  },
};

/**
 * Manages session-level language preferences (English, Hindi, Tamil, Tanglish)
 * with explicit honesty regarding Amazon Alexa locale/TTS compatibility.
 */
export class LanguageManager {
  public resolve(params: {
    currentLanguage: SupportedLanguage;
    explicitLanguage?: SupportedLanguage;
    message: string;
    channel: AiChannel;
  }): LanguageResolutionResult {
    const trimmed = params.message.trim();
    let chosen: SupportedLanguage = params.currentLanguage;
    let isLanguageSwitchOnly = false;

    if (params.explicitLanguage) {
      chosen = params.explicitLanguage;
    } else {
      let matchedSwitch = false;
      for (const entry of LANGUAGE_SWITCH_PATTERNS) {
        if (entry.pattern.test(trimmed)) {
          chosen = entry.language;
          matchedSwitch = true;
          isLanguageSwitchOnly = trimmed.split(/\s+/).length <= 8 && !trimmed.includes('?');
          break;
        }
      }

      if (!matchedSwitch) {
        if (TAMIL_SCRIPT_PATTERN.test(trimmed)) {
          chosen = 'ta';
        } else if (DEVANAGARI_PATTERN.test(trimmed)) {
          chosen = 'hi';
        } else if (TANGLISH_CUE_PATTERN.test(trimmed)) {
          chosen = 'tanglish';
        }
      }
    }

    const meta = LANGUAGE_META[chosen];
    const isVoice = params.channel === 'alexa' || params.channel === 'voice_lab';

    return {
      language: chosen,
      changed: chosen !== params.currentLanguage,
      isLanguageSwitchOnly,
      compatibility: {
        language: chosen,
        bcp47Hint: meta.bcp47,
        alexaNativeTtsSupported: meta.alexaNativeTtsSupported,
        ...(meta.note ? { note: meta.note } : {}),
      },
      promptInstruction: this.buildLanguageInstruction(chosen, isVoice),
      bcp47: meta.bcp47,
    };
  }

  public getCompatibility(language: SupportedLanguage): LanguageCompatibilityInfo {
    const meta = LANGUAGE_META[language];
    return {
      language,
      bcp47Hint: meta.bcp47,
      alexaNativeTtsSupported: meta.alexaNativeTtsSupported,
      ...(meta.note ? { note: meta.note } : {}),
    };
  }

  private buildLanguageInstruction(language: SupportedLanguage, isVoice: boolean): string {
    switch (language) {
      case 'hi':
        return 'Language instruction: Respond naturally in Hindi (Devanagari script). Keep technical terms clear.';
      case 'ta':
        return isVoice
          ? 'Language instruction: Respond in Tamil, keeping phrasing clear and avoiding untransliterated symbols. Note that Alexa lacks native Tamil TTS so keep words crisp and easy to pronounce.'
          : 'Language instruction: Respond naturally in Tamil (Tamil Unicode script), keeping technical English terms where standard.';
      case 'tanglish':
        return 'Language instruction: Respond naturally in Tanglish (conversational Tamil written in clear Latin/English script mixed with standard English technical terms, e.g., "Machine learning-na computer data-la irundhu learn panra oru technology").';
      case 'en':
      default:
        return 'Language instruction: Respond in clear, natural English.';
    }
  }
}
