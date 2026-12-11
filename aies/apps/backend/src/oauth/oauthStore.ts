import crypto from 'node:crypto';
import type { AlexaAccountLinkRecord } from '@aies/shared-types';
import type { Pool } from 'pg';
import { sha256Hex } from '../utils/crypto.js';

export interface StoredOAuthClient {
  clientId: string;
  clientSecretHash: string;
  name: string;
  redirectUris: string[];
  allowedScopes: string[];
  requirePkce: boolean;
  isActive: boolean;
}

export interface StoredOAuthCode {
  id: string;
  codeHash: string;
  clientId: string;
  userId: string;
  redirectUri: string;
  scopes: string[];
  codeChallenge: string | null;
  codeChallengeMethod: 'S256' | null;
  state: string | null;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
}

export interface StoredOAuthToken {
  id: string;
  clientId: string;
  userId: string;
  accessTokenHash: string;
  refreshTokenHash: string | null;
  tokenFamilyId: string;
  parentTokenId: string | null;
  scopes: string[];
  accessExpiresAt: string;
  refreshExpiresAt: string | null;
  rotatedAt: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  createdAt: string;
}

export interface IOAuthStore {
  getClient(clientId: string): Promise<StoredOAuthClient | null>;
  upsertClient(client: StoredOAuthClient): Promise<void>;
  saveAuthorizationCode(code: StoredOAuthCode): Promise<void>;
  findAuthorizationCodeByHash(codeHash: string): Promise<StoredOAuthCode | null>;
  markAuthorizationCodeUsed(codeId: string): Promise<void>;
  saveToken(token: StoredOAuthToken): Promise<void>;
  findTokenByAccessHash(accessTokenHash: string): Promise<StoredOAuthToken | null>;
  findTokenByRefreshHash(refreshTokenHash: string): Promise<StoredOAuthToken | null>;
  markTokenRotated(tokenId: string): Promise<void>;
  revokeTokenFamily(tokenFamilyId: string, reason: string): Promise<void>;
  revokeAllTokensForUser(userId: string, reason: string): Promise<void>;
  upsertAlexaLink(params: {
    userId: string;
    alexaUserId: string;
    tokenFamilyId: string;
    locale?: string;
  }): Promise<AlexaAccountLinkRecord>;
  getAlexaLinkByAlexaUserId(alexaUserId: string): Promise<AlexaAccountLinkRecord | null>;
  getAlexaLinksByUserId(userId: string): Promise<AlexaAccountLinkRecord[]>;
  revokeAlexaLinksByFamily(tokenFamilyId: string): Promise<void>;
  revokeAlexaLinksByUser(userId: string): Promise<void>;
}

export class PostgresOAuthStore implements IOAuthStore {
  constructor(private readonly pool: Pool) {}

  public async getClient(clientId: string): Promise<StoredOAuthClient | null> {
    const res = await this.pool.query<{
      client_id: string;
      client_secret_hash: string;
      name: string;
      redirect_uris: string[];
      allowed_scopes: string[];
      require_pkce: boolean | null;
      is_active: boolean;
    }>('SELECT * FROM oauth_clients WHERE client_id = $1', [clientId]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      clientId: r.client_id,
      clientSecretHash: r.client_secret_hash,
      name: r.name,
      redirectUris: r.redirect_uris,
      allowedScopes: r.allowed_scopes,
      requirePkce: r.require_pkce ?? true,
      isActive: r.is_active,
    };
  }

  public async upsertClient(client: StoredOAuthClient): Promise<void> {
    await this.pool.query(
      `INSERT INTO oauth_clients (
        client_id, client_secret_hash, name, redirect_uris, allowed_scopes, require_pkce, is_active
      ) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (client_id) DO UPDATE SET
        client_secret_hash = EXCLUDED.client_secret_hash,
        name = EXCLUDED.name,
        redirect_uris = EXCLUDED.redirect_uris,
        allowed_scopes = EXCLUDED.allowed_scopes,
        require_pkce = EXCLUDED.require_pkce,
        is_active = EXCLUDED.is_active`,
      [
        client.clientId,
        client.clientSecretHash,
        client.name,
        client.redirectUris,
        client.allowedScopes,
        client.requirePkce,
        client.isActive,
      ],
    );
  }

