import crypto from 'node:crypto';
import type { UserRole } from '@aies/shared-types';

export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  email?: string;
  iat: number;
  exp: number;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLength), 'base64');
}

function parseTtlSeconds(ttl: string): number {
  const match = /^(\d+)([smhd])$/i.exec(ttl.trim());
  if (!match) return 900;
  const amount = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  switch (unit) {
    case 's':
      return amount;
    case 'm':
      return amount * 60;
    case 'h':
      return amount * 3600;
    case 'd':
      return amount * 86400;
    default:
      return 900;
  }
}

/**
 * Signs a standards-compliant HS256 JWT without third-party dependencies.
 */
export function signAccessToken(
  claims: { sub: string; role: UserRole; email?: string },
  secret: string,
  ttl = '15m',
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload: AccessTokenPayload = {
    sub: claims.sub,
    role: claims.role,
    ...(claims.email ? { email: claims.email } : {}),
    iat: nowSec,
    exp: nowSec + parseTtlSeconds(ttl),
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${header}.${encodedPayload}`;
  const signature = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(signingInput).digest(),
  );
  return `${signingInput}.${signature}`;
}

/**
 * Verifies an HS256 JWT with timing-safe signature verification and expiration checks.
 */
export function verifyAccessToken(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): AccessTokenPayload {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT');
  }

  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as {
    alg?: string;
    typ?: string;
  };
  if (header.alg !== 'HS256') {
    throw new Error('Unsupported JWT algorithm');
  }

  const signingInput = `${headerB64}.${payloadB64}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(signingInput).digest();
  const actualSig = base64UrlDecode(sigB64);

  if (
    expectedSig.length !== actualSig.length ||
    !crypto.timingSafeEqual(expectedSig, actualSig)
  ) {
    throw new Error('Invalid JWT signature');
  }

  const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as Partial<AccessTokenPayload>;
  if (
    typeof payload.sub !== 'string' ||
    payload.sub.length === 0 ||
    (payload.role !== 'admin' && payload.role !== 'user') ||
    typeof payload.exp !== 'number' ||
    typeof payload.iat !== 'number'
  ) {
    throw new Error('Invalid JWT claims');
  }

  if (payload.exp <= nowSec) {
    throw new Error('JWT expired');
  }

  return payload as AccessTokenPayload;
}
