import { Redis } from 'ioredis';
import type { Logger } from 'pino';

export interface RedisHealthResult {
  connected: boolean;
  latencyMs: number;
  error?: string;
}

export function sanitizeRedisErrorMessage(message: string): string {
  return message
    .replace(/rediss?:\/\/[^\s'"]+/gi, '[REDACTED_REDIS_URL]')
    .replace(/\/\/[^/\s@'"]+:[^/\s@'"]+@/g, '//[REDACTED_CREDENTIALS]@')
    .replace(/(password|passwd|pwd|username|user|auth)\s*[:=]\s*[^\s,;'"}\]]+/gi, '$1=[REDACTED]');
}

export function parseRedisHostname(redisUrl: string): string {
  try {
    const parsed = new URL(redisUrl);
    return parsed.hostname || 'unknown';
  } catch {
    return 'unknown';
  }
}

export function createRedisClient(redisUrl: string, logger: Logger): Redis {
  const host = parseRedisHostname(redisUrl);

  const client = new Redis(redisUrl, {
    family: 0,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 2500,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(times * 250, 3000),
  });

  logger.info(
    { component: 'redis', event: 'init', host, family: 0, status: client.status },
    'Redis client initialized',
  );

  client.on('connect', () => {
    logger.info(
      { component: 'redis', event: 'connect', host, status: client.status },
      'Redis client connecting',
    );
  });

  client.on('ready', () => {
    logger.info(
      { component: 'redis', event: 'ready', host, status: client.status },
      'Redis client ready',
    );
  });

  // Prevent unhandled error event crashes while surfacing structured diagnostics without secrets
  client.on('error', (error: unknown) => {
    const errorName = error instanceof Error ? error.name : 'Error';
    const rawMessage = error instanceof Error ? error.message : String(error);
    logger.error(
      {
        component: 'redis',
        event: 'error',
        host,
        status: client.status,
        errorName,
        errorMessage: sanitizeRedisErrorMessage(rawMessage),
      },
      'Redis client error',
    );
  });

  client.on('close', () => {
    logger.warn(
      { component: 'redis', event: 'close', host, status: client.status },
      'Redis connection closed',
    );
  });

  client.on('reconnecting', (delayMs: unknown) => {
    logger.warn(
      {
        component: 'redis',
        event: 'reconnecting',
        host,
        status: client.status,
        ...(typeof delayMs === 'number' ? { delayMs } : {}),
      },
      'Redis client reconnecting',
    );
  });

  return client;
}

export async function initializeRedisConnection(
  client: Redis,
  logger: Logger,
  timeoutMs = 3000,
): Promise<boolean> {
  if (client.status === 'ready') {
    return true;
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      client.off('ready', onReady);
    };

    const finish = (connected: boolean): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(connected);
    };

    const onReady = (): void => {
      finish(true);
    };

    client.once('ready', onReady);

    timer = setTimeout(() => {
      logger.warn(
        {
          component: 'redis',
          event: 'startup_connect_timeout',
          status: client.status,
          timeoutMs,
        },
        'Redis startup initialization timed out; continuing in degraded mode',
      );
      finish(false);
    }, timeoutMs);
    timer.unref?.();

    if (client.status === 'wait') {
      client.connect().catch((error: unknown) => {
        const errorName = error instanceof Error ? error.name : 'Error';
        const rawMessage = error instanceof Error ? error.message : String(error);
        logger.warn(
          {
            component: 'redis',
            event: 'startup_connect_failed',
            status: client.status,
            errorName,
            errorMessage: sanitizeRedisErrorMessage(rawMessage),
          },
          'Redis startup connection failed; continuing in degraded mode',
        );
        finish(false);
      });
    }
  });
}

export async function closeRedisConnection(
  client: Redis,
  logger: Logger,
  timeoutMs = 2000,
): Promise<void> {
  const currentStatus = client.status;

  if (currentStatus === 'end') {
    return;
  }

  if (currentStatus !== 'ready') {
    logger.info(
      { component: 'redis', event: 'shutdown_disconnect', status: currentStatus },
      'Disconnecting non-ready Redis client during shutdown',
    );
    client.disconnect(false);
    return;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const quitPromise = client.quit();
    // Prevent unhandled rejection if quit settles after timeout
    quitPromise.catch(() => {});

    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
      timer.unref?.();
    });

    const outcome = await Promise.race([
      quitPromise.then(() => 'quit' as const),
      timeoutPromise,
    ]);

    if (outcome === 'timeout') {
      logger.warn(
        { component: 'redis', event: 'shutdown_quit_timeout', status: client.status, timeoutMs },
        'Redis quit timed out during shutdown; forcing disconnect',
      );
      client.disconnect(false);
    }
  } catch (error: unknown) {
    const errorName = error instanceof Error ? error.name : 'Error';
    const rawMessage = error instanceof Error ? error.message : String(error);
    logger.warn(
      {
        component: 'redis',
        event: 'shutdown_quit_error',
        status: client.status,
        errorName,
        errorMessage: sanitizeRedisErrorMessage(rawMessage),
      },
      'Redis quit failed during shutdown; forcing disconnect',
    );
    client.disconnect(false);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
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
    const rawMessage = err instanceof Error ? err.message : 'Unknown Redis error';
    return {
      connected: false,
      latencyMs,
      error: sanitizeRedisErrorMessage(rawMessage),
    };
  }
}
