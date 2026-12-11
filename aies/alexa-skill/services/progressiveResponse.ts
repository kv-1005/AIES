import type { RequestEnvelope } from 'ask-sdk-model';
import { buildAlexaSsml } from './ssmlBuilder.js';

export type ProgressiveFetchFn = typeof globalThis.fetch;

/**
 * Dispatches an Alexa Progressive Response (VoicePlayer.Speak) via Alexa's regional API endpoint.
 * Strictly a non-blocking UX enhancement — NEVER assumed to extend Alexa's 8-second hard deadline.
 */
export async function sendProgressiveResponse(params: {
  requestEnvelope: RequestEnvelope;
  speechText: string;
  fetchFn?: ProgressiveFetchFn;
  timeoutMs?: number;
}): Promise<boolean> {
  const system = params.requestEnvelope.context?.System;
  const apiEndpoint = system?.apiEndpoint;
  const apiAccessToken = system?.apiAccessToken;
  const requestId = params.requestEnvelope.request?.requestId;

  if (!apiEndpoint || !apiAccessToken || !requestId) {
    return false;
  }

  const fetchFn = params.fetchFn ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 900);

  try {
    const ssml = buildAlexaSsml({
      text: params.speechText,
      locale: (params.requestEnvelope.request as { locale?: string }).locale,
    }).ssml;

    const res = await fetchFn(`${apiEndpoint.replace(/\/$/, '')}/v1/directives`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        header: { requestId },
        directive: {
          type: 'VoicePlayer.Speak',
          speech: ssml,
        },
      }),
    });

    return res.ok;
  } catch {
    // Progressive response failures are always non-fatal
    return false;
  } finally {
    clearTimeout(timer);
  }
}
