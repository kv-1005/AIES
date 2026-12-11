import {
  ALEXA_MAX_SSML_LENGTH,
  escapeXml,
  stripMarkdownForVoice,
  validateAlexaSsml,
} from '@aies/shared-utils';

const SAFE_MAX_SPEECH_CHARS = Math.floor(ALEXA_MAX_SSML_LENGTH * 0.7);

export interface AlexaSsmlOutput {
  ssml: string;
  plainText: string;
  valid: boolean;
}

/**
 * Alexa-specific SSML builder.
 * Escapes all user/model text, never allows unvalidated raw Gemini SSML through,
 * handles sentence pauses and locale hints, and enforces Alexa payload size limits.
 */
export function buildAlexaSsml(params: {
  text: string;
  locale?: string;
  appendContinuationPrompt?: boolean;
  preValidatedSsml?: string;
}): AlexaSsmlOutput {
  // Never trust raw SSML unless it passes strict Alexa allowlist & XML balance validation
  if (params.preValidatedSsml) {
    const check = validateAlexaSsml(params.preValidatedSsml);
    if (check.valid && params.preValidatedSsml.length <= ALEXA_MAX_SSML_LENGTH) {
      return {
        ssml: params.preValidatedSsml,
        plainText: stripMarkdownForVoice(params.text),
        valid: true,
      };
    }
  }

  let cleaned = stripMarkdownForVoice(params.text);
  if (!cleaned) {
    cleaned = 'I could not prepare a response right now. Please try asking again.';
  }

  if (cleaned.length > SAFE_MAX_SPEECH_CHARS) {
    cleaned = `${cleaned.slice(0, SAFE_MAX_SPEECH_CHARS - 3).trim()}...`;
  }

  const promptSuffix = params.appendContinuationPrompt
    ? ' Would you like me to continue?'
    : '';

  const fullPlain = `${cleaned}${promptSuffix}`.trim();
  const escapedBody = escapeXml(cleaned);
  const escapedSuffix = params.appendContinuationPrompt
    ? `<break time="300ms"/>${escapeXml('Would you like me to continue?')}`
    : '';

  const isHindiScript = /[\u0900-\u097F]/.test(cleaned);
  const bodyNode =
    isHindiScript && params.locale?.toLowerCase().startsWith('en')
      ? `<lang xml:lang="hi-IN">${escapedBody}</lang>`
      : escapedBody;

  const candidateSsml = `<speak>${bodyNode}${escapedSuffix}</speak>`;
  const validation = validateAlexaSsml(candidateSsml);

  if (!validation.valid) {
    const safeFallback = `<speak>${escapeXml(fullPlain.slice(0, 1000))}</speak>`;
    return {
      ssml: safeFallback,
      plainText: fullPlain,
      valid: validateAlexaSsml(safeFallback).valid,
    };
  }

  return {
    ssml: candidateSsml,
    plainText: fullPlain,
    valid: true,
  };
}
