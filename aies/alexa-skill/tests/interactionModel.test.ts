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
      modelConfiguration?: {
        fallbackIntentSensitivity?: {
          level?: 'LOW' | 'MEDIUM' | 'HIGH';
        };
      };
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
    'defines dedicated conflict-free question intents, clean SearchQuery carriers, and LOW fallback sensitivity in %s',
    async (filename) => {
      const raw = await fs.readFile(path.join(modelsDir, filename), 'utf8');
      const parsed = JSON.parse(raw) as ParsedInteractionModel;
      const lm = parsed.interactionModel.languageModel;

      expect(lm.invocationName).toBe('tara ai');
      expect(lm.modelConfiguration?.fallbackIntentSensitivity?.level).toBe('LOW');

      const intentByName = new Map(lm.intents.map((i) => [i.name, i]));

      const requiredQuestionIntents: Array<{ name: string; slotName: string; requiredSamples: string[] }> = [
        {
          name: AIES_INTENTS.WHO_QUESTION,
          slotName: 'subject',
          requiredSamples: ['who discovered {subject}', 'who invented {subject}', 'who created {subject}', 'who is {subject}'],
        },
        {
          name: AIES_INTENTS.WHAT_QUESTION,
          slotName: 'topic',
          requiredSamples: ['what is {topic}', 'what are {topic}', 'what does {topic}'],
        },
        {
          name: AIES_INTENTS.WHY_QUESTION,
          slotName: 'topic',
          requiredSamples: ['why is {topic}', 'why does {topic}', 'why do {topic}'],
        },
        {
          name: AIES_INTENTS.HOW_QUESTION,
          slotName: 'topic',
          requiredSamples: ['how does {topic}', 'how do {topic}', 'how to {topic}'],
        },
        {
          name: AIES_INTENTS.EXPLAIN_TOPIC,
          slotName: 'topic',
          requiredSamples: ['explain {topic}', 'describe {topic}', 'define {topic}', 'tell me about {topic}'],
        },
        {
          name: AIES_INTENTS.GENERAL_QUERY,
          slotName: 'query',
          requiredSamples: ['ask {query}', 'search for {query}', 'solve {query}', 'debug {query}', 'what about {query}'],
        },
      ];

      const weakStopwordCarriers = new Set([
        'who',
        'what',
        'when',
        'where',
        'which',
        'why',
        'how',
        'is',
        'are',
        'do',
        'did',
        'does',
        'can',
        'should',
        'and',
        'also',
        'about',
        'check',
        'tell me',
      ]);

      const carrierOwners = new Map<string, string>();
      for (const spec of requiredQuestionIntents) {
        const intent = intentByName.get(spec.name);
        expect(intent, `${filename} missing ${spec.name}`).toBeDefined();
        expect(intent?.slots).toEqual([{ name: spec.slotName, type: 'AMAZON.SearchQuery' }]);
        const samples = intent?.samples ?? [];
        for (const req of spec.requiredSamples) {
          expect(samples, `${filename} ${spec.name} missing "${req}"`).toContain(req);
        }
        const slotToken = `{${spec.slotName}}`;
        for (const sample of samples) {
          expect(sample).toContain(slotToken);
          expect(sample.trim()).not.toBe(slotToken);
          expect(sample).not.toMatch(/[?!.,;:]/);
          expect(sample.match(/\{[^}]+\}/g)?.length).toBe(1);
          const carrier = sample.toLowerCase().replace(slotToken, '').replace(/\s+/g, ' ').trim();
          expect(weakStopwordCarriers.has(carrier), `weak carrier "${carrier}" in ${spec.name}`).toBe(false);
          const existingOwner = carrierOwners.get(carrier);
          expect(existingOwner === undefined || existingOwner === spec.name, `carrier collision "${carrier}"`).toBe(true);
          carrierOwners.set(carrier, spec.name);
        }
      }

      const continueSamples = intentByName.get(AIES_INTENTS.CONTINUE)?.samples ?? [];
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

  it('handles all dedicated question intents across all 7 natural voice prompts cleanly', async () => {
    const receivedMessages: string[] = [];
    const bridge: AlexaBackendBridge = {
      resolveLinkedUser: vi.fn().mockResolvedValue({
        userId: 'user-1',
        role: 'user',
        scopes: ['alexa:voice'],
      }),
      handleConversationTurn: vi.fn(async (params) => {
        receivedMessages.push(params.message);
        return {
          sessionId: params.existingAiesSessionId ?? 'aies-sess-who-1',
          messageId: `msg-${receivedMessages.length}`,
          reply: `Answer for ${params.message}`,
          spokenText: `Answer for ${params.message}`,
          ssml: `<speak>Answer for ${params.message}</speak>`,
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
          modelId: 'gemini-3.5-flash-lite',
          status: 'success',
          fallbackUsed: false,
          isContinuation: false,
          hasMoreChunks: false,
          remainingChunks: 0,
          idempotentReplay: false,
          turnCount: receivedMessages.length,
          durationMs: 90,
          usage: { inputTokens: 20, outputTokens: 15, totalTokens: 35, estimatedCostUsd: 0.0001, usageEstimated: false },
        };
      }),
      terminateSession: vi.fn().mockResolvedValue(undefined),
    };

    const skill = createAiesAlexaSkill({ bridge, enableProgressiveResponses: false });

    const cases: Array<{ intentName: string; slotName: string; slotValue: string; locale: string; expected: string }> = [
      {
        intentName: AIES_INTENTS.WHO_QUESTION,
        slotName: 'subject',
        slotValue: 'gravity',
        locale: 'en-IN',
        expected: 'Who invented, discovered, created, or is gravity?',
      },
      {
        intentName: AIES_INTENTS.WHO_QUESTION,
        slotName: 'subject',
        slotValue: 'the telephone',
        locale: 'en-IN',
        expected: 'Who invented, discovered, created, or is the telephone?',
      },
      {
        intentName: AIES_INTENTS.WHO_QUESTION,
        slotName: 'subject',
        slotValue: 'the internet',
        locale: 'en-US',
        expected: 'Who invented, discovered, created, or is the internet?',
      },
      {
        intentName: AIES_INTENTS.WHAT_QUESTION,
        slotName: 'topic',
        slotValue: 'photosynthesis',
        locale: 'en-IN',
        expected: 'What is photosynthesis?',
      },
      {
        intentName: AIES_INTENTS.WHY_QUESTION,
        slotName: 'topic',
        slotValue: 'the sky blue',
        locale: 'en-IN',
        expected: 'Explain why the sky blue.',
      },
      {
        intentName: AIES_INTENTS.HOW_QUESTION,
        slotName: 'topic',
        slotValue: 'machine learning work',
        locale: 'en-IN',
        expected: 'Explain how machine learning work.',
      },
      {
        intentName: AIES_INTENTS.EXPLAIN_TOPIC,
        slotName: 'topic',
        slotValue: 'artificial intelligence',
        locale: 'en-US',
        expected: 'Explain artificial intelligence.',
      },
    ];

    let sessionAttrs: Record<string, unknown> = {};
    for (const [idx, c] of cases.entries()) {
      const env = {
        version: '1.0',
        session: {
          new: idx === 0,
          sessionId: 'amzn1.echo-api.session.who-reg',
          application: { applicationId: 'amzn1.ask.skill.test' },
          attributes: sessionAttrs,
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
          requestId: `req-who-${idx}`,
          timestamp: new Date().toISOString(),
          locale: c.locale,
          intent: {
            name: c.intentName,
            confirmationStatus: 'NONE',
            slots: {
              [c.slotName]: { name: c.slotName, value: c.slotValue, confirmationStatus: 'NONE' },
            },
          },
        },
      } as unknown as RequestEnvelope;

      const res = await skill.invoke(env);
      expect(res.response.shouldEndSession).toBe(false);
      expect(res.sessionAttributes?.aiesSessionId).toBe('aies-sess-who-1');
      sessionAttrs = res.sessionAttributes ?? {};
      expect(receivedMessages[idx]).toBe(c.expected);
    }
  });
});
