import crypto from 'node:crypto';
import type {
  AlexaAccountLinkRecord,
  OAuthErrorResponse,
  OAuthTokenResponse,
  UserRole,
} from '@aies/shared-types';
import type { Logger } from 'pino';
import type { AuthService } from '../auth/authService.js';
import type { IAuthStore } from '../auth/authStore.js';
import { sha256Hex } from '../utils/crypto.js';
import type { IOAuthStore, StoredOAuthClient } from './oauthStore.js';

export class OAuthProtocolError extends Error {
  public readonly statusCode: number;
  public readonly oauthError: OAuthErrorResponse['error'];

  constructor(
    statusCode: number,
    oauthError: OAuthErrorResponse['error'],
    description: string,
  ) {
    super(description);
    this.name = 'OAuthProtocolError';
    this.statusCode = statusCode;
    this.oauthError = oauthError;
  }

  public toResponse(): OAuthErrorResponse {
    return {
      error: this.oauthError,
      error_description: this.message,
    };
  }
}

export function computePkceS256Challenge(codeVerifier: string): string {
  return crypto
    .createHash('sha256')
    .update(codeVerifier, 'ascii')
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface AuthorizeRequestParams {
  clientId: string;
  redirectUri: string;
  responseType: string;
  scope?: string;
  state: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
}

export interface ValidatedAuthorizeContext {
  client: StoredOAuthClient;
  redirectUri: string;
  scopes: string[];
  state: string;
  codeChallenge: string | null;
  codeChallengeMethod: 'S256' | null;
}

export interface OAuthServerConfig {
  codeTtlSeconds: number;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  defaultClient: StoredOAuthClient;
  now?: () => number;
}

export type AlexaAuthFailureReason =
  | 'access_token_missing'
  | 'access_token_invalid'
  | 'access_token_expired'
  | 'access_token_revoked'
  | 'account_link_not_found';

export interface AlexaAuthResolutionResult {
  ok: boolean;
  identity?: ResolvedAlexaIdentity;
  reason?: AlexaAuthFailureReason;
  diagnostics?: {
    hasAccessToken: boolean;
    hasAlexaUserId: boolean;
    clientId?: string;
    userId?: string;
    tokenFamilyId?: string;
    revocationReason?: string | null;
    expiredSecondsAgo?: number;
    wasRotated?: boolean;
  };
}

export interface ResolvedAlexaIdentity {
  userId: string;
  role: UserRole;
  scopes: string[];
  tokenFamilyId: string;
  link: AlexaAccountLinkRecord;
}

/**
 * RFC 6749 + RFC 7636 (PKCE S256) + RFC 7009 OAuth 2.0 Authorization Server
 * built specifically for Amazon Alexa Account Linking.
 */
export class OAuthService {
  private readonly now: () => number;

  constructor(
    private readonly oauthStore: IOAuthStore,
    private readonly authStore: IAuthStore,
    private readonly authService: AuthService,
    private readonly logger: Logger,
    private readonly config: OAuthServerConfig,
  ) {
    this.now = config.now ?? (() => Date.now());
  }

  private async resolveClient(clientId: string): Promise<StoredOAuthClient | null> {
    const dbClient = await this.oauthStore.getClient(clientId);
    if (dbClient) return dbClient;
    if (clientId === this.config.defaultClient.clientId) {
      return this.config.defaultClient;
    }
    return null;
  }

  private authenticateClient(client: StoredOAuthClient | null, clientSecret: string): StoredOAuthClient {
    if (!client || !client.isActive || !clientSecret) {
      throw new OAuthProtocolError(401, 'invalid_client', 'Client authentication failed');
    }
    const presentedHash = sha256Hex(clientSecret);
    if (!timingSafeStringEqual(presentedHash, client.clientSecretHash)) {
      throw new OAuthProtocolError(401, 'invalid_client', 'Client authentication failed');
    }
    return client;
  }

  /**
   * Validates GET/POST /oauth/authorize parameters strictly before rendering UI or issuing a code.
   */
  public async validateAuthorizeRequest(
    params: AuthorizeRequestParams,
  ): Promise<ValidatedAuthorizeContext> {
    const client = await this.resolveClient(params.clientId);
    if (!client || !client.isActive) {
      throw new OAuthProtocolError(400, 'invalid_client', 'Unknown or inactive OAuth client_id');
    }

    // Exact allowlist match on redirect_uri (prevents open redirects & token theft)
    if (!client.redirectUris.includes(params.redirectUri)) {
      throw new OAuthProtocolError(
        400,
        'invalid_request',
        'redirect_uri is not in the registered exact allowlist',
      );
    }

    if (params.responseType !== 'code') {
      throw new OAuthProtocolError(
        400,
        'unsupported_response_type',
        'Only response_type=code is supported',
      );
    }

    if (!params.state || params.state.trim().length < 4) {
      throw new OAuthProtocolError(400, 'invalid_request', 'OAuth state parameter is required');
    }

    const rawScope =
      params.scope && params.scope.trim().length > 0
        ? params.scope
        : client.allowedScopes.join(' ');
    const requestedScopes = rawScope
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (
      requestedScopes.length === 0 ||
      requestedScopes.some((s) => !client.allowedScopes.includes(s))
    ) {
      throw new OAuthProtocolError(400, 'invalid_scope', 'One or more requested scopes are invalid');
    }

    // Enforce PKCE S256 when required
    let codeChallenge: string | null = null;
    let codeChallengeMethod: 'S256' | null = null;

    if (client.requirePkce || params.codeChallenge) {
      if (!params.codeChallenge || !/^[A-Za-z0-9_-]{43,128}$/.test(params.codeChallenge)) {
        throw new OAuthProtocolError(
          400,
          'invalid_request',
          'Valid PKCE code_challenge (43-128 base64url chars) is required',
        );
      }
      if (params.codeChallengeMethod !== 'S256') {
        throw new OAuthProtocolError(
          400,
          'invalid_request',
          'PKCE code_challenge_method must be S256',
        );
      }
      codeChallenge = params.codeChallenge;
      codeChallengeMethod = 'S256';
    }

    return {
      client,
      redirectUri: params.redirectUri,
      scopes: requestedScopes,
      state: params.state.trim(),
      codeChallenge,
      codeChallengeMethod,
    };
  }

  /**
   * Authenticates the user on the mobile-friendly authorize form and issues a single-use
   * short-lived authorization code bound to PKCE S256 + redirect_uri.
   */
  public async approveAuthorization(params: {
    context: ValidatedAuthorizeContext;
    email: string;
    password: string;
  }): Promise<{ redirectUrl: string }> {
    const user = await this.authService.verifyCredentials(params.email, params.password);
    const rawCode = `aies_ac_${crypto.randomBytes(32).toString('base64url')}`;
    const codeHash = sha256Hex(rawCode);

    await this.oauthStore.saveAuthorizationCode({
      id: crypto.randomUUID(),
      codeHash,
      clientId: params.context.client.clientId,
      userId: user.id,
      redirectUri: params.context.redirectUri,
      scopes: params.context.scopes,
      codeChallenge: params.context.codeChallenge,
      codeChallengeMethod: params.context.codeChallengeMethod,
      state: params.context.state,
      expiresAt: new Date(this.now() + this.config.codeTtlSeconds * 1000).toISOString(),
      usedAt: null,
      createdAt: new Date(this.now()).toISOString(),
    });

    const redirect = new URL(params.context.redirectUri);
    redirect.searchParams.set('code', rawCode);
    redirect.searchParams.set('state', params.context.state);

    this.logger.info({ userId: user.id, clientId: params.context.client.clientId }, 'OAuth authorization code issued');
    return { redirectUrl: redirect.toString() };
  }

  public buildDeniedRedirect(redirectUri: string, state: string): string {
    const redirect = new URL(redirectUri);
    redirect.searchParams.set('error', 'access_denied');
    redirect.searchParams.set('error_description', 'The user denied account linking.');
    redirect.searchParams.set('state', state);
    return redirect.toString();
  }

  /**
   * Exchanges authorization_code (with PKCE S256 verification) or refresh_token (with rotation & reuse detection).
   */
  public async exchangeToken(params: {
    grantType: string;
    clientId: string;
    clientSecret: string;
    code?: string;
    redirectUri?: string;
    codeVerifier?: string;
    refreshToken?: string;
  }): Promise<OAuthTokenResponse> {
    const client = this.authenticateClient(
      await this.resolveClient(params.clientId),
      params.clientSecret,
    );

    if (params.grantType === 'authorization_code') {
      return this.exchangeAuthorizationCode(client, params);
    }

    if (params.grantType === 'refresh_token') {
      return this.exchangeRefreshToken(client, params.refreshToken);
    }

    throw new OAuthProtocolError(
      400,
      'unsupported_grant_type',
      'Supported grant_type values are authorization_code and refresh_token',
    );
  }

  private async exchangeAuthorizationCode(
    client: StoredOAuthClient,
    params: { code?: string; redirectUri?: string; codeVerifier?: string },
  ): Promise<OAuthTokenResponse> {
    if (!params.code || !params.redirectUri) {
      throw new OAuthProtocolError(
        400,
        'invalid_request',
        'code and redirect_uri are required for grant_type=authorization_code',
      );
    }

    const codeRecord = await this.oauthStore.findAuthorizationCodeByHash(sha256Hex(params.code));
    if (!codeRecord) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'Authorization code is invalid');
    }

    // Prevent authorization-code replay (single-use enforcement)
    if (codeRecord.usedAt !== null) {
      await this.oauthStore.revokeAllTokensForUser(codeRecord.userId, 'auth_code_replay_detected');
      this.logger.warn(
        { userId: codeRecord.userId, clientId: client.clientId },
        'Authorization code replay detected; revoked user OAuth tokens',
      );
      throw new OAuthProtocolError(400, 'invalid_grant', 'Authorization code has already been used');
    }

    if (Date.parse(codeRecord.expiresAt) <= this.now()) {
      await this.oauthStore.markAuthorizationCodeUsed(codeRecord.id);
      throw new OAuthProtocolError(400, 'invalid_grant', 'Authorization code has expired');
    }

    if (
      codeRecord.clientId !== client.clientId ||
      codeRecord.redirectUri !== params.redirectUri
    ) {
      throw new OAuthProtocolError(
        400,
        'invalid_grant',
        'Authorization code does not match client_id or redirect_uri',
      );
    }

    // Verify PKCE S256 code_verifier
    if (codeRecord.codeChallenge) {
      if (
        !params.codeVerifier ||
        !/^[A-Za-z0-9._~-]{43,128}$/.test(params.codeVerifier)
      ) {
        throw new OAuthProtocolError(400, 'invalid_grant', 'Valid PKCE code_verifier is required');
      }
      const computed = computePkceS256Challenge(params.codeVerifier);
      if (!timingSafeStringEqual(computed, codeRecord.codeChallenge)) {
        throw new OAuthProtocolError(400, 'invalid_grant', 'PKCE S256 verification failed');
      }
    }

    const user = await this.authStore.findUserById(codeRecord.userId);
    if (!user || !user.isActive) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'User account is inactive');
    }

    await this.oauthStore.markAuthorizationCodeUsed(codeRecord.id);

    const familyId = crypto.randomUUID();
    return this.mintOAuthTokenPair({
      clientId: client.clientId,
      userId: user.id,
      scopes: codeRecord.scopes,
      tokenFamilyId: familyId,
      parentTokenId: null,
    });
  }

  private async exchangeRefreshToken(
    client: StoredOAuthClient,
    rawRefreshToken?: string,
  ): Promise<OAuthTokenResponse> {
    if (!rawRefreshToken) {
      throw new OAuthProtocolError(400, 'invalid_request', 'refresh_token is required');
    }

    const tokenRecord = await this.oauthStore.findTokenByRefreshHash(sha256Hex(rawRefreshToken));
    if (!tokenRecord || tokenRecord.clientId !== client.clientId) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'Refresh token is invalid');
    }

    // Detect refresh-token reuse -> revoke ENTIRE token family and unlink!
    if (tokenRecord.rotatedAt !== null) {
      await this.oauthStore.revokeTokenFamily(
        tokenRecord.tokenFamilyId,
        'oauth_refresh_token_reuse_detected',
      );
      await this.oauthStore.revokeAlexaLinksByFamily(tokenRecord.tokenFamilyId);
      this.logger.warn(
        { userId: tokenRecord.userId, tokenFamilyId: tokenRecord.tokenFamilyId },
        'OAuth refresh token reuse detected; revoked entire token family',
      );
      throw new OAuthProtocolError(
        400,
        'invalid_grant',
        'Refresh token reuse detected; token family revoked',
      );
    }

    if (
      tokenRecord.revokedAt !== null ||
      !tokenRecord.refreshExpiresAt ||
      Date.parse(tokenRecord.refreshExpiresAt) <= this.now()
    ) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'Refresh token is revoked or expired');
    }

    const user = await this.authStore.findUserById(tokenRecord.userId);
    if (!user || !user.isActive) {
      await this.oauthStore.revokeTokenFamily(tokenRecord.tokenFamilyId, 'account_inactive');
      throw new OAuthProtocolError(400, 'invalid_grant', 'User account is inactive');
    }

    await this.oauthStore.markTokenRotated(tokenRecord.id);

    return this.mintOAuthTokenPair({
      clientId: client.clientId,
      userId: user.id,
      scopes: tokenRecord.scopes,
      tokenFamilyId: tokenRecord.tokenFamilyId,
      parentTokenId: tokenRecord.id,
    });
  }

  /**
   * RFC 7009 token revocation endpoint: revokes token family and associated Alexa account link.
   */
  public async revokeToken(params: {
    clientId: string;
    clientSecret: string;
    token: string;
  }): Promise<void> {
    const client = this.authenticateClient(
      await this.resolveClient(params.clientId),
      params.clientSecret,
    );

    const hash = sha256Hex(params.token);
    const byAccess = await this.oauthStore.findTokenByAccessHash(hash);
    const byRefresh = byAccess ? null : await this.oauthStore.findTokenByRefreshHash(hash);
    const found = byAccess ?? byRefresh;

    if (found && found.clientId === client.clientId) {
      await this.oauthStore.revokeTokenFamily(found.tokenFamilyId, 'oauth_revoked');
      await this.oauthStore.revokeAlexaLinksByFamily(found.tokenFamilyId);
      this.logger.info({ userId: found.userId }, 'OAuth token family revoked');
    }
    // RFC 7009: return 200 even if token was already unknown/revoked
  }

  /**
   * Validates an Alexa request's OAuth accessToken with structured failure reasons
   * for safe operational diagnostics (never exposes raw tokens or secrets).
   */
  public async resolveAlexaIdentityDetailed(params: {
    accessToken?: string;
    alexaUserId?: string;
    locale?: string;
  }): Promise<AlexaAuthResolutionResult> {
    const token = params.accessToken?.trim() ?? '';
    const alexaUserId = params.alexaUserId?.trim() ?? '';

    if (!token) {
      return {
        ok: false,
        reason: 'access_token_missing',
        diagnostics: { hasAccessToken: false, hasAlexaUserId: Boolean(alexaUserId) },
      };
    }

    if (!alexaUserId) {
      return {
        ok: false,
        reason: 'account_link_not_found',
        diagnostics: { hasAccessToken: true, hasAlexaUserId: false },
      };
    }

    const tokenRecord = await this.oauthStore.findTokenByAccessHash(sha256Hex(token));
    if (!tokenRecord) {
      return {
        ok: false,
        reason: 'access_token_invalid',
        diagnostics: { hasAccessToken: true, hasAlexaUserId: true },
      };
    }

    if (tokenRecord.revokedAt !== null) {
      return {
        ok: false,
        reason: 'access_token_revoked',
        diagnostics: {
          hasAccessToken: true,
          hasAlexaUserId: true,
          clientId: tokenRecord.clientId,
          userId: tokenRecord.userId,
          tokenFamilyId: tokenRecord.tokenFamilyId,
          revocationReason: tokenRecord.revocationReason,
          wasRotated: tokenRecord.rotatedAt !== null,
        },
      };
    }

    const expiresAtMs = Date.parse(tokenRecord.accessExpiresAt);
    const nowMs = this.now();
    if (expiresAtMs <= nowMs) {
      return {
        ok: false,
        reason: 'access_token_expired',
        diagnostics: {
          hasAccessToken: true,
          hasAlexaUserId: true,
          clientId: tokenRecord.clientId,
          userId: tokenRecord.userId,
          tokenFamilyId: tokenRecord.tokenFamilyId,
          expiredSecondsAgo: Math.max(0, Math.round((nowMs - expiresAtMs) / 1000)),
          wasRotated: tokenRecord.rotatedAt !== null,
        },
      };
    }

    // Note: Do NOT reject an unexpired, unrevoked access token solely because its paired
    // refresh token was rotated (Amazon Alexa proactively refreshes tokens ahead of expiry
    // and edge servers may briefly present the prior access token). Explicit revocations and
    // refresh-token reuse detection always set revokedAt across the entire token family.
    const user = await this.authStore.findUserById(tokenRecord.userId);
    if (!user || !user.isActive) {
      return {
        ok: false,
        reason: 'account_link_not_found',
        diagnostics: {
          hasAccessToken: true,
          hasAlexaUserId: true,
          clientId: tokenRecord.clientId,
          userId: tokenRecord.userId,
          tokenFamilyId: tokenRecord.tokenFamilyId,
        },
      };
    }

    // Check existing Alexa link to prevent cross-account hijacking and respect explicit revocations
    const existingLink = await this.oauthStore.getAlexaLinkByAlexaUserId(alexaUserId);
    if (
      existingLink &&
      existingLink.status === 'revoked' &&
      existingLink.oauthTokenFamilyId === tokenRecord.tokenFamilyId
    ) {
      return {
        ok: false,
        reason: 'access_token_revoked',
        diagnostics: {
          hasAccessToken: true,
          hasAlexaUserId: true,
          clientId: tokenRecord.clientId,
          userId: user.id,
          tokenFamilyId: tokenRecord.tokenFamilyId,
          revocationReason: 'alexa_link_revoked',
        },
      };
    }

    if (
      existingLink &&
      existingLink.status === 'linked' &&
      existingLink.userId !== user.id
    ) {
      // Explicit re-linking with a freshly authenticated OAuth token re-binds to the authenticated user
      this.logger.warn(
        { newUserId: user.id },
        'Alexa user re-linked via verified OAuth access token to a different AIES account',
      );
    }

    const link = await this.oauthStore.upsertAlexaLink({
      userId: user.id,
      alexaUserId,
      tokenFamilyId: tokenRecord.tokenFamilyId,
      locale: params.locale,
    });

    return {
      ok: true,
      identity: {
        userId: user.id,
        role: user.role,
        scopes: tokenRecord.scopes,
        tokenFamilyId: tokenRecord.tokenFamilyId,
        link,
      },
    };
  }

  /**
   * Validates an Alexa request's OAuth accessToken and securely binds/verifies the
   * Alexa userId against the authenticated AIES user. Never trusts an unverified Alexa userId.
   */
  public async resolveAlexaIdentity(params: {
    accessToken?: string;
    alexaUserId?: string;
    locale?: string;
  }): Promise<ResolvedAlexaIdentity | null> {
    const result = await this.resolveAlexaIdentityDetailed(params);
    return result.ok && result.identity ? result.identity : null;
  }

  public async unlinkUserAlexaAccounts(userId: string): Promise<void> {
    await this.oauthStore.revokeAllTokensForUser(userId, 'user_unlinked_alexa');
    await this.oauthStore.revokeAlexaLinksByUser(userId);
  }

  private async mintOAuthTokenPair(params: {
    clientId: string;
    userId: string;
    scopes: string[];
    tokenFamilyId: string;
    parentTokenId: string | null;
  }): Promise<OAuthTokenResponse> {
    const rawAccessToken = `aies_oat_${crypto.randomBytes(36).toString('base64url')}`;
    const rawRefreshToken = `aies_ort_${crypto.randomBytes(36).toString('base64url')}`;

    const nowMs = this.now();
    await this.oauthStore.saveToken({
      id: crypto.randomUUID(),
      clientId: params.clientId,
      userId: params.userId,
      accessTokenHash: sha256Hex(rawAccessToken),
      refreshTokenHash: sha256Hex(rawRefreshToken),
      tokenFamilyId: params.tokenFamilyId,
      parentTokenId: params.parentTokenId,
      scopes: params.scopes,
      accessExpiresAt: new Date(nowMs + this.config.accessTokenTtlSeconds * 1000).toISOString(),
      refreshExpiresAt: new Date(nowMs + this.config.refreshTokenTtlSeconds * 1000).toISOString(),
      rotatedAt: null,
      revokedAt: null,
      revocationReason: null,
      createdAt: new Date(nowMs).toISOString(),
    });

    return {
      access_token: rawAccessToken,
      token_type: 'Bearer',
      expires_in: this.config.accessTokenTtlSeconds,
      refresh_token: rawRefreshToken,
      scope: params.scopes.join(' '),
    };
  }
}
