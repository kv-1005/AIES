import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { WebSocketServer } from 'ws';
import { PostgresUsageStore, type ICachedResponseProvider } from './ai/index.js';
import { createApp } from './app.js';
import { PostgresAuthStore } from './auth/index.js';
import { parseEnv } from './config/env.js';
import { createLogger } from './config/logger.js';
import {
  PostgresConversationStore,
  RedisContinuationStore,
  RedisIdempotencyStore,
  RedisSessionCache,
} from './conversation/index.js';
import { checkPostgresHealth, createPostgresPool } from './database/postgres.js';
import {
  checkRedisHealth,
  closeRedisConnection,
  createRedisClient,
  initializeRedisConnection,
} from './database/redis.js';
import {
  PostgresMemoryJobStore,
  PostgresMemoryStore,
  RedisEmbeddingCache,
  RedisMemoryCache,
} from './memory/index.js';
import { PostgresOAuthStore, buildDefaultAlexaOAuthClient } from './oauth/index.js';
import {
  PostgresToolAuditStore,
  PostgresToolConfirmationStore,
  RedisToolCache,
  RedisToolRateLimiter,
} from './tools/index.js';

// Load root .env if present (Railway injects variables directly into process.env)
const rootEnvPath = path.resolve(fileURLToPath(import.meta.url), '../../../../.env');
dotenv.config({ path: rootEnvPath });
dotenv.config();

const env = parseEnv(process.env);
const logger = createLogger(env.LOG_LEVEL, env.NODE_ENV);

const pgPool = createPostgresPool(env);
const redisClient = createRedisClient(env.REDIS_URL, logger);

// Explicitly initialize Redis on startup with a bounded timeout; failure is non-fatal
void initializeRedisConnection(redisClient, logger, 3000);

const oauthStore = new PostgresOAuthStore(pgPool);
// Seed/sync default Alexa OAuth client non-fatally on startup
void oauthStore
  .upsertClient(
    buildDefaultAlexaOAuthClient({
      clientId: env.OAUTH_ALEXA_CLIENT_ID,
      clientSecret: env.OAUTH_ALEXA_CLIENT_SECRET,
      redirectUris: env.OAUTH_ALLOWED_REDIRECT_URIS,
      allowedScopes: env.OAUTH_ALLOWED_SCOPES,
      requirePkce: env.OAUTH_REQUIRE_PKCE,
    }),
  )
  .catch((err) => {
    logger.warn({ err }, 'Could not sync default Alexa OAuth client on startup');
  });

const redisCacheProvider: ICachedResponseProvider = {
  async get(cacheKey: string): Promise<string | null> {
    if (redisClient.status !== 'ready') return null;
    return redisClient.get(`aies:cache:ai:${cacheKey}`);
  },
  async set(cacheKey: string, value: string, ttlSeconds: number): Promise<void> {
    if (redisClient.status !== 'ready') return;
    await redisClient.set(`aies:cache:ai:${cacheKey}`, value, 'EX', ttlSeconds);
  },
};

const app = createApp({
  env,
  logger,
  healthDeps: {
    checkPostgres: () => checkPostgresHealth(pgPool),
    checkRedis: () => checkRedisHealth(redisClient),
  },
  authDeps: {
    authStore: new PostgresAuthStore(pgPool),
    oauthStore,
  },
  aiDeps: {
    usageStore: new PostgresUsageStore(pgPool, logger),
    cacheProvider: redisCacheProvider,
  },
  conversationDeps: {
    conversationStore: new PostgresConversationStore(pgPool),
    sessionCache: new RedisSessionCache(redisClient, logger),
    continuationStore: new RedisContinuationStore(redisClient, logger),
    idempotencyStore: new RedisIdempotencyStore(redisClient, logger),
  },
  memoryDeps: {
    memoryStore: new PostgresMemoryStore(pgPool),
    memoryCache: new RedisMemoryCache(redisClient, logger),
    embeddingCache: new RedisEmbeddingCache(redisClient, logger),
    jobStore: new PostgresMemoryJobStore(pgPool, logger),
    redis: redisClient,
  },
  toolDeps: {
    toolCache: new RedisToolCache(redisClient, logger),
    rateLimiter: new RedisToolRateLimiter(redisClient, logger),
    auditStore: new PostgresToolAuditStore(pgPool, logger),
    confirmationStore: new PostgresToolConfirmationStore(pgPool),
  },
});

const server = http.createServer(app);

// Baseline WebSocket gateway (/ws) for real-time dashboard events (expanded in Phase 9)
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (socket) => {
  socket.send(
    JSON.stringify({
      type: 'system.connected',
      timestamp: new Date().toISOString(),
      service: 'aies-backend',
    }),
  );
});

server.listen(env.PORT, env.HOST, () => {
  logger.info(
    {
      host: env.HOST,
      port: env.PORT,
      environment: env.NODE_ENV,
      defaultModel: env.GEMINI_DEFAULT_MODEL,
      fallbackModel: env.GEMINI_FALLBACK_MODEL,
      alexaDeadlineMs: env.ALEXA_MAX_LATENCY_MS,
      alexaSignatureVerification: env.ALEXA_VERIFY_SIGNATURE,
      oauthPkceRequired: env.OAUTH_REQUIRE_PKCE,
    },
    'AIES Backend server started',
  );
});

const SHUTDOWN_TIMEOUT_MS = 8000;
let shutdownInProgress = false;

async function shutdown(signal: string): Promise<void> {
  if (shutdownInProgress) {
    logger.warn({ signal }, 'Graceful shutdown already in progress; ignoring duplicate signal');
    return;
  }
  shutdownInProgress = true;
  logger.info({ signal }, 'Graceful shutdown initiated');

  const forceExitTimer = setTimeout(() => {
    logger.error({ signal, timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  try {
    wss.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });
    await Promise.allSettled([pgPool.end(), closeRedisConnection(redisClient, logger, 2000)]);
    clearTimeout(forceExitTimer);
    logger.info('AIES Backend shut down cleanly');
    process.exit(0);
  } catch (err) {
    clearTimeout(forceExitTimer);
    logger.error({ err, signal }, 'Error during graceful shutdown');
    process.exit(1);
  }
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
