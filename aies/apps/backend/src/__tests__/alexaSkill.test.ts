import crypto from 'node:crypto';
import type { Logger } from 'pino';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { GeminiGenerationParams, GeminiRawResult, IGeminiClient } from '../ai/index.js';
import { createApp } from '../app.js';
import { InMemoryAuthStore } from '../auth/authStore.js';
import { parseEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { computePkceS256Challenge } from '../oauth/oauthService.js';

const silentLogger = createLogger('silent', 'test');
const SKILL_ID = 'amzn1.ask.skill.test-aies-12345';
const REDIRECT_URI = 'https://pitangui.amazon.com/api/skill/link/M2TESTVENDOR';
const CLIENT_ID = 'aies-alexa-skill';
const CLIENT_SECRET = 's'.repeat(28);

function buildAlexaEnvelope(params: {
  requestType: 'LaunchRequest' | 'IntentRequest' | 'SessionEndedRequest';
  intentName?: string;
  slots?: Record<string, { name: string; value?: string }>;
  accessToken?: string;
  alexaUserId?: string;
  sessionId?: string;
  sessionAttributes?: Record<string, unknown>;
  locale?: string;
  applicationId?: string;
  requestId?: string;
}) {
  const reqId = params.requestId ?? `amzn1.echo-api.request.${crypto.randomUUID()}`;
  const appId = params.applicationId ?? SKILL_ID;
  const alexaUserId = params.alexaUserId ?? 'amzn1.ask.account.ALICE';

  const requestObj =
    params.requestType === 'IntentRequest'
      ? {
          type: 'IntentRequest',
          requestId: reqId,
          timestamp: new Date().toISOString(),
          locale: params.locale ?? 'en-IN',
          intent: {
            name: params.intentName ?? 'GeneralQueryIntent',
            confirmationStatus: 'NONE',
            slots: params.slots ?? {},
          },
        }
      : {
          type: params.requestType,
          requestId: reqId,
          timestamp: new Date().toISOString(),
          locale: params.locale ?? 'en-IN',
          ...(params.requestType === 'SessionEndedRequest' ? { reason: 'USER_INITIATED' } : {}),
        };

  return {
    version: '1.0',
    session: {
      new: !params.sessionAttributes,
      sessionId: params.sessionId ?? 'amzn1.echo-api.session.test-1',
      application: { applicationId: appId },
      attributes: params.sessionAttributes ?? {},
      user: {
        userId: alexaUserId,
        ...(params.accessToken ? { accessToken: params.accessToken } : {}),
      },
    },
    context: {
      System: {
        application: { applicationId: appId },
        user: {
          userId: alexaUserId,
          ...(params.accessToken ? { accessToken: params.accessToken } : {}),
        },
        apiEndpoint: 'https://api.eu.amazonalexa.com',
        apiAccessToken: 'mock-alexa-api-access-token',
      },
    },
    request: requestObj,
  };
}

async function registerAndLinkUser(
  app: ReturnType<typeof createApp>,
  email: string,
): Promise<{ jwt: string; oauthAccessToken: string }> {
  const reg = await request(app).post('/api/v1/auth/register').send({
    email,
    password: 'StrongPassword123',
    displayName: email.split('@')[0],
  });
  const jwt = reg.body.data.tokens.accessToken as string;

  const verifier = crypto.randomBytes(40).toString('base64url');
  const challenge = computePkceS256Challenge(verifier);
  const page = await request(app).get('/oauth/authorize').query({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    state: 'alexa-state-ok',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  const csrf = /name="csrf_token"\s+value="([^"]+)"/.exec(page.text)?.[1] ?? '';
  const approved = await request(app)
    .post('/oauth/authorize')
    .set('Cookie', page.headers['set-cookie'] as string[])
    .type('form')
    .send({
      csrf_token: csrf,
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      state: 'alexa-state-ok',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      email,
      password: 'StrongPassword123',
      decision: 'approve',
    });
  const code = new URL(approved.headers.location as string).searchParams.get('code')!;
  const basic = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`;
  const tok = await request(app)
    .post('/oauth/token')
    .set('Authorization', basic)
    .type('form')
    .send({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    });

  return { jwt, oauthAccessToken: tok.body.access_token as string };
}

function buildTestEnv() {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '3001',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
    DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
    REDIS_URL: 'redis://localhost:6379',
    ALEXA_SKILL_ID: SKILL_ID,
    OAUTH_ALEXA_CLIENT_ID: CLIENT_ID,
    OAUTH_ALEXA_CLIENT_SECRET: CLIENT_SECRET,
    OAUTH_ALLOWED_REDIRECT_URIS: REDIRECT_URI,
    GEMINI_API_KEY: 'test-key',
  });
}

describe('Phase 7 – Alexa Custom Skill Endpoint (/api/v1/alexa/request) & Security', () => {
  it('enforces Alexa signature verification, skill ID allowlist, malformed JSON rejection, and requestId replay protection', async () => {
    // 1. With verifySignature: true, unsigned request MUST be rejected with 400
    const strictApp = createApp({
      env: buildTestEnv(),
      logger: silentLogger,
      healthDeps: {
        checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 1 }),
        checkRedis: async () => ({ connected: true, latencyMs: 1 }),
      },
      alexaDeps: { verifySignature: true, verifyTimestamp: true },
    });

    const unsignedRes = await request(strictApp)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(buildAlexaEnvelope({ requestType: 'LaunchRequest' })));
    expect(unsignedRes.status).toBe(400);

    // 2. With signature bypassed for unit testing, skill ID mismatch & replay & malformed JSON are still enforced
    const testApp = createApp({
      env: buildTestEnv(),
      logger: silentLogger,
      healthDeps: {
        checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 1 }),
        checkRedis: async () => ({ connected: true, latencyMs: 1 }),
      },
      alexaDeps: { verifySignature: false, verifyTimestamp: false, enableProgressiveResponses: false },
    });

    const badSkill = await request(testApp)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify(
          buildAlexaEnvelope({
            requestType: 'LaunchRequest',
            applicationId: 'amzn1.ask.skill.wrong-skill-id',
          }),
        ),
      );
    expect(badSkill.status).toBe(403);

    const malformed = await request(testApp)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send('{not-valid-json');
    expect(malformed.status).toBe(400);

    // Replay attack: identical requestId rejected on second submission
    const fixedReqId = `amzn1.echo-api.request.replay-${crypto.randomUUID()}`;
    const envPayload = JSON.stringify(
      buildAlexaEnvelope({ requestType: 'LaunchRequest', requestId: fixedReqId }),
    );
    const first = await request(testApp)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(envPayload);
    expect(first.status).toBe(200);

    const replay = await request(testApp)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(envPayload);
    expect(replay.status).toBe(400);
  });

  it('prompts LinkAccount card for unlinked Alexa users and executes full linked conversation, tools, continuation, mode switch, locales, and unlink', async () => {
    const progressiveCalls: string[] = [];
    const progressiveFetch = vi.fn(async (url: string | URL | Request): Promise<Response> => {
      progressiveCalls.push(String(url));
      return new Response('', { status: 204 });
    });

    let geminiTurn = 0;
    const mockGemini: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        geminiTurn += 1;
        if (params.prompt.toLowerCase().includes('long explanation')) {
          const longText = Array.from(
            { length: 22 },
            (_, i) => `Detail ${i + 1} explains how orbital resonance stabilizes planetary systems over millions of years.`,
          ).join(' ');
          return { text: longText, model: params.model, durationMs: 30 };
        }
        return {
          text: `AIES response #${geminiTurn}: ${params.prompt}`,
          model: params.model,
          durationMs: 25,
          usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 14, totalTokenCount: 54 },
        };
      }),
    };

    const app = createApp({
      env: buildTestEnv(),
      logger: silentLogger,
      healthDeps: {
        checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 1 }),
        checkRedis: async () => ({ connected: true, latencyMs: 1 }),
      },
      aiDeps: { geminiClient: mockGemini },
      alexaDeps: {
        verifySignature: false,
        verifyTimestamp: false,
        progressiveFetchFn: progressiveFetch as typeof globalThis.fetch,
        enableProgressiveResponses: true,
      },
    });

    // 1. Unlinked user receives LinkAccount card
    const unlinked = await request(app)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(buildAlexaEnvelope({ requestType: 'LaunchRequest' })));
    expect(unlinked.status).toBe(200);
    expect(unlinked.body.response.card.type).toBe('LinkAccount');
    expect(unlinked.body.response.shouldEndSession).toBe(true);

    // 2. Link Alice & Bob separately via full OAuth 2.0 PKCE S256 flow
    const alice = await registerAndLinkUser(app, 'alice-alexa@example.com');
    const bob = await registerAndLinkUser(app, 'bob-alexa@example.com');

    // 3. Linked LaunchRequest in en-IN and hi-IN
    const launchEn = await request(app)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify(
          buildAlexaEnvelope({
            requestType: 'LaunchRequest',
            accessToken: alice.oauthAccessToken,
            locale: 'en-IN',
          }),
        ),
      );
    expect(launchEn.status).toBe(200);
    expect(launchEn.body.response.outputSpeech.ssml).toContain('Welcome to My AI');
    expect(launchEn.body.response.shouldEndSession).toBe(false);

    const launchHi = await request(app)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify(
          buildAlexaEnvelope({
            requestType: 'LaunchRequest',
            accessToken: alice.oauthAccessToken,
            locale: 'hi-IN',
          }),
        ),
      );
    expect(launchHi.status).toBe(200);
    expect(launchHi.body.response.outputSpeech.ssml).toContain('माय एआई');

    // 4. GeneralQueryIntent triggers Progressive Response + ConversationService + returns aiesSessionId
    const q1 = await request(app)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify(
          buildAlexaEnvelope({
            requestType: 'IntentRequest',
            intentName: 'GeneralQueryIntent',
            slots: { query: { name: 'query', value: 'give me a long explanation of orbits' } },
            accessToken: alice.oauthAccessToken,
          }),
        ),
      );
    expect(q1.status).toBe(200);
    expect(q1.body.sessionAttributes.aiesSessionId).toBeDefined();
    expect(q1.body.sessionAttributes.hasMoreChunks).toBe(true);
    expect(progressiveCalls.some((u) => u.includes('/v1/directives'))).toBe(true);

    // 5. ContinueIntent serves chunk 2 from VoiceContinuationManager (no extra Gemini call!)
    const prevGeminiCalls = (mockGemini.generateContent as ReturnType<typeof vi.fn>).mock.calls.length;
    const cont = await request(app)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify(
          buildAlexaEnvelope({
            requestType: 'IntentRequest',
            intentName: 'ContinueIntent',
            accessToken: alice.oauthAccessToken,
            sessionAttributes: q1.body.sessionAttributes,
          }),
        ),
      );
    expect(cont.status).toBe(200);
    expect(cont.body.response.outputSpeech.ssml).toContain('<speak>');
    expect((mockGemini.generateContent as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      prevGeminiCalls,
    );

    // 6. ChangeResponseModeIntent switches session mode
    const modeRes = await request(app)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify(
          buildAlexaEnvelope({
            requestType: 'IntentRequest',
            intentName: 'ChangeResponseModeIntent',
            slots: { mode: { name: 'mode', value: 'concise' } },
            accessToken: alice.oauthAccessToken,
            sessionAttributes: cont.body.sessionAttributes,
          }),
        ),
      );
    expect(modeRes.status).toBe(200);
    expect(modeRes.body.sessionAttributes.responseMode).toBe('CONCISE');

    // 7. WeatherIntent, CurrencyIntent, CryptoIntent, HelpIntent, FallbackIntent, StopIntent
    for (const intent of [
      { intentName: 'WeatherIntent', slots: { location: { name: 'location', value: 'Chennai' } } },
      {
        intentName: 'CurrencyIntent',
        slots: {
          amount: { name: 'amount', value: '500' },
          sourceCurrency: { name: 'sourceCurrency', value: 'USD' },
          targetCurrency: { name: 'targetCurrency', value: 'INR' },
        },
      },
      { intentName: 'CryptoIntent', slots: { coin: { name: 'coin', value: 'bitcoin' } } },
      { intentName: 'AMAZON.HelpIntent', slots: {} },
      { intentName: 'AMAZON.FallbackIntent', slots: {} },
    ]) {
      const r = await request(app)
        .post('/api/v1/alexa/request')
        .set('Content-Type', 'application/json')
        .send(
          JSON.stringify(
            buildAlexaEnvelope({
              requestType: 'IntentRequest',
              intentName: intent.intentName,
              slots: intent.slots,
              accessToken: alice.oauthAccessToken,
              sessionAttributes: modeRes.body.sessionAttributes,
            }),
          ),
        );
      expect(r.status).toBe(200);
      expect(r.body.response.outputSpeech.ssml).toMatch(/^<speak>.*<\/speak>$/);
    }

    // 8. Verify cross-user isolation: Bob has 0 sessions while Alice has 1 session
    const bobSessions = await request(app)
      .get('/api/v1/chat/sessions')
      .set('Authorization', `Bearer ${bob.jwt}`);
    expect(bobSessions.body.data).toHaveLength(0);

    const aliceSessions = await request(app)
      .get('/api/v1/chat/sessions')
      .set('Authorization', `Bearer ${alice.jwt}`);
    expect(aliceSessions.body.data).toHaveLength(1);

    // 9. Unlinking Alice immediately invalidates her Alexa OAuth token
    const unlinkRes = await request(app)
      .post('/api/v1/alexa/unlink')
      .set('Authorization', `Bearer ${alice.jwt}`);
    expect(unlinkRes.status).toBe(200);

    const afterUnlink = await request(app)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify(
          buildAlexaEnvelope({
            requestType: 'LaunchRequest',
            accessToken: alice.oauthAccessToken,
          }),
        ),
      );
    expect(afterUnlink.status).toBe(200);
    expect(afterUnlink.body.response.card.type).toBe('LinkAccount');
  });

  it('logs exact safe failure reasons (missing/invalid/expired/revoked/link_not_found) without leaking tokens and preserves access-token grace during refresh rotation', async () => {
    let clockMs = Date.UTC(2026, 11, 13, 8, 0, 0);
    const now = () => clockMs;

    const warnLogs: Array<Record<string, unknown>> = [];
    const spyLogger = {
      info: vi.fn(),
      debug: vi.fn(),
      error: vi.fn(),
      warn: vi.fn((obj: Record<string, unknown>) => {
        warnLogs.push(obj);
      }),
    } as unknown as Logger;

    const authStore = new InMemoryAuthStore(now);
    const env = parseEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
      REDIS_URL: 'redis://localhost:6379',
      ALEXA_SKILL_ID: SKILL_ID,
      ALEXA_VERIFY_SIGNATURE: 'false',
      OAUTH_ALEXA_CLIENT_ID: CLIENT_ID,
      OAUTH_ALEXA_CLIENT_SECRET: CLIENT_SECRET,
      OAUTH_ALLOWED_REDIRECT_URIS: REDIRECT_URI,
      OAUTH_ACCESS_TOKEN_TTL_SECONDS: '3600',
      GEMINI_API_KEY: 'test-key',
    });

    const app = createApp({
      env,
      logger: spyLogger,
      healthDeps: {
        checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 1 }),
        checkRedis: async () => ({ connected: true, latencyMs: 1 }),
      },
      authDeps: { authStore, now },
      alexaDeps: {
        verifySignature: false,
        verifyTimestamp: false,
        enableProgressiveResponses: false,
      },
    });

    // Register & link user via full OAuth PKCE S256 flow
    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'diag@example.com',
      password: 'DiagPassword123',
      displayName: 'Diag User',
    });
    const userId = reg.body.data.user.id as string;

    const verifier = crypto.randomBytes(40).toString('base64url');
    const challenge = computePkceS256Challenge(verifier);
    const page = await request(app).get('/oauth/authorize').query({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      state: 'diag-state-1',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    const csrf = /name="csrf_token"\s+value="([^"]+)"/.exec(page.text)?.[1] ?? '';
    const approved = await request(app)
      .post('/oauth/authorize')
      .set('Cookie', page.headers['set-cookie'] as string[])
      .type('form')
      .send({
        csrf_token: csrf,
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        state: 'diag-state-1',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        email: 'diag@example.com',
        password: 'DiagPassword123',
        decision: 'approve',
      });
    const code = new URL(approved.headers.location as string).searchParams.get('code')!;
    const basic = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`;
    const tok1 = await request(app)
      .post('/oauth/token')
      .set('Authorization', basic)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
      });
    expect(tok1.status).toBe(200);
    const accessToken1 = tok1.body.access_token as string;
    const refreshToken1 = tok1.body.refresh_token as string;

    const invokeLaunch = (token?: string, alexaUserId = 'amzn1.ask.account.DIAG') =>
      request(app)
        .post('/api/v1/alexa/request')
        .set('Content-Type', 'application/json')
        .send(
          JSON.stringify(
            buildAlexaEnvelope({
              requestType: 'LaunchRequest',
              accessToken: token,
              alexaUserId,
            }),
          ),
        );

    // 1. access_token_missing
    const rMissing = await invokeLaunch(undefined);
    expect(rMissing.body.response.card.type).toBe('LinkAccount');
    expect(warnLogs.some((l) => l.event === 'alexa_auth_unlinked' && l.reason === 'access_token_missing')).toBe(true);

    // 2. access_token_invalid (unknown token)
    const bogusToken = 'aies_oat_UNKNOWN_SECRET_VALUE_999';
    const rInvalid = await invokeLaunch(bogusToken);
    expect(rInvalid.body.response.card.type).toBe('LinkAccount');
    expect(warnLogs.some((l) => l.event === 'alexa_auth_unlinked' && l.reason === 'access_token_invalid')).toBe(true);

    // 3. Proactive refresh rotation at +55 min: BOTH new token AND still-unexpired prior token work!
    clockMs += 55 * 60 * 1000;
    const tok2 = await request(app)
      .post('/oauth/token')
      .set('Authorization', basic)
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: refreshToken1 });
    expect(tok2.status).toBe(200);
    const accessToken2 = tok2.body.access_token as string;

    const rGracePrior = await invokeLaunch(accessToken1);
    expect(rGracePrior.status).toBe(200);
    expect(rGracePrior.body.response.card).toBeUndefined();
    expect(rGracePrior.body.response.shouldEndSession).toBe(false);

    const rNewToken = await invokeLaunch(accessToken2);
    expect(rNewToken.status).toBe(200);
    expect(rNewToken.body.response.card).toBeUndefined();

    // 4. Empty string in context.System.user.accessToken falls back to session.user.accessToken
    const envWithEmptyCtx = buildAlexaEnvelope({
      requestType: 'LaunchRequest',
      accessToken: accessToken2,
      alexaUserId: 'amzn1.ask.account.DIAG',
    });
    envWithEmptyCtx.context.System.user.accessToken = '';
    const rEmptyFallback = await request(app)
      .post('/api/v1/alexa/request')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(envWithEmptyCtx));
    expect(rEmptyFallback.status).toBe(200);
    expect(rEmptyFallback.body.response.card).toBeUndefined();

    // 5. access_token_expired (advance +10 min so accessToken1 is now 65 min old > 60 min TTL)
    clockMs += 10 * 60 * 1000;
    const rExpired = await invokeLaunch(accessToken1);
    expect(rExpired.body.response.card.type).toBe('LinkAccount');
    expect(warnLogs.some((l) => l.event === 'alexa_auth_unlinked' && l.reason === 'access_token_expired')).toBe(true);

    // 6. account_link_not_found (inactive user account)
    await authStore.setUserActive(userId, false);
    const rInactive = await invokeLaunch(accessToken2);
    expect(rInactive.body.response.card.type).toBe('LinkAccount');
    expect(warnLogs.some((l) => l.event === 'alexa_auth_unlinked' && l.reason === 'account_link_not_found')).toBe(true);
    await authStore.setUserActive(userId, true);

    // 7. Refresh-token reuse detection STILL revokes entire token family -> access_token_revoked!
    const reuseAttempt = await request(app)
      .post('/oauth/token')
      .set('Authorization', basic)
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: refreshToken1 });
    expect(reuseAttempt.status).toBe(400);
    expect(reuseAttempt.body.error).toBe('invalid_grant');

    const rRevoked = await invokeLaunch(accessToken2);
    expect(rRevoked.body.response.card.type).toBe('LinkAccount');
    expect(warnLogs.some((l) => l.event === 'alexa_auth_unlinked' && l.reason === 'access_token_revoked')).toBe(true);

    // 8. Verify NO raw access/refresh token ever appeared in any diagnostic log!
    const allLogs = JSON.stringify(warnLogs);
    expect(allLogs).not.toContain(accessToken1);
    expect(allLogs).not.toContain(accessToken2);
    expect(allLogs).not.toContain(refreshToken1);
    expect(allLogs).not.toContain(bogusToken);
  });

  it('preserves SearchQuery slot text, routes voice primary to fastModel (gemini-3.5-flash-lite), and maps short Alexa queries to GENERAL_QUESTION instead of UNKNOWN', async () => {
    const capturedPrompts: Array<{ model: string; prompt: string; timeoutMs: number }> = [];
    const infoLogs: Array<Record<string, unknown>> = [];
    const spyLogger = {
      info: vi.fn((obj: Record<string, unknown>) => {
        infoLogs.push(obj);
      }),
      debug: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    } as unknown as Logger;

    const fakeGemini: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        capturedPrompts.push({
          model: params.model,
          prompt: params.prompt,
          timeoutMs: params.timeoutMs,
        });
        return {
          text: 'Photosynthesis converts sunlight, water, and carbon dioxide into glucose and oxygen.',
          model: params.model,
          durationMs: 42,
          usageMetadata: { promptTokenCount: 95, candidatesTokenCount: 25, totalTokenCount: 120 },
        };
      }),
    };

    const env = parseEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
      REDIS_URL: 'redis://localhost:6379',
      ALEXA_SKILL_ID: SKILL_ID,
      ALEXA_VERIFY_SIGNATURE: 'false',
      OAUTH_ALEXA_CLIENT_ID: CLIENT_ID,
      OAUTH_ALEXA_CLIENT_SECRET: CLIENT_SECRET,
      OAUTH_ALLOWED_REDIRECT_URIS: REDIRECT_URI,
      GEMINI_API_KEY: 'test-key',
    });

    const app = createApp({
      env,
      logger: spyLogger,
      healthDeps: {
        checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 1 }),
        checkRedis: async () => ({ connected: true, latencyMs: 1 }),
      },
      aiDeps: { geminiClient: fakeGemini },
      alexaDeps: {
        verifySignature: false,
        verifyTimestamp: false,
        enableProgressiveResponses: false,
      },
    });

    const user = await registerAndLinkUser(app, 'voice-intent@example.com');

    const regressionCases: Array<{
      label: string;
      intentName: string;
      slots: Record<string, { name: string; value: string }>;
      locale: string;
      expectedPromptPart: string;
      expectedIntent: string;
    }> = [
      {
        label: 'Who discovered gravity?',
        intentName: 'WhoQuestionIntent',
        slots: { subject: { name: 'subject', value: 'gravity' } },
        locale: 'en-IN',
        expectedPromptPart: 'gravity',
        expectedIntent: 'KNOWLEDGE_QUERY',
      },
      {
        label: 'Who invented the telephone?',
        intentName: 'WhoQuestionIntent',
        slots: { subject: { name: 'subject', value: 'the telephone' } },
        locale: 'en-IN',
        expectedPromptPart: 'the telephone',
        expectedIntent: 'KNOWLEDGE_QUERY',
      },
      {
        label: 'Who created the internet?',
        intentName: 'WhoQuestionIntent',
        slots: { subject: { name: 'subject', value: 'the internet' } },
        locale: 'en-US',
        expectedPromptPart: 'the internet',
        expectedIntent: 'KNOWLEDGE_QUERY',
      },
      {
        label: 'What is photosynthesis?',
        intentName: 'WhatQuestionIntent',
        slots: { topic: { name: 'topic', value: 'photosynthesis' } },
        locale: 'en-IN',
        expectedPromptPart: 'What is photosynthesis?',
        expectedIntent: 'KNOWLEDGE_QUERY',
      },
      {
        label: 'Why is the sky blue?',
        intentName: 'WhyQuestionIntent',
        slots: { topic: { name: 'topic', value: 'the sky blue' } },
        locale: 'en-IN',
        expectedPromptPart: 'Explain why the sky blue.',
        expectedIntent: 'EXPLANATION',
      },
      {
        label: 'How does machine learning work?',
        intentName: 'HowQuestionIntent',
        slots: { topic: { name: 'topic', value: 'machine learning work' } },
        locale: 'en-IN',
        expectedPromptPart: 'Explain how machine learning work.',
        expectedIntent: 'EXPLANATION',
      },
      {
        label: 'Explain artificial intelligence.',
        intentName: 'ExplainTopicIntent',
        slots: { topic: { name: 'topic', value: 'artificial intelligence' } },
        locale: 'en-US',
        expectedPromptPart: 'Explain artificial intelligence.',
        expectedIntent: 'EXPLANATION',
      },
      {
        label: 'Solve quadratic equations (GeneralQueryIntent)',
        intentName: 'GeneralQueryIntent',
        slots: { query: { name: 'query', value: 'quadratic equations' } },
        locale: 'en-IN',
        expectedPromptPart: 'quadratic equations',
        expectedIntent: 'GENERAL_QUESTION',
      },
    ];

    let attrs: Record<string, unknown> | undefined;
    for (const [idx, tc] of regressionCases.entries()) {
      const res = await request(app)
        .post('/api/v1/alexa/request')
        .set('Content-Type', 'application/json')
        .send(
          JSON.stringify(
            buildAlexaEnvelope({
              requestType: 'IntentRequest',
              intentName: tc.intentName,
              slots: tc.slots,
              locale: tc.locale,
              accessToken: user.oauthAccessToken,
              sessionAttributes: attrs,
            }),
          ),
        );

      expect(res.status, tc.label).toBe(200);
      expect(res.body.response.card?.type, tc.label).toBe('Simple');
      expect(res.body.response.shouldEndSession, tc.label).toBe(false);
      attrs = res.body.sessionAttributes as Record<string, unknown>;

      const promptRecord = capturedPrompts[idx];
      expect(promptRecord?.prompt, tc.label).toContain(tc.expectedPromptPart);
      expect(promptRecord?.model, tc.label).toBe('gemini-3.5-flash-lite');
      expect(promptRecord?.timeoutMs, tc.label).toBeLessThanOrEqual(6000);

      const turnLogs = infoLogs.filter((l) => l.event === 'alexa_turn_completed');
      const turnLog = turnLogs[idx];
      expect(turnLog?.intent, tc.label).toBe(tc.expectedIntent);
      expect(turnLog?.intent, tc.label).not.toBe('UNKNOWN');
      expect(turnLog?.selectedModel, tc.label).toBe('gemini-3.5-flash-lite');
      expect(turnLog?.responseStatus, tc.label).toBe('success');
    }

    // Verify safe HTTP diagnostics captured locale, intentName, and hasQuerySlot without logging raw slot text
    const httpLogs = infoLogs.filter((l) => l.event === 'alexa_http_request');
    expect(httpLogs).toHaveLength(regressionCases.length);
    expect(httpLogs[0]).toMatchObject({
      locale: 'en-IN',
      intentName: 'WhoQuestionIntent',
      hasQuerySlot: true,
    });
    expect(httpLogs[3]).toMatchObject({
      locale: 'en-IN',
      intentName: 'WhatQuestionIntent',
      hasQuerySlot: true,
    });
    expect(httpLogs[4]).toMatchObject({
      locale: 'en-IN',
      intentName: 'WhyQuestionIntent',
      hasQuerySlot: true,
    });
    expect(httpLogs[5]).toMatchObject({
      locale: 'en-IN',
      intentName: 'HowQuestionIntent',
      hasQuerySlot: true,
    });
    expect(httpLogs[6]).toMatchObject({
      locale: 'en-US',
      intentName: 'ExplainTopicIntent',
      hasQuerySlot: true,
    });
    expect(JSON.stringify(httpLogs)).not.toContain('photosynthesis');
    expect(JSON.stringify(httpLogs)).not.toContain('the telephone');
    expect(JSON.stringify(httpLogs)).not.toContain('machine learning');
  });
});
