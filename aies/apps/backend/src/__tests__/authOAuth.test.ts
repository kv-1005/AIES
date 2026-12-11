import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { parseEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import { computePkceS256Challenge } from '../oauth/oauthService.js';

const silentLogger = createLogger('silent', 'test');
const REDIRECT_URI = 'https://pitangui.amazon.com/api/skill/link/M2TESTVENDOR';
const CLIENT_ID = 'aies-alexa-skill';
const CLIENT_SECRET = 's'.repeat(28);

function buildTestApp(now?: () => number) {
  const env = parseEnv({
    NODE_ENV: 'test',
    PORT: '3001',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
    DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
    REDIS_URL: 'redis://localhost:6379',
    OAUTH_ALEXA_CLIENT_ID: CLIENT_ID,
    OAUTH_ALEXA_CLIENT_SECRET: CLIENT_SECRET,
    OAUTH_ALLOWED_REDIRECT_URIS: REDIRECT_URI,
    OAUTH_CODE_TTL_SECONDS: '120',
    GEMINI_API_KEY: 'test-key',
  });

  return createApp({
    env,
    logger: silentLogger,
    healthDeps: {
      checkPostgres: async () => ({ connected: true, pgvectorEnabled: true, latencyMs: 1 }),
      checkRedis: async () => ({ connected: true, latencyMs: 1 }),
    },
    authDeps: { now },
    alexaDeps: { verifySignature: false, verifyTimestamp: false },
  });
}

function extractHiddenCsrf(html: string): string {
  const match = /name="csrf_token"\s+value="([^"]+)"/.exec(html);
  return match?.[1] ?? '';
}

