import crypto from 'node:crypto';
import type { AuthResponse, AuthTokenPair, UserProfile } from '@aies/shared-types';
import type { Logger } from 'pino';
import { AppError } from '../middleware/errorHandler.js';
import { sha256Hex } from '../utils/crypto.js';
import { signAccessToken } from '../utils/jwt.js';
import {
  toPublicUserProfile,
  type IAuthStore,
  type StoredUserRecord,
} from './authStore.js';
import { hashPassword, verifyAgainstDummyHash, verifyPassword } from './password.js';
import type { ValidatedLoginRequest, ValidatedRegisterRequest } from './schemas.js';

export interface AuthServiceConfig {
  jwtAccessSecret: string;
  jwtAccessTtl: string;
  refreshTtlSeconds: number;
  maxFailedLoginAttempts?: number;
  lockDurationMs?: number;
  now?: () => number;
}

function parseTtlSeconds(ttl: string): number {
  const m = /^(\d+)([smhd])$/i.exec(ttl.trim());
  if (!m) return 900;
  const val = Number(m[1]);
  const unit = m[2]?.toLowerCase();
  if (unit === 's') return val;
  if (unit === 'm') return val * 60;
  if (unit === 'h') return val * 3600;
  if (unit === 'd') return val * 86400;
  return 900;
}

/**
 * Handles user registration, login, constant-time anti-enumeration checks,
 * JWT access issuance, refresh token rotation with reuse detection, and revocation.
 */
export class AuthService {
  private readonly now: () => number;
  private readonly maxFailedAttempts: number;
  private readonly lockDurationMs: number;

  constructor(
    private readonly store: IAuthStore,
    private readonly logger: Logger,
    private readonly config: AuthServiceConfig,
  ) {
    this.now = config.now ?? (() => Date.now());
    this.maxFailedAttempts = config.maxFailedLoginAttempts ?? 5;
    this.lockDurationMs = config.lockDurationMs ?? 15 * 60 * 1000;
  }

  public async register(input: ValidatedRegisterRequest): Promise<AuthResponse> {
    const passwordHash = await hashPassword(input.password);
    const user = await this.store.createUser({
      id: crypto.randomUUID(),
      email: input.email,
      passwordHash,
      displayName: input.displayName,
      role: 'user',
    });

    const tokens = await this.issueTokenPair(user, crypto.randomUUID());
    this.logger.info({ userId: user.id }, 'User registered');
    return {
      user: toPublicUserProfile(user),
      tokens,
    };
  }

  /**
   * Authenticates email + password with constant-time work factor and identical
   * error messages to prevent account enumeration.
   */
  public async verifyCredentials(
    email: string,
    password: string,
  ): Promise<StoredUserRecord> {
    const user = await this.store.findUserByEmail(email);

    if (!user) {
      await verifyAgainstDummyHash(password);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    if (user.lockedUntil && Date.parse(user.lockedUntil) > this.now()) {
      await verifyAgainstDummyHash(password);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid || !user.isActive) {
      await this.store.recordLoginFailure(user.id, this.maxFailedAttempts, this.lockDurationMs);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    await this.store.recordLoginSuccess(user.id);
    return user;
  }

  public async login(input: ValidatedLoginRequest): Promise<AuthResponse> {
    const user = await this.verifyCredentials(input.email, input.password);
    const tokens = await this.issueTokenPair(user, crypto.randomUUID());
    this.logger.info({ userId: user.id }, 'User logged in');
    return {
      user: toPublicUserProfile(user),
      tokens,
    };
  }

  /**
   * Rotates a valid refresh token. If an already-rotated token is presented again,
   * treats it as token theft/reuse and revokes the entire token family immediately.
   */
  public async refresh(rawRefreshToken: string): Promise<AuthTokenPair> {
    const tokenHash = sha256Hex(rawRefreshToken);
    const record = await this.store.findRefreshTokenByHash(tokenHash);

    if (!record) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Invalid or expired refresh token');
    }

    if (record.rotatedAt !== null) {
      // Reuse of an already-rotated token -> revoke entire token family!
      await this.store.revokeRefreshTokenFamily(record.tokenFamilyId, 'refresh_token_reuse_detected');
      this.logger.warn(
        { userId: record.userId, tokenFamilyId: record.tokenFamilyId },
        'Refresh token reuse detected; revoked entire token family',
      );
      throw new AppError(401, 'REFRESH_TOKEN_REUSED', 'Refresh token has already been used; session revoked');
    }

    if (record.revokedAt !== null || Date.parse(record.expiresAt) <= this.now()) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Invalid or expired refresh token');
    }

    const user = await this.store.findUserById(record.userId);
    if (!user || !user.isActive) {
      await this.store.revokeRefreshTokenFamily(record.tokenFamilyId, 'account_inactive');
      throw new AppError(401, 'ACCOUNT_INACTIVE', 'Account is not active');
    }

    await this.store.markRefreshTokenRotated(record.id);
    return this.issueTokenPair(user, record.tokenFamilyId);
  }

  public async logout(params: {
    userId: string;
    refreshToken?: string;
    revokeAllSessions?: boolean;
  }): Promise<void> {
    if (params.revokeAllSessions) {
      await this.store.revokeAllUserRefreshTokens(params.userId, 'user_logout_all');
      return;
    }

    if (params.refreshToken) {
      const record = await this.store.findRefreshTokenByHash(sha256Hex(params.refreshToken));
      if (record && record.userId === params.userId) {
        await this.store.revokeRefreshTokenFamily(record.tokenFamilyId, 'user_logout');
      }
    }
  }

  public async getUserProfile(userId: string): Promise<UserProfile> {
    const user = await this.store.findUserById(userId);
    if (!user || !user.isActive) {
      throw new AppError(401, 'UNAUTHORIZED', 'User account not found or inactive');
    }
    return toPublicUserProfile(user);
  }

  private async issueTokenPair(
    user: StoredUserRecord,
    tokenFamilyId: string,
  ): Promise<AuthTokenPair> {
    const nowSec = Math.floor(this.now() / 1000);
    const accessToken = signAccessToken(
      { sub: user.id, role: user.role, email: user.email },
      this.config.jwtAccessSecret,
      this.config.jwtAccessTtl,
      nowSec,
    );

    const rawRefreshToken = `aies_rt_${crypto.randomBytes(36).toString('base64url')}`;
    await this.store.createRefreshToken({
      id: crypto.randomUUID(),
      userId: user.id,
      tokenHash: sha256Hex(rawRefreshToken),
      tokenFamilyId,
      expiresAt: new Date(this.now() + this.config.refreshTtlSeconds * 1000),
    });

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      tokenType: 'Bearer',
      expiresInSeconds: parseTtlSeconds(this.config.jwtAccessTtl),
    };
  }
}
