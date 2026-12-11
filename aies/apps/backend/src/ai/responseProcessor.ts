import type { AiChannel } from '@aies/shared-types';
import {
  chunkTextForVoice,
  stripMarkdownForVoice,
  validateAlexaSsml,
  wrapPlainTextAsSsml,
} from '@aies/shared-utils';

export interface ProcessedResponse {
  text: string;
  spokenText?: string;
  ssml?: string;
  ssmlValid?: boolean;
  chunks?: string[];
  hasMoreChunks: boolean;
}

/**
 * Normalizes Gemini text output for channel-appropriate delivery.
 * Voice channels receive Markdown-stripped spoken text, validated Alexa SSML,
 * and continuation chunks; web/API channels retain clean structured text.
 */
export class ResponseProcessor {
  public process(params: {
    rawText: string;
    channel: AiChannel;
    voiceWordBudget: number;
    includeSsml?: boolean;
  }): ProcessedResponse {
    const normalizedText = params.rawText.trim();
    const isVoice = params.channel === 'alexa' || params.channel === 'voice_lab';
    const wantVoiceFormat = isVoice || Boolean(params.includeSsml);

    if (!wantVoiceFormat) {
      return {
        text: normalizedText,
        hasMoreChunks: false,
      };
    }

    const chunks = chunkTextForVoice(normalizedText, params.voiceWordBudget);
    const primaryChunk = chunks[0] ?? stripMarkdownForVoice(normalizedText);
    const hasMoreChunks = chunks.length > 1;

    const spokenText = hasMoreChunks
      ? `${primaryChunk} Would you like me to continue?`
      : primaryChunk;

    const ssml = wrapPlainTextAsSsml(spokenText);
    const validation = validateAlexaSsml(ssml);

    return {
      text: normalizedText,
      spokenText,
      ssml: validation.valid ? ssml : '<speak>I have an answer ready, please try asking again.</speak>',
      ssmlValid: validation.valid,
      chunks,
      hasMoreChunks,
    };
  }
}
