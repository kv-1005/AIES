import type { UserProfile, UserRole } from '@aies/shared-types';
import type { Pool } from 'pg';
import { AppError } from '../middleware/errorHandler.js';

export interface StoredUserRecord extends UserProfile {
  passwordHash: string;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
}

export interface StoredRefreshTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  tokenFamilyId: string;
  expiresAt: string;
  rotatedAt: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  createdAt: string;
}

export function toPublicUserProfile(user: StoredUserRecord): UserProfile {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    alexaUserId: user.alexaUserId,
    isActive: user.isActive,
    createdAt: user.createdAt,
  };
}

export interface IAuthStore {
  createUser(input: {
    id: string;
    email: string;
    passwordHash: string;
    displayName: string;
    role: UserRole;
  }): Promise<StoredUserRecord>;
  findUserByEmail(email: string): Promise<StoredUserRecord | null>;
  findUserById(userId: string): Promise<StoredUserRecord | null>;
  recordLoginSuccess(userId: string): Promise<void>;
  recordLoginFailure(userId: string, maxAttempts: number, lockDurationMs: number): Promise<void>;
  setUserActive(userId: string, isActive: boolean): Promise<void>;
  createRefreshToken(input: {
    id: string;
    userId: string;
    tokenHash: string;
    tokenFamilyId: string;
    expiresAt: Date;
  }): Promise<StoredRefreshTokenRecord>;
  findRefreshTokenByHash(tokenHash: string): Promise<StoredRefreshTokenRecord | null>;
  markRefreshTokenRotated(tokenId: string): Promise<void>;
  revokeRefreshTokenFamily(tokenFamilyId: string, reason: string): Promise<void>;
  revokeAllUserRefreshTokens(userId: string, reason: string): Promise<void>;
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  display_name: string;
  role: UserRole;
  alexa_user_id: string | null;
  is_active: boolean;
  failed_login_attempts: number | null;
  locked_until: Date | null;
  last_login_at: Date | null;
  created_at: Date;
}

interface RefreshRow {
  id: string;
  user_id: string;
  token_hash: string;
  token_family_id: string;
  expires_at: Date;
  rotated_at: Date | null;
  revoked_at: Date | null;
  revocation_reason: string | null;
  created_at: Date;
}

function mapUserRow(row: UserRow): StoredUserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    displayName: row.display_name,
    role: row.role,
    alexaUserId: row.alexa_user_id,
    isActive: row.is_active,
    failedLoginAttempts: row.failed_login_attempts ?? 0,
    lockedUntil: row.locked_until ? row.locked_until.toISOString() : null,
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  };
}

function mapRefreshRow(row: RefreshRow): StoredRefreshTokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    tokenFamilyId: row.token_family_id,
    expiresAt: row.expires_at.toISOString(),
    rotatedAt: row.rotated_at ? row.rotated_at.toISOString() : null,
    revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
    revocationReason: row.revocation_reason,
    createdAt: row.created_at.toISOString(),
  };
}

export class PostgresAuthStore implements IAuthStore {
  constructor(private readonly pool: Pool) {}

