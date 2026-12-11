import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { createLogger } from '../config/logger.js';

export interface RedisHealthResult {
  connected: boolean;
  latencyMs: number;
  error?: string;
}

function sanitizeRedisErrorMessage(message: string): string {
  return message
    .replace(/rediss?:\/\/[^\s'"]+/gi, '[REDACTED_REDIS_URL]')
    .replace(/\/\/[^/\s@'"]+:[^/\s@'"]+@/g, '//[REDACTED_CREDENTIALS]@')
    .replace(/(password|passwd|pwd|username|user|auth)\s*[:=]\s*[^\s,;'"}\]]+/gi, '$1=[REDACTED]');
}

export function createRedisClient(redisUrl: string, logger?: Logger): Redis {
  const log =
    logger ?? createLogger(process.env.LOG_LEVEL ?? 'info', process.env.NODE_ENV ?? 'development');

  const client = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 2500,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(times * 250, 3000),
  });

  client.on('connect', () => {
    log.info({ component: 'redis', event: 'connect' }, 'Redis client connecting');
  });

  client.on('ready', () => {
    log.info({ component: 'redis', event: 'ready' }, 'Redis client ready');
  });

  // Prevent unhandled error event crashes while surfacing structured diagnostics without secrets
  client.on('error', (error: unknown) => {
    const errorName = error instanceof Error ? error.name : 'Error';
    const rawMessage = error instanceof Error ? error.message : String(error);
    log.error(
      {
        component: 'redis',
        event: 'error',
        errorName,
        errorMessage: sanitizeRedisErrorMessage(rawMessage),
      },
      'Redis client error',
    );
  });

  client.on('close', () => {
    log.warn({ component: 'redis', event: 'close' }, 'Redis connection closed');
  });

  client.on('reconnecting', (delayMs: unknown) => {
    log.warn(
      {
        component: 'redis',
        event: 'reconnecting',
        ...(typeof delayMs === 'number' ? { delayMs } : {}),
      },
      'Redis client reconnecting',
    );
  });

  return client;
}

export async function checkRedisHealth(client: Redis): Promise<RedisHealthResult> {
  const start = performance.now();
  try {
    if (client.status === 'wait') {
      await client.connect();
    }
    const pong = await client.ping();
    const latencyMs = Math.round(performance.now() - start);
    return {
      connected: pong === 'PONG',
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    return {
      connected: false,
      latencyMs,
      error: err instanceof Error ? err.message : 'Unknown Redis error',
    };
  }
}