  public async saveAuthorizationCode(code: StoredOAuthCode): Promise<void> {
    await this.pool.query(
      `INSERT INTO oauth_authorization_codes (
        id, code_hash, client_id, user_id, redirect_uri, scopes,
        code_challenge, code_challenge_method, state, expires_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        code.id,
        code.codeHash,
        code.clientId,
        code.userId,
        code.redirectUri,
        code.scopes,
        code.codeChallenge,
        code.codeChallengeMethod,
        code.state,
        new Date(code.expiresAt),
      ],
    );
  }

  public async findAuthorizationCodeByHash(codeHash: string): Promise<StoredOAuthCode | null> {
    const res = await this.pool.query<{
      id: string;
      code_hash: string;
      client_id: string;
      user_id: string;
      redirect_uri: string;
      scopes: string[];
      code_challenge: string | null;
      code_challenge_method: 'S256' | null;
      state: string | null;
      expires_at: Date;
      used_at: Date | null;
      created_at: Date;
    }>('SELECT * FROM oauth_authorization_codes WHERE code_hash = $1', [codeHash]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: r.id,
      codeHash: r.code_hash,
      clientId: r.client_id,
      userId: r.user_id,
      redirectUri: r.redirect_uri,
      scopes: r.scopes,
      codeChallenge: r.code_challenge,
      codeChallengeMethod: r.code_challenge_method,
      state: r.state,
      expiresAt: r.expires_at.toISOString(),
      usedAt: r.used_at ? r.used_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
    };
  }

  public async markAuthorizationCodeUsed(codeId: string): Promise<void> {
    await this.pool.query('UPDATE oauth_authorization_codes SET used_at = NOW() WHERE id = $1', [
      codeId,
    ]);
  }

  public async saveToken(token: StoredOAuthToken): Promise<void> {
    await this.pool.query(
      `INSERT INTO oauth_tokens (
        id, client_id, user_id, access_token_hash, refresh_token_hash,
        token_family_id, parent_token_id, scopes, access_expires_at, refresh_expires_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        token.id,
        token.clientId,
        token.userId,
        token.accessTokenHash,
        token.refreshTokenHash,
        token.tokenFamilyId,
        token.parentTokenId,
        token.scopes,
        new Date(token.accessExpiresAt),
        token.refreshExpiresAt ? new Date(token.refreshExpiresAt) : null,
      ],
    );
  }

  private mapTokenRow(r: {
    id: string;
    client_id: string;
    user_id: string;
    access_token_hash: string;
    refresh_token_hash: string | null;
    token_family_id: string;
    parent_token_id: string | null;
    scopes: string[];
    access_expires_at: Date;
    refresh_expires_at: Date | null;
    rotated_at: Date | null;
    revoked_at: Date | null;
    revocation_reason: string | null;
    created_at: Date;
  }): StoredOAuthToken {
    return {
      id: r.id,
      clientId: r.client_id,
      userId: r.user_id,
      accessTokenHash: r.access_token_hash,
      refreshTokenHash: r.refresh_token_hash,
      tokenFamilyId: r.token_family_id,
      parentTokenId: r.parent_token_id,
      scopes: r.scopes,
      accessExpiresAt: r.access_expires_at.toISOString(),
      refreshExpiresAt: r.refresh_expires_at ? r.refresh_expires_at.toISOString() : null,
      rotatedAt: r.rotated_at ? r.rotated_at.toISOString() : null,
      revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
      revocationReason: r.revocation_reason,
      createdAt: r.created_at.toISOString(),
    };
  }

  public async findTokenByAccessHash(accessTokenHash: string): Promise<StoredOAuthToken | null> {
    const res = await this.pool.query('SELECT * FROM oauth_tokens WHERE access_token_hash = $1', [
      accessTokenHash,
    ]);
    return res.rows[0] ? this.mapTokenRow(res.rows[0]) : null;
  }

  public async findTokenByRefreshHash(refreshTokenHash: string): Promise<StoredOAuthToken | null> {
    const res = await this.pool.query('SELECT * FROM oauth_tokens WHERE refresh_token_hash = $1', [
      refreshTokenHash,
    ]);
    return res.rows[0] ? this.mapTokenRow(res.rows[0]) : null;
  }

  public async markTokenRotated(tokenId: string): Promise<void> {
    await this.pool.query('UPDATE oauth_tokens SET rotated_at = NOW() WHERE id = $1', [tokenId]);
  }

  public async revokeTokenFamily(tokenFamilyId: string, reason: string): Promise<void> {
    await this.pool.query(
      `UPDATE oauth_tokens
       SET revoked_at = COALESCE(revoked_at, NOW()), revocation_reason = COALESCE(revocation_reason, $2)
       WHERE token_family_id = $1`,
      [tokenFamilyId, reason],
    );
  }

  public async revokeAllTokensForUser(userId: string, reason: string): Promise<void> {
    await this.pool.query(
      `UPDATE oauth_tokens
       SET revoked_at = COALESCE(revoked_at, NOW()), revocation_reason = COALESCE(revocation_reason, $2)
       WHERE user_id = $1`,
      [userId, reason],
    );
  }

