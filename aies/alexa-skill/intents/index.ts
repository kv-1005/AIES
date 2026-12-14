export const ALEXA_HARD_TIMEOUT_MS = 8000;
export const ALEXA_SAFE_BUDGET_MS = 6000;

export const AIES_INTENTS = {
  GENERAL_QUERY: 'GeneralQueryIntent',
  WHO_QUESTION: 'WhoQuestionIntent',
  WHAT_QUESTION: 'WhatQuestionIntent',
  WHY_QUESTION: 'WhyQuestionIntent',
  HOW_QUESTION: 'HowQuestionIntent',
  EXPLAIN_TOPIC: 'ExplainTopicIntent',
  WEATHER: 'WeatherIntent',
  CURRENCY: 'CurrencyIntent',
  CRYPTO: 'CryptoIntent',
  CONTINUE: 'ContinueIntent',
  CHANGE_RESPONSE_MODE: 'ChangeResponseModeIntent',
  YES: 'AMAZON.YesIntent',
  NO: 'AMAZON.NoIntent',
  HELP: 'AMAZON.HelpIntent',
  STOP: 'AMAZON.StopIntent',
  CANCEL: 'AMAZON.CancelIntent',
  FALLBACK: 'AMAZON.FallbackIntent',
} as const;

export type AiesIntentName = (typeof AIES_INTENTS)[keyof typeof AIES_INTENTS];

export type SupportedAlexaLocale = 'en-IN' | 'en-US' | 'hi-IN';

export function normalizeAlexaLocale(locale?: string): SupportedAlexaLocale {
  if (!locale) return 'en-IN';
  const lower = locale.toLowerCase();
  if (lower.startsWith('hi')) return 'hi-IN';
  if (lower === 'en-us') return 'en-US';
  return 'en-IN';
}
