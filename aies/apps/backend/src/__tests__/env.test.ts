import { describe, expect, it } from 'vitest';
import { parseEnv } from '../config/env.js';

const BASE_VALID_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '3001',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
  DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
  REDIS_URL: 'redis://localhost:6379',
  OAUTH_ALEXA_CLIENT_SECRET: 'c'.repeat(24),
};

describe('Backend environment validation', () => {
  it('parses a valid configuration with sensible defaults', () => {
    const env = parseEnv(BASE_VALID_ENV);
    expect(env.PORT).toBe(3001);
    expect(env.GEMINI_DEFAULT_MODEL).toBe('gemini-3.8-flash');
    expect(env.GEMINI_REASONING_MODEL).toBe('gemini-4-neon');
    expect(env.GEMINI_FALLBACK_MODEL).toBe('gemini-3.5-flash-lite');
    expect(env.GEMINI_EMBEDDING_MODEL).toBe('gemini-embedding-001');
    expect(env.ALEXA_MAX_LATENCY_MS).toBe(6000);
    expect(env.GEMINI_TIMEOUT_MS).toBe(3800);
    expect(env.GEMINI_FALLBACK_TIMEOUT_MS).toBe(1800);
    expect(env.WEATHER_PROVIDER).toBe('open-meteo');
    expect(env.CURRENCY_PROVIDER).toBe('frankfurter');
    expect(env.CRYPTO_PROVIDER).toBe('coingecko');
    expect(env.SEARCH_PROVIDER).toBe('gemini_grounding');
    expect(env.USAGE_DAILY_TOKEN_LIMIT).toBe(500000);
    expect(env.USAGE_MONTHLY_COST_LIMIT_USD).toBe(25);
  });

  it('allows overriding Gemini models via environment variables', () => {
    const env = parseEnv({
      ...BASE_VALID_ENV,
      GEMINI_DEFAULT_MODEL: 'gemini-4-hydrogen',
      GEMINI_FALLBACK_MODEL: 'gemini-3.8-flash',
      GEMINI_FALLBACK_BEHAVIOR: 'cached_response',
    });
    expect(env.GEMINI_DEFAULT_MODEL).toBe('gemini-4-hydrogen');
    expect(env.GEMINI_FALLBACK_MODEL).toBe('gemini-3.8-flash');
    expect(env.GEMINI_FALLBACK_BEHAVIOR).toBe('cached_response');
  });

  it('rejects Alexa max latency above 6500ms to conservatively protect the 8-second Alexa deadline', () => {
    expect(() =>
      parseEnv({
        ...BASE_VALID_ENV,
        ALEXA_MAX_LATENCY_MS: '7000',
      }),
    ).toThrow(/ALEXA_MAX_LATENCY_MS/);
  });

  it('rejects primary + fallback timeout exceeding ALEXA_MAX_LATENCY_MS', () => {
    expect(() =>
      parseEnv({
        ...BASE_VALID_ENV,
        ALEXA_MAX_LATENCY_MS: '5500',
        GEMINI_TIMEOUT_MS: '4000',
        GEMINI_FALLBACK_TIMEOUT_MS: '2000',
      }),
    ).toThrow(/GEMINI_FALLBACK_TIMEOUT_MS/);
  });

  it('rejects invalid encryption key length and weak JWT secrets', () => {
    expect(() =>
      parseEnv({
        ...BASE_VALID_ENV,
        APP_ENCRYPTION_KEY: 'too-short',
      }),
    ).toThrow(/APP_ENCRYPTION_KEY/);

    expect(() =>
      parseEnv({
        ...BASE_VALID_ENV,
        JWT_ACCESS_SECRET: 'short',
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });

  it('rejects disabling Alexa signature verification, placeholder secrets, or localhost CORS in production', () => {
    expect(() =>
      parseEnv({
        ...BASE_VALID_ENV,
        NODE_ENV: 'production',
        CORS_ALLOWED_ORIGINS: 'https://dashboard.example.com',
        APP_ENCRYPTION_KEY: 'fedcba9876543210'.repeat(4),
        ALEXA_VERIFY_SIGNATURE: 'false',
      }),
    ).toThrow(/ALEXA_VERIFY_SIGNATURE/);

    expect(() =>
      parseEnv({
        ...BASE_VALID_ENV,
        NODE_ENV: 'production',
        CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
        APP_ENCRYPTION_KEY: 'fedcba9876543210'.repeat(4),
      }),
    ).toThrow(/CORS_ALLOWED_ORIGINS/);

    expect(() =>
      parseEnv({
        ...BASE_VALID_ENV,
        NODE_ENV: 'production',
        CORS_ALLOWED_ORIGINS: 'https://dashboard.example.com',
        JWT_ACCESS_SECRET: 'replace-with-secure-random-string-at-least-32-chars',
        APP_ENCRYPTION_KEY: 'fedcba9876543210'.repeat(4),
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });
});