  public async upsertAlexaLink(params: {
    userId: string;
    alexaUserId: string;
    tokenFamilyId: string;
    locale?: string;
  }): Promise<AlexaAccountLinkRecord> {
    const res = await this.pool.query<{
      id: string;
      user_id: string;
      alexa_user_id: string;
      oauth_token_family_id: string | null;
      status: 'linked' | 'revoked';
      locale: string | null;
      linked_at: Date;
      unlinked_at: Date | null;
      last_seen_at: Date;
    }>(
      `INSERT INTO alexa_account_links (id, user_id, alexa_user_id, oauth_token_family_id, status, locale)
       VALUES ($1, $2, $3, $4, 'linked', $5)
       ON CONFLICT (alexa_user_id) DO UPDATE SET
         user_id = EXCLUDED.user_id,
         oauth_token_family_id = EXCLUDED.oauth_token_family_id,
         status = 'linked',
         locale = COALESCE(EXCLUDED.locale, alexa_account_links.locale),
         unlinked_at = NULL,
         last_seen_at = NOW()
       RETURNING *`,
      [crypto.randomUUID(), params.userId, params.alexaUserId, params.tokenFamilyId, params.locale ?? null],
    );
    const r = res.rows[0]!;
    return {
      id: r.id,
      userId: r.user_id,
      alexaUserId: r.alexa_user_id,
      oauthTokenFamilyId: r.oauth_token_family_id,
      status: r.status,
      locale: r.locale,
      linkedAt: r.linked_at.toISOString(),
      unlinkedAt: r.unlinked_at ? r.unlinked_at.toISOString() : null,
      lastSeenAt: r.last_seen_at.toISOString(),
    };
  }

  public async getAlexaLinkByAlexaUserId(
    alexaUserId: string,
  ): Promise<AlexaAccountLinkRecord | null> {
    const res = await this.pool.query<{
      id: string;
      user_id: string;
      alexa_user_id: string;
      oauth_token_family_id: string | null;
      status: 'linked' | 'revoked';
      locale: string | null;
      linked_at: Date;
      unlinked_at: Date | null;
      last_seen_at: Date;
    }>('SELECT * FROM alexa_account_links WHERE alexa_user_id = $1', [alexaUserId]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: r.id,
      userId: r.user_id,
      alexaUserId: r.alexa_user_id,
      oauthTokenFamilyId: r.oauth_token_family_id,
      status: r.status,
      locale: r.locale,
      linkedAt: r.linked_at.toISOString(),
      unlinkedAt: r.unlinked_at ? r.unlinked_at.toISOString() : null,
      lastSeenAt: r.last_seen_at.toISOString(),
    };
  }

