import { z } from 'zod';

const booleanFromEnv = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    const normalized = val.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === '') {
      return false;
    }
    return undefined;
  })
  .pipe(z.boolean());

const csvList = z
  .string()
  .transform((v) =>
    v
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

export const envSchema = z
  .object({
    // Runtime & Server
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    HOST: z.string().min(1).default('0.0.0.0'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    TRUST_PROXY: booleanFromEnv.default(true),
    CORS_ALLOWED_ORIGINS: csvList.default(['http://localhost:5173']),
    PUBLIC_BASE_URL: z.string().url().default('http://localhost:3001'),

    // Security & Auth
    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
    JWT_ACCESS_TTL: z.string().min(2).default('15m'),
    JWT_REFRESH_TTL: z.string().min(2).default('7d'),
    APP_ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, 'APP_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)'),

    // Database & Redis
    DATABASE_URL: z
      .string()
      .min(1, 'DATABASE_URL is required')
      .refine(
        (url) => url.startsWith('postgres://') || url.startsWith('postgresql://'),
        'DATABASE_URL must be a valid PostgreSQL connection string',
      ),
    DATABASE_SSL: booleanFromEnv.default(false),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(15),
    REDIS_URL: z
      .string()
      .min(1, 'REDIS_URL is required')
      .refine(
        (url) => url.startsWith('redis://') || url.startsWith('rediss://'),
        'REDIS_URL must be a valid Redis connection string',
      ),

    // Google Gemini API Configuration (all model IDs configurable via env)
    GEMINI_API_KEY: z.string().optional().default(''),
    GEMINI_DEFAULT_MODEL: z.string().min(1).default('gemini-3.8-flash'),
    GEMINI_REASONING_MODEL: z.string().min(1).default('gemini-4-neon'),
    GEMINI_FAST_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
    GEMINI_FALLBACK_MODEL: z.string().min(1).default('gemini-3.5-flash-lite'),
    GEMINI_EMBEDDING_MODEL: z.string().min(1).default('gemini-embedding-001'),
    GEMINI_EMBEDDING_DIMENSIONS: z.coerce.number().int().min(128).max(3072).default(768),
    GEMINI_ALLOWED_MODELS: csvList.default([
      'gemini-3.8-flash',
      'gemini-3.6-flash',
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-4-hydrogen',
      'gemini-4-neon',
      'gemini-4-carbon',
    ]),
    GEMINI_SEARCH_GROUNDING_ENABLED: booleanFromEnv.default(true),
    GEMINI_MODEL_PRICING_JSON: z.string().optional().default(''),

    // Intelligent API Failure Handling, Conservative Voice Budgets & Circuit Breaker
    // Alexa hard limit is 8000ms. Keep voice generation budget conservative (default 3800ms primary + 1800ms fallback <= 6000ms).
    GEMINI_TIMEOUT_MS: z.coerce.number().int().min(500).max(5500).default(3800),
    GEMINI_FALLBACK_TIMEOUT_MS: z.coerce.number().int().min(500).max(3000).default(1800),
    GEMINI_WEB_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(12000),
    GEMINI_MAX_RETRIES: z.coerce.number().int().min(0).max(2).default(0),
    GEMINI_FALLBACK_BEHAVIOR: z
      .enum(['fallback_model', 'cached_response', 'graceful_message'])
      .default('fallback_model'),
    CIRCUIT_BREAKER_FAILURE_THRESHOLD: z.coerce.number().int().min(1).max(50).default(5),
    CIRCUIT_BREAKER_RESET_MS: z.coerce.number().int().min(1000).max(300000).default(30000),

    // API Usage Monitoring & Configurable Limits
    USAGE_DAILY_TOKEN_LIMIT: z.coerce.number().int().min(1000).default(500000),
    USAGE_MONTHLY_COST_LIMIT_USD: z.coerce.number().positive().default(25),
    USAGE_SOFT_WARNING_PERCENT: z.coerce.number().int().min(10).max(100).default(80),
    USAGE_LIMIT_ACTION: z.enum(['warn', 'downgrade_model', 'block']).default('warn'),

    // Conversation Engine (Phase 4)
    SESSION_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(1800),
    CONTINUATION_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    IDEMPOTENCY_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
    SESSION_LOCK_TTL_MS: z.coerce.number().int().min(1000).max(30000).default(8000),
    CONVERSATION_MAX_HISTORY_MESSAGES: z.coerce.number().int().min(2).max(100).default(20),
    CONVERSATION_VOICE_CONTEXT_TOKEN_BUDGET: z.coerce.number().int().min(200).max(8000).default(1600),
    CONVERSATION_WEB_CONTEXT_TOKEN_BUDGET: z.coerce.number().int().min(400).max(32000).default(4000),
    CONVERSATION_SUMMARY_TRIGGER_TURNS: z.coerce.number().int().min(3).max(50).default(8),

    // Semantic & Long-Term Memory Engine (Phase 5)
    EMBEDDING_TIMEOUT_MS: z.coerce.number().int().min(300).max(5000).default(1500),
    EMBEDDING_CACHE_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
    MEMORY_CACHE_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
    MEMORY_SIMILARITY_THRESHOLD: z.coerce.number().min(0.1).max(0.99).default(0.72),
    MEMORY_MIN_CONFIDENCE: z.coerce.number().min(0.1).max(1.0).default(0.55),
    MEMORY_DUPLICATE_THRESHOLD: z.coerce.number().min(0.8).max(1.0).default(0.94),
    MEMORY_TOP_K: z.coerce.number().int().min(1).max(20).default(5),
    MEMORY_VOICE_CONTEXT_TOKEN_BUDGET: z.coerce.number().int().min(60).max(1500).default(300),
    MEMORY_WEB_CONTEXT_TOKEN_BUDGET: z.coerce.number().int().min(100).max(4000).default(700),
    MEMORY_DEFAULT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(365),
    MEMORY_JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(3),

    // External Tool Execution Engine & Provider Cache TTLs (Phase 6)
    TOOL_DEFAULT_TIMEOUT_MS: z.coerce.number().int().min(500).max(5000).default(2500),
    TOOL_MAX_CALL_ROUNDS: z.coerce.number().int().min(1).max(5).default(3),
    TOOL_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(6),
    TOOL_WEATHER_CURRENT_CACHE_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(300),
    TOOL_WEATHER_FORECAST_CACHE_TTL_SECONDS: z.coerce.number().int().min(300).max(7200).default(1800),
    TOOL_CURRENCY_CACHE_TTL_SECONDS: z.coerce.number().int().min(300).max(7200).default(1800),
    TOOL_CRYPTO_CACHE_TTL_SECONDS: z.coerce.number().int().min(15).max(300).default(45),
    TOOL_SEARCH_CACHE_TTL_SECONDS: z.coerce.number().int().min(30).max(1800).default(180),
    TOOL_CONFIRMATION_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(180),

    // Amazon Alexa Custom Skill & Conservative 8-Second Deadline Guard
    ALEXA_SKILL_ID: z.string().optional().default(''),
    ALEXA_INVOCATION_NAME: z.string().min(2).default('my ai'),
    ALEXA_VERIFY_SIGNATURE: booleanFromEnv.default(true),
    // Conservative total backend budget leaving >= 1.5s for AVS + network + serialization
    ALEXA_MAX_LATENCY_MS: z.coerce
      .number()
      .int()
      .min(2500)
      .max(6500, 'ALEXA_MAX_LATENCY_MS must stay <= 6500ms to conservatively protect Alexa 8-second deadline')
      .default(6000),
    ALEXA_PROGRESSIVE_RESPONSE_DELAY_MS: z.coerce.number().int().min(300).max(3500).default(1200),

    // OAuth 2.0 Account Linking (Alexa <-> AIES)
    OAUTH_ISSUER: z.string().url().default('http://localhost:3001'),
    OAUTH_ALEXA_CLIENT_ID: z.string().min(3).default('aies-alexa-skill'),
    OAUTH_ALEXA_CLIENT_SECRET: z
      .string()
      .min(24, 'OAUTH_ALEXA_CLIENT_SECRET must be at least 24 characters'),
    OAUTH_ALLOWED_REDIRECT_URIS: csvList.default([
      'https://pitangui.amazon.com/api/skill/link/',
      'https://layla.amazon.com/api/skill/link/',
      'https://alexa.amazon.co.jp/api/skill/link/',
    ]),
    OAUTH_CODE_TTL_SECONDS: z.coerce.number().int().min(30).max(600).default(180),
    OAUTH_ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(300).max(86400).default(3600),
    OAUTH_REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(3600).max(31536000).default(2592000),
    OAUTH_REQUIRE_PKCE: booleanFromEnv.default(true),
    OAUTH_ALLOWED_SCOPES: csvList.default(['alexa:voice', 'assistant:read', 'assistant:write']),

    // Modular Real-Time Integration Providers
    WEATHER_PROVIDER: z.enum(['open-meteo', 'openweather']).default('open-meteo'),
    OPEN_METEO_BASE_URL: z.string().url().default('https://api.open-meteo.com/v1'),
    OPEN_METEO_GEOCODING_URL: z.string().url().default('https://geocoding-api.open-meteo.com/v1'),
    CURRENCY_PROVIDER: z.enum(['frankfurter']).default('frankfurter'),
    FRANKFURTER_BASE_URL: z.string().url().default('https://api.frankfurter.app'),
    CRYPTO_PROVIDER: z.enum(['coingecko']).default('coingecko'),
    COINGECKO_BASE_URL: z.string().url().default('https://api.coingecko.com/api/v3'),
    COINGECKO_API_KEY: z.string().optional().default(''),
    SEARCH_PROVIDER: z.enum(['gemini_grounding', 'tavily', 'brave']).default('gemini_grounding'),
    TAVILY_API_KEY: z.string().optional().default(''),
    BRAVE_SEARCH_API_KEY: z.string().optional().default(''),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.GEMINI_TIMEOUT_MS >= cfg.ALEXA_MAX_LATENCY_MS) {
      ctx.addIssue({
        code: 'custom',
        path: ['GEMINI_TIMEOUT_MS'],
        message: 'GEMINI_TIMEOUT_MS must be strictly less than ALEXA_MAX_LATENCY_MS',
      });
    }
    if (cfg.GEMINI_TIMEOUT_MS + cfg.GEMINI_FALLBACK_TIMEOUT_MS > cfg.ALEXA_MAX_LATENCY_MS) {
      ctx.addIssue({
        code: 'custom',
        path: ['GEMINI_FALLBACK_TIMEOUT_MS'],
        message:
          'GEMINI_TIMEOUT_MS + GEMINI_FALLBACK_TIMEOUT_MS must not exceed ALEXA_MAX_LATENCY_MS',
      });
    }
    if (cfg.NODE_ENV === 'production') {
      if (!cfg.ALEXA_VERIFY_SIGNATURE) {
        ctx.addIssue({
          code: 'custom',
          path: ['ALEXA_VERIFY_SIGNATURE'],
          message: 'ALEXA_VERIFY_SIGNATURE must be true in production',
        });
      }
      if (!cfg.OAUTH_REQUIRE_PKCE) {
        ctx.addIssue({
          code: 'custom',
          path: ['OAUTH_REQUIRE_PKCE'],
          message: 'OAUTH_REQUIRE_PKCE must be true in production',
        });
      }
      const placeholderSecrets: Array<[keyof typeof cfg, string]> = [
        ['JWT_ACCESS_SECRET', cfg.JWT_ACCESS_SECRET],
        ['JWT_REFRESH_SECRET', cfg.JWT_REFRESH_SECRET],
        ['OAUTH_ALEXA_CLIENT_SECRET', cfg.OAUTH_ALEXA_CLIENT_SECRET],
      ];
      for (const [key, val] of placeholderSecrets) {
        if (val.toLowerCase().includes('replace-with')) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} must not use a placeholder value in production`,
          });
        }
      }
      if (cfg.APP_ENCRYPTION_KEY === '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef') {
        ctx.addIssue({
          code: 'custom',
          path: ['APP_ENCRYPTION_KEY'],
          message: 'APP_ENCRYPTION_KEY must not use the example key in production',
        });
      }
      if (cfg.CORS_ALLOWED_ORIGINS.some((o) => o.startsWith('http://localhost'))) {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ALLOWED_ORIGINS'],
          message: 'CORS_ALLOWED_ORIGINS must not allow http://localhost in production',
        });
      }
    }
    if (cfg.GEMINI_MODEL_PRICING_JSON.trim().length > 0) {
      try {
        JSON.parse(cfg.GEMINI_MODEL_PRICING_JSON);
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['GEMINI_MODEL_PRICING_JSON'],
          message: 'GEMINI_MODEL_PRICING_JSON must be valid JSON',
        });
      }
    }
  });

export type AppEnv = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data;
}