  public async createUser(input: {
    id: string;
    email: string;
    passwordHash: string;
    displayName: string;
    role: UserRole;
  }): Promise<StoredUserRecord> {
    try {
      const res = await this.pool.query<UserRow>(
        `INSERT INTO users (id, email, password_hash, display_name, role)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [input.id, input.email, input.passwordHash, input.displayName, input.role],
      );
      const row = res.rows[0];
      if (!row) throw new Error('User insert returned no row');
      return mapUserRow(row);
    } catch (err) {
      const pgErr = err as { code?: string };
      if (pgErr.code === '23505') {
        throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'An account with this email already exists');
      }
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Unable to register account right now');
    }
  }

  public async findUserByEmail(email: string): Promise<StoredUserRecord | null> {
    try {
      const res = await this.pool.query<UserRow>('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [email]);
      return res.rows[0] ? mapUserRow(res.rows[0]) : null;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Authentication store unavailable');
    }
  }

  public async findUserById(userId: string): Promise<StoredUserRecord | null> {
    try {
      const res = await this.pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [userId]);
      return res.rows[0] ? mapUserRow(res.rows[0]) : null;
    } catch {
      throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Authentication store unavailable');
    }
  }

  public async recordLoginSuccess(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE users SET last_login_at = NOW(), failed_login_attempts = 0, locked_until = NULL WHERE id = $1`,
      [userId],
    );
  }

  public async recordLoginFailure(
    userId: string,
    maxAttempts: number,
    lockDurationMs: number,
  ): Promise<void> {
    const lockUntil = new Date(Date.now() + lockDurationMs);
    await this.pool.query(
      `UPDATE users
       SET failed_login_attempts = failed_login_attempts + 1,
           locked_until = CASE
             WHEN failed_login_attempts + 1 >= $2 THEN $3
             ELSE locked_until
           END
       WHERE id = $1`,
      [userId, maxAttempts, lockUntil],
    );
  }

  public async setUserActive(userId: string, isActive: boolean): Promise<void> {
    await this.pool.query('UPDATE users SET is_active = $2 WHERE id = $1', [userId, isActive]);
  }

  public async createRefreshToken(input: {
    id: string;
    userId: string;
    tokenHash: string;
    tokenFamilyId: string;
    expiresAt: Date;
  }): Promise<StoredRefreshTokenRecord> {
    const res = await this.pool.query<RefreshRow>(
      `INSERT INTO auth_refresh_tokens (id, user_id, token_hash, token_family_id, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [input.id, input.userId, input.tokenHash, input.tokenFamilyId, input.expiresAt],
    );
    const row = res.rows[0];
    if (!row) throw new Error('Refresh token insert returned no row');
    return mapRefreshRow(row);
  }

  public async findRefreshTokenByHash(tokenHash: string): Promise<StoredRefreshTokenRecord | null> {
    const res = await this.pool.query<RefreshRow>(
      'SELECT * FROM auth_refresh_tokens WHERE token_hash = $1',
      [tokenHash],
    );
    return res.rows[0] ? mapRefreshRow(res.rows[0]) : null;
  }

  public async markRefreshTokenRotated(tokenId: string): Promise<void> {
    await this.pool.query(
      'UPDATE auth_refresh_tokens SET rotated_at = NOW() WHERE id = $1',
      [tokenId],
    );
  }

  public async revokeRefreshTokenFamily(tokenFamilyId: string, reason: string): Promise<void> {
    await this.pool.query(
      `UPDATE auth_refresh_tokens
       SET revoked_at = COALESCE(revoked_at, NOW()), revocation_reason = COALESCE(revocation_reason, $2)
       WHERE token_family_id = $1`,
      [tokenFamilyId, reason],
    );
  }

  public async revokeAllUserRefreshTokens(userId: string, reason: string): Promise<void> {
    await this.pool.query(
      `UPDATE auth_refresh_tokens
       SET revoked_at = COALESCE(revoked_at, NOW()), revocation_reason = COALESCE(revocation_reason, $2)
       WHERE user_id = $1`,
      [userId, reason],
    );
  }
}

export class InMemoryAuthStore implements IAuthStore {
  private readonly usersById = new Map<string, StoredUserRecord>();
  private readonly usersByEmail = new Map<string, string>();
  private readonly refreshByHash = new Map<string, StoredRefreshTokenRecord>();
  private readonly now: () => number;

  constructor(now?: () => number) {
    this.now = now ?? (() => Date.now());
  }

  public async createUser(input: {
    id: string;
    email: string;
    passwordHash: string;
    displayName: string;
    role: UserRole;
  }): Promise<StoredUserRecord> {
    const normalizedEmail = input.email.toLowerCase();
    if (this.usersByEmail.has(normalizedEmail)) {
      throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'An account with this email already exists');
    }
    const rec: StoredUserRecord = {
      id: input.id,
      email: normalizedEmail,
      passwordHash: input.passwordHash,
      displayName: input.displayName,
      role: input.role,
      alexaUserId: null,
      isActive: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
      createdAt: new Date(this.now()).toISOString(),
    };
    this.usersById.set(rec.id, rec);
    this.usersByEmail.set(normalizedEmail, rec.id);
    return { ...rec };
  }

  public async findUserByEmail(email: string): Promise<StoredUserRecord | null> {
    const id = this.usersByEmail.get(email.toLowerCase());
    if (!id) return null;
    const found = this.usersById.get(id);
    return found ? { ...found } : null;
  }

  public async findUserById(userId: string): Promise<StoredUserRecord | null> {
    const found = this.usersById.get(userId);
    return found ? { ...found } : null;
  }

  public async recordLoginSuccess(userId: string): Promise<void> {
    const u = this.usersById.get(userId);
    if (!u) return;
    u.failedLoginAttempts = 0;
    u.lockedUntil = null;
    u.lastLoginAt = new Date(this.now()).toISOString();
  }

  public async recordLoginFailure(
    userId: string,
    maxAttempts: number,
    lockDurationMs: number,
  ): Promise<void> {
    const u = this.usersById.get(userId);
    if (!u) return;
    u.failedLoginAttempts += 1;
    if (u.failedLoginAttempts >= maxAttempts) {
      u.lockedUntil = new Date(this.now() + lockDurationMs).toISOString();
    }
  }

  public async setUserActive(userId: string, isActive: boolean): Promise<void> {
    const u = this.usersById.get(userId);
    if (u) u.isActive = isActive;
  }

  public async createRefreshToken(input: {
    id: string;
    userId: string;
    tokenHash: string;
    tokenFamilyId: string;
    expiresAt: Date;
  }): Promise<StoredRefreshTokenRecord> {
    const rec: StoredRefreshTokenRecord = {
      id: input.id,
      userId: input.userId,
      tokenHash: input.tokenHash,
      tokenFamilyId: input.tokenFamilyId,
      expiresAt: input.expiresAt.toISOString(),
      rotatedAt: null,
      revokedAt: null,
      revocationReason: null,
      createdAt: new Date(this.now()).toISOString(),
    };
    this.refreshByHash.set(rec.tokenHash, rec);
    return { ...rec };
  }

  public async findRefreshTokenByHash(tokenHash: string): Promise<StoredRefreshTokenRecord | null> {
    const found = this.refreshByHash.get(tokenHash);
    return found ? { ...found } : null;
  }

  public async markRefreshTokenRotated(tokenId: string): Promise<void> {
    for (const rec of this.refreshByHash.values()) {
      if (rec.id === tokenId) {
        rec.rotatedAt = new Date(this.now()).toISOString();
        return;
      }
    }
  }

  public async revokeRefreshTokenFamily(tokenFamilyId: string, reason: string): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    for (const rec of this.refreshByHash.values()) {
      if (rec.tokenFamilyId === tokenFamilyId && !rec.revokedAt) {
        rec.revokedAt = nowIso;
        rec.revocationReason = reason;
      }
    }
  }

  public async revokeAllUserRefreshTokens(userId: string, reason: string): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    for (const rec of this.refreshByHash.values()) {
      if (rec.userId === userId && !rec.revokedAt) {
        rec.revokedAt = nowIso;
        rec.revocationReason = reason;
      }
    }
  }
}