  public async getAlexaLinksByUserId(userId: string): Promise<AlexaAccountLinkRecord[]> {
    const res = await this.pool.query<{
      id: string;
      user_id: string;
      alexa_user_id: string;
      oauth_token_family_id: string | null;
      status: 'linked' | 'revoked';
      locale: string | null;
      linked_at: Date;
      unlinked_at: Date | null;
      last_seen_at: Date;
    }>('SELECT * FROM alexa_account_links WHERE user_id = $1 ORDER BY linked_at DESC', [userId]);
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      alexaUserId: r.alexa_user_id,
      oauthTokenFamilyId: r.oauth_token_family_id,
      status: r.status,
      locale: r.locale,
      linkedAt: r.linked_at.toISOString(),
      unlinkedAt: r.unlinked_at ? r.unlinked_at.toISOString() : null,
      lastSeenAt: r.last_seen_at.toISOString(),
    }));
  }

  public async revokeAlexaLinksByFamily(tokenFamilyId: string): Promise<void> {
    await this.pool.query(
      `UPDATE alexa_account_links
       SET status = 'revoked', unlinked_at = NOW()
       WHERE oauth_token_family_id = $1 AND status = 'linked'`,
      [tokenFamilyId],
    );
  }

  public async revokeAlexaLinksByUser(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE alexa_account_links
       SET status = 'revoked', unlinked_at = NOW()
       WHERE user_id = $1 AND status = 'linked'`,
      [userId],
    );
  }
}

export class InMemoryOAuthStore implements IOAuthStore {
  private readonly clients = new Map<string, StoredOAuthClient>();
  private readonly codes = new Map<string, StoredOAuthCode>();
  private readonly tokensByAccess = new Map<string, StoredOAuthToken>();
  private readonly tokensByRefresh = new Map<string, StoredOAuthToken>();
  private readonly alexaLinks = new Map<string, AlexaAccountLinkRecord>();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  public async getClient(clientId: string): Promise<StoredOAuthClient | null> {
    const c = this.clients.get(clientId);
    return c ? { ...c, redirectUris: [...c.redirectUris], allowedScopes: [...c.allowedScopes] } : null;
  }

  public async upsertClient(client: StoredOAuthClient): Promise<void> {
    this.clients.set(client.clientId, {
      ...client,
      redirectUris: [...client.redirectUris],
      allowedScopes: [...client.allowedScopes],
    });
  }

  public async saveAuthorizationCode(code: StoredOAuthCode): Promise<void> {
    this.codes.set(code.codeHash, { ...code });
  }

  public async findAuthorizationCodeByHash(codeHash: string): Promise<StoredOAuthCode | null> {
    const found = this.codes.get(codeHash);
    return found ? { ...found } : null;
  }

  public async markAuthorizationCodeUsed(codeId: string): Promise<void> {
    for (const c of this.codes.values()) {
      if (c.id === codeId) {
        c.usedAt = new Date(this.now()).toISOString();
        return;
      }
    }
  }

  public async saveToken(token: StoredOAuthToken): Promise<void> {
    const copy = { ...token };
    this.tokensByAccess.set(copy.accessTokenHash, copy);
    if (copy.refreshTokenHash) {
      this.tokensByRefresh.set(copy.refreshTokenHash, copy);
    }
  }

  public async findTokenByAccessHash(accessTokenHash: string): Promise<StoredOAuthToken | null> {
    const found = this.tokensByAccess.get(accessTokenHash);
    return found ? { ...found } : null;
  }

  public async findTokenByRefreshHash(refreshTokenHash: string): Promise<StoredOAuthToken | null> {
    const found = this.tokensByRefresh.get(refreshTokenHash);
    return found ? { ...found } : null;
  }

  public async markTokenRotated(tokenId: string): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    for (const t of this.tokensByAccess.values()) {
      if (t.id === tokenId) t.rotatedAt = nowIso;
    }
  }

  public async revokeTokenFamily(tokenFamilyId: string, reason: string): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    for (const t of this.tokensByAccess.values()) {
      if (t.tokenFamilyId === tokenFamilyId && !t.revokedAt) {
        t.revokedAt = nowIso;
        t.revocationReason = reason;
      }
    }
  }

  public async revokeAllTokensForUser(userId: string, reason: string): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    for (const t of this.tokensByAccess.values()) {
      if (t.userId === userId && !t.revokedAt) {
        t.revokedAt = nowIso;
        t.revocationReason = reason;
      }
    }
  }

  public async upsertAlexaLink(params: {
    userId: string;
    alexaUserId: string;
    tokenFamilyId: string;
    locale?: string;
  }): Promise<AlexaAccountLinkRecord> {
    const nowIso = new Date(this.now()).toISOString();
    const existing = this.alexaLinks.get(params.alexaUserId);
    const rec: AlexaAccountLinkRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      userId: params.userId,
      alexaUserId: params.alexaUserId,
      oauthTokenFamilyId: params.tokenFamilyId,
      status: 'linked',
      locale: params.locale ?? existing?.locale ?? null,
      linkedAt: existing?.linkedAt ?? nowIso,
      unlinkedAt: null,
      lastSeenAt: nowIso,
    };
    this.alexaLinks.set(params.alexaUserId, rec);
    return { ...rec };
  }

  public async getAlexaLinkByAlexaUserId(
    alexaUserId: string,
  ): Promise<AlexaAccountLinkRecord | null> {
    const found = this.alexaLinks.get(alexaUserId);
    return found ? { ...found } : null;
  }

  public async getAlexaLinksByUserId(userId: string): Promise<AlexaAccountLinkRecord[]> {
    return Array.from(this.alexaLinks.values())
      .filter((l) => l.userId === userId)
      .map((l) => ({ ...l }));
  }

  public async revokeAlexaLinksByFamily(tokenFamilyId: string): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    for (const link of this.alexaLinks.values()) {
      if (link.oauthTokenFamilyId === tokenFamilyId && link.status === 'linked') {
        link.status = 'revoked';
        link.unlinkedAt = nowIso;
      }
    }
  }

  public async revokeAlexaLinksByUser(userId: string): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    for (const link of this.alexaLinks.values()) {
      if (link.userId === userId && link.status === 'linked') {
        link.status = 'revoked';
        link.unlinkedAt = nowIso;
      }
    }
  }
}

export function buildDefaultAlexaOAuthClient(config: {
  clientId: string;
  clientSecret: string;
  redirectUris: string[];
  allowedScopes: string[];
  requirePkce: boolean;
}): StoredOAuthClient {
  return {
    clientId: config.clientId,
    clientSecretHash: sha256Hex(config.clientSecret),
    name: 'Amazon Alexa AIES Skill',
    redirectUris: config.redirectUris,
    allowedScopes: config.allowedScopes,
    requirePkce: config.requirePkce,
    isActive: true,
  };
}
