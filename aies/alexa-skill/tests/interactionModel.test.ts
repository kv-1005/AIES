import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RequestEnvelope } from 'ask-sdk-model';
import { describe, expect, it, vi } from 'vitest';
import { createAiesAlexaSkill } from '../handlers/index.js';
import { AIES_INTENTS, ALEXA_HARD_TIMEOUT_MS, ALEXA_SAFE_BUDGET_MS } from '../intents/index.js';
import type { AlexaBackendBridge } from '../services/bridge.js';

const modelsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../models');

interface ParsedInteractionModel {
  interactionModel: {
    languageModel: {
      invocationName: string;
      intents: Array<{ name: string; samples?: string[]; slots?: Array<{ name: string; type: string }> }>;
      types?: Array<{ name: string; values?: Array<{ name: { value: string } }> }>;
    };
  };
}

describe('Alexa Custom Skill interaction models & constants', () => {
  it('enforces safe latency budget strictly below Alexa 8-second hard timeout', () => {
    expect(ALEXA_HARD_TIMEOUT_MS).toBe(8000);
    expect(ALEXA_SAFE_BUDGET_MS).toBeLessThan(ALEXA_HARD_TIMEOUT_MS);
  });

  it.each(['en-IN.json', 'en-US.json', 'hi-IN.json'])(
    'validates interaction model structure, slot types, and conflict-free samples for %s',
    async (filename) => {
      const raw = await fs.readFile(path.join(modelsDir, filename), 'utf8');
      const parsed = JSON.parse(raw) as ParsedInteractionModel;

      const lm = parsed.interactionModel.languageModel;
      expect(lm.invocationName.trim().length).toBeGreaterThanOrEqual(2);

      const intentNames = lm.intents.map((i) => i.name);
      expect(intentNames).toContain(AIES_INTENTS.GENERAL_QUERY);
      expect(intentNames).toContain(AIES_INTENTS.WEATHER);
      expect(intentNames).toContain(AIES_INTENTS.CURRENCY);
      expect(intentNames).toContain(AIES_INTENTS.CRYPTO);
      expect(intentNames).toContain(AIES_INTENTS.CONTINUE);
      expect(intentNames).toContain(AIES_INTENTS.CHANGE_RESPONSE_MODE);
      expect(intentNames).toContain(AIES_INTENTS.YES);
      expect(intentNames).toContain(AIES_INTENTS.NO);
      expect(intentNames).toContain(AIES_INTENTS.STOP);
      expect(intentNames).toContain(AIES_INTENTS.FALLBACK);

      // Built-in AMAZON.* slot types must never be declared inside custom types
      const customTypeNames = (lm.types ?? []).map((t) => t.name);
      expect(customTypeNames.filter((n) => n.startsWith('AMAZON.'))).toEqual([]);

      // WeatherIntent must use global AMAZON.City (not deprecated AMAZON.US_CITY)
      const weatherIntent = lm.intents.find((i) => i.name === AIES_INTENTS.WEATHER);
      expect(weatherIntent?.slots?.find((s) => s.name === 'location')?.type).toBe('AMAZON.City');

      // GeneralQueryIntent must use AMAZON.SearchQuery with valid carrier phrases (no bare "{query}")
      const generalIntent = lm.intents.find((i) => i.name === AIES_INTENTS.GENERAL_QUERY);
      expect(generalIntent?.slots?.[0]?.type).toBe('AMAZON.SearchQuery');
      const generalSamples = generalIntent?.samples ?? [];
      expect(generalSamples.length).toBeGreaterThanOrEqual(4);
      for (const sample of generalSamples) {
        expect(sample).toContain('{query}');
        expect(sample.trim()).not.toBe('{query}');
        // Alexa rejects question marks and periods in sample utterances
        expect(sample).not.toMatch(/[?!.,]/);
      }

      // No duplicate sample utterances within or across intents
      const seenSamples = new Set<string>();
      for (const intent of lm.intents) {
        for (const sample of intent.samples ?? []) {
          const normalized = sample.trim().toLowerCase();
          expect(seenSamples.has(normalized)).toBe(false);
          seenSamples.add(normalized);
        }
      }
    },
  );

  it.each(['en-IN.json', 'en-US.json'])(
    'supports natural questions without requiring "ask" prefix and conversational ContinueIntent in %s',
    async (filename) => {
      const raw = await fs.readFile(path.join(modelsDir, filename), 'utf8');
      const parsed = JSON.parse(raw) as ParsedInteractionModel;
      const lm = parsed.interactionModel.languageModel;

      const generalSamples = lm.intents.find((i) => i.name === AIES_INTENTS.GENERAL_QUERY)?.samples ?? [];
      // Covers general knowledge, science, tech, reasoning, coding, explanations, and follow-ups
      for (const required of [
        'who {query}',
        'what {query}',
        'when {query}',
        'where {query}',
        'why {query}',
        'how {query}',
        'explain {query}',
        'compare {query}',
        'solve {query}',
        'debug {query}',
        'write {query}',
        'what about {query}',
      ]) {
        expect(generalSamples).toContain(required);
      }

      const continueSamples = lm.intents.find((i) => i.name === AIES_INTENTS.CONTINUE)?.samples ?? [];
      for (const required of ['continue', 'tell me more', 'go on', 'more details', 'elaborate']) {
        expect(continueSamples).toContain(required);
      }
    },
  );

  it('forwards natural GeneralQueryIntent and ContinueIntent follow-ups while preserving session context', async () => {
    const handleConversationTurn = vi
      .fn<AlexaBackendBridge['handleConversationTurn']>()
      .mockResolvedValueOnce({
        sessionId: 'aies-sess-42',
        messageId: 'msg-1',
        reply: 'Alexander Graham Bell invented the telephone in 1876.',
        spokenText: 'Alexander Graham Bell invented the telephone in 1876.',
        ssml: '<speak>Alexander Graham Bell invented the telephone in 1876.</speak>',
        ssmlValid: true,
        intent: 'KNOWLEDGE_QUERY',
        responseMode: 'NORMAL',
        language: 'en-IN',
        languageCompatibility: {
          language: 'en-IN',
          alexaLocale: 'en-IN',
          nativeAsrSupported: true,
          nativeTtsSupported: true,
        },
        modelId: 'gemini-3.8-flash',
        status: 'success',
        fallbackUsed: false,
        isContinuation: false,
        hasMoreChunks: false,
        remainingChunks: 0,
        idempotentReplay: false,
        turnCount: 1,
        durationMs: 220,
        usage: { inputTokens: 20, outputTokens: 12, totalTokens: 32, estimatedCostUsd: 0.0001, usageEstimated: false },
      })
      .mockResolvedValueOnce({
        sessionId: 'aies-sess-42',
        messageId: 'msg-2',
        reply: 'He received the first US patent for the telephone and co-founded AT&T.',
        spokenText: 'He received the first US patent for the telephone and co-founded AT and T.',
        ssml: '<speak>He received the first US patent for the telephone and co-founded AT and T.</speak>',
        ssmlValid: true,
        intent: 'FOLLOW_UP',
        responseMode: 'NORMAL',
        language: 'en-IN',
        languageCompatibility: {
          language: 'en-IN',
          alexaLocale: 'en-IN',
          nativeAsrSupported: true,
          nativeTtsSupported: true,
        },
        modelId: 'gemini-3.8-flash',
        status: 'success',
        fallbackUsed: false,
        isContinuation: false,
        hasMoreChunks: false,
        remainingChunks: 0,
        idempotentReplay: false,
        turnCount: 2,
        durationMs: 180,
        usage: { inputTokens: 30, outputTokens: 16, totalTokens: 46, estimatedCostUsd: 0.0001, usageEstimated: false },
      });

    const bridge: AlexaBackendBridge = {
      resolveLinkedUser: vi.fn().mockResolvedValue({
        userId: 'user-1',
        role: 'user',
        scopes: ['alexa:voice'],
      }),
      handleConversationTurn,
      terminateSession: vi.fn().mockResolvedValue(undefined),
    };

    const skill = createAiesAlexaSkill({ bridge, enableProgressiveResponses: false });

    const q1Envelope = {
      version: '1.0',
      session: {
        new: false,
        sessionId: 'amzn1.echo-api.session.1',
        application: { applicationId: 'amzn1.ask.skill.test' },
        attributes: {},
        user: { userId: 'amzn1.ask.account.1', accessToken: 'valid-token' },
      },
      context: {
        System: {
          application: { applicationId: 'amzn1.ask.skill.test' },
          user: { userId: 'amzn1.ask.account.1', accessToken: 'valid-token' },
        },
      },
      request: {
        type: 'IntentRequest',
        requestId: 'req-1',
        timestamp: new Date().toISOString(),
        locale: 'en-US',
        intent: {
          name: AIES_INTENTS.GENERAL_QUERY,
          confirmationStatus: 'NONE',
          slots: {
            query: { name: 'query', value: 'invented the telephone', confirmationStatus: 'NONE' },
          },
        },
      },
    } as unknown as RequestEnvelope;

    const r1 = await skill.invoke(q1Envelope);
    expect(r1.response.shouldEndSession).toBe(false);
    expect(r1.sessionAttributes?.aiesSessionId).toBe('aies-sess-42');
    expect(handleConversationTurn).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        message: 'invented the telephone',
        existingAiesSessionId: undefined,
      }),
    );

    const followUpEnvelope = {
      ...q1Envelope,
      session: {
        ...q1Envelope.session!,
        attributes: r1.sessionAttributes ?? {},
      },
      request: {
        type: 'IntentRequest',
        requestId: 'req-2',
        timestamp: new Date().toISOString(),
        locale: 'en-US',
        intent: {
          name: AIES_INTENTS.CONTINUE,
          confirmationStatus: 'NONE',
        },
      },
    } as unknown as RequestEnvelope;

    const r2 = await skill.invoke(followUpEnvelope);
    expect(r2.response.shouldEndSession).toBe(false);
    expect(r2.sessionAttributes?.aiesSessionId).toBe('aies-sess-42');
    expect(handleConversationTurn).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        existingAiesSessionId: 'aies-sess-42',
        message: 'Please elaborate further on your previous answer.',
      }),
    );
  });
});