describe('Phase 7 – User Auth & OAuth 2.0 Authorization Server (PKCE S256)', () => {
  it('supports registration, login anti-enumeration, /me, refresh rotation, reuse detection, and logout', async () => {
    const app = buildTestApp();

    // Register user
    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'alice@example.com',
      password: 'StrongPassword123',
      displayName: 'Alice',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.data.user.email).toBe('alice@example.com');
    expect(reg.body.data.user.passwordHash).toBeUndefined();
    const { accessToken, refreshToken } = reg.body.data.tokens as {
      accessToken: string;
      refreshToken: string;
    };

    // Duplicate email rejected with 409
    const dup = await request(app).post('/api/v1/auth/register').send({
      email: 'alice@example.com',
      password: 'StrongPassword123',
      displayName: 'Alice 2',
    });
    expect(dup.status).toBe(409);

    // Anti-enumeration: identical generic 401 for wrong email vs wrong password
    const badEmail = await request(app).post('/api/v1/auth/login').send({
      email: 'nobody@example.com',
      password: 'StrongPassword123',
    });
    const badPass = await request(app).post('/api/v1/auth/login').send({
      email: 'alice@example.com',
      password: 'WrongPassword999',
    });
    expect(badEmail.status).toBe(401);
    expect(badPass.status).toBe(401);
    expect(badEmail.body.error.message).toBe(badPass.body.error.message);

    // /me works with issued access token
    const me = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe('alice@example.com');

    // Refresh token rotation
    const rotated = await request(app).post('/api/v1/auth/refresh').send({ refreshToken });
    expect(rotated.status).toBe(200);
    const secondRefresh = rotated.body.data.refreshToken as string;
    expect(secondRefresh).not.toBe(refreshToken);

    // Reuse of already-rotated refresh token -> 401 AND revokes entire token family (secondRefresh now fails!)
    const reuseAttempt = await request(app).post('/api/v1/auth/refresh').send({ refreshToken });
    expect(reuseAttempt.status).toBe(401);
    expect(reuseAttempt.body.error.code).toBe('REFRESH_TOKEN_REUSED');

    const familyRevokedCheck = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: secondRefresh });
    expect(familyRevokedCheck.status).toBe(401);

    // Fresh login + logout
    const login2 = await request(app).post('/api/v1/auth/login').send({
      email: 'alice@example.com',
      password: 'StrongPassword123',
    });
    expect(login2.status).toBe(200);
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${login2.body.data.tokens.accessToken}`)
      .send({ refreshToken: login2.body.data.tokens.refreshToken });
    expect(logoutRes.status).toBe(200);

    const afterLogoutRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: login2.body.data.tokens.refreshToken });
    expect(afterLogoutRefresh.status).toBe(401);
  });

  it('completes OAuth 2.0 Authorization Code Grant with PKCE S256, CSRF protection, code replay prevention, refresh rotation, and revocation', async () => {
    const app = buildTestApp();

    // Seed user
    await request(app).post('/api/v1/auth/register').send({
      email: 'bob@example.com',
      password: 'SecurePassword456',
      displayName: 'Bob',
    });

    const verifier = crypto.randomBytes(40).toString('base64url');
    const challenge = computePkceS256Challenge(verifier);
    const state = 'amazon-alexa-state-xyz123';

    // Reject unregistered redirect_uri (exact allowlist enforcement)
    const badRedirect = await request(app).get('/oauth/authorize').query({
      client_id: CLIENT_ID,
      redirect_uri: 'https://evil.example.com/callback',
      response_type: 'code',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    expect(badRedirect.status).toBe(400);
    expect(badRedirect.body.error).toBe('invalid_request');

    // Reject missing PKCE S256
    const noPkce = await request(app).get('/oauth/authorize').query({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      state,
    });
    expect(noPkce.status).toBe(400);

    // Valid GET /oauth/authorize returns mobile-friendly HTML + CSRF cookie
    const authPage = await request(app).get('/oauth/authorize').query({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: 'alexa:voice assistant:read',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    expect(authPage.status).toBe(200);
    expect(authPage.text).toContain('viewport');
    expect(authPage.text).toContain('AIES Account Linking');
    const csrfToken = extractHiddenCsrf(authPage.text);
    expect(csrfToken.length).toBeGreaterThan(10);
    const cookies = authPage.headers['set-cookie'] as string[];
    expect(cookies?.length).toBeGreaterThan(0);

    // CSRF mismatch rejected with 403
    const badCsrf = await request(app)
      .post('/oauth/authorize')
      .set('Cookie', cookies)
      .type('form')
      .send({
        csrf_token: 'tampered-csrf',
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        scope: 'alexa:voice assistant:read',
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        email: 'bob@example.com',
        password: 'SecurePassword456',
        decision: 'approve',
      });
    expect(badCsrf.status).toBe(403);

    // Valid approval redirects with code + state
    const approved = await request(app)
      .post('/oauth/authorize')
      .set('Cookie', cookies)
      .type('form')
      .send({
        csrf_token: csrfToken,
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        scope: 'alexa:voice assistant:read',
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        email: 'bob@example.com',
        password: 'SecurePassword456',
        decision: 'approve',
      });
    expect(approved.status).toBe(302);
    const loc = new URL(approved.headers.location as string);
    expect(loc.origin + loc.pathname).toBe(REDIRECT_URI);
    expect(loc.searchParams.get('state')).toBe(state);
    const authCode = loc.searchParams.get('code')!;
    expect(authCode).toBeTruthy();

    const basicHeader = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`;

    // Wrong PKCE verifier rejected
    const badVerifier = await request(app)
      .post('/oauth/token')
      .set('Authorization', basicHeader)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: REDIRECT_URI,
        code_verifier: 'wrong-verifier-that-is-at-least-43-characters-long-12345',
      });
    expect(badVerifier.status).toBe(400);
    expect(badVerifier.body.error).toBe('invalid_grant');

    // Valid token exchange (meets Amazon's 4.5s requirement)
    const tokenStart = performance.now();
    const tokenRes = await request(app)
      .post('/oauth/token')
      .set('Authorization', basicHeader)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
      });
    expect(performance.now() - tokenStart).toBeLessThan(4500);
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.body.token_type).toBe('Bearer');
    expect(tokenRes.body.access_token).toBeTruthy();
    expect(tokenRes.body.refresh_token).toBeTruthy();
    expect(tokenRes.body.scope).toBe('alexa:voice assistant:read');

    const rt1 = tokenRes.body.refresh_token as string;

    // Authorization code replay rejected AND revokes user tokens!
    const replayCode = await request(app)
      .post('/oauth/token')
      .set('Authorization', basicHeader)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
      });
    expect(replayCode.status).toBe(400);
    expect(replayCode.body.error).toBe('invalid_grant');

    // Refresh token issued before replay was revoked as defense-in-depth!
    const revokedByReplay = await request(app)
      .post('/oauth/token')
      .set('Authorization', basicHeader)
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: rt1 });
    expect(revokedByReplay.status).toBe(400);

    // Issue a fresh OAuth grant to verify normal refresh rotation + reuse detection + /oauth/revoke
    const page2 = await request(app).get('/oauth/authorize').query({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      state: 'state-2',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    const approved2 = await request(app)
      .post('/oauth/authorize')
      .set('Cookie', page2.headers['set-cookie'] as string[])
      .type('form')
      .send({
        csrf_token: extractHiddenCsrf(page2.text),
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        state: 'state-2',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        email: 'bob@example.com',
        password: 'SecurePassword456',
        decision: 'approve',
      });
    const code2 = new URL(approved2.headers.location as string).searchParams.get('code')!;
    const tok2 = await request(app)
      .post('/oauth/token')
      .set('Authorization', basicHeader)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: code2,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
      });
    expect(tok2.status).toBe(200);

    const ref2 = await request(app)
      .post('/oauth/token')
      .set('Authorization', basicHeader)
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: tok2.body.refresh_token });
    expect(ref2.status).toBe(200);
    expect(ref2.body.refresh_token).not.toBe(tok2.body.refresh_token);

    // Revoke via POST /oauth/revoke
    const revokeRes = await request(app)
      .post('/oauth/revoke')
      .set('Authorization', basicHeader)
      .type('form')
      .send({ token: ref2.body.refresh_token });
    expect(revokeRes.status).toBe(200);

    const postRevokeRefresh = await request(app)
      .post('/oauth/token')
      .set('Authorization', basicHeader)
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: ref2.body.refresh_token });
    expect(postRevokeRefresh.status).toBe(400);

    // Legal pages required for Alexa Developer Console Account Linking
    const privacy = await request(app).get('/legal/privacy');
    expect(privacy.status).toBe(200);
    expect(privacy.text).toContain('AIES – Privacy Policy');
    const terms = await request(app).get('/legal/terms');
    expect(terms.status).toBe(200);
    expect(terms.text).toContain('AIES – Terms of Use');
  });

  it('returns 503 server_error (NOT 400 invalid_grant) on transient DB failure so Amazon Alexa does not unlink users', async () => {
    const brokenOAuthStore = {
      getClient: async () => {
        throw new Error('PostgreSQL connection timeout');
      },
    } as never;

    const env = parseEnv({
      NODE_ENV: 'test',
      PORT: '3001',
      JWT_ACCESS_SECRET: 'a'.repeat(32),
      JWT_REFRESH_SECRET: 'b'.repeat(32),
      APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
      DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
      REDIS_URL: 'redis://localhost:6379',
      OAUTH_ALEXA_CLIENT_ID: CLIENT_ID,
      OAUTH_ALEXA_CLIENT_SECRET: CLIENT_SECRET,
      OAUTH_ALLOWED_REDIRECT_URIS: REDIRECT_URI,
      GEMINI_API_KEY: 'test-key',
    });

    const app = createApp({
      env,
      logger: silentLogger,
      healthDeps: {
        checkPostgres: async () => ({ connected: false, pgvectorEnabled: false, latencyMs: 3000 }),
        checkRedis: async () => ({ connected: true, latencyMs: 1 }),
      },
      authDeps: { oauthStore: brokenOAuthStore },
      alexaDeps: { verifySignature: false, verifyTimestamp: false },
    });

    const basicHeader = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`;
    const res = await request(app)
      .post('/oauth/token')
      .set('Authorization', basicHeader)
      .type('form')
      .send({ grant_type: 'refresh_token', refresh_token: 'aies_ort_any_valid_token' });

    expect(res.status).toBe(503);
    expect(res.body.error).toBe('server_error');
  });
});
