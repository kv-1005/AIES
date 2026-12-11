import { Redis } from 'ioredis';

export interface RedisHealthResult {
  connected: boolean;
  latencyMs: number;
  error?: string;
}

export function createRedisClient(redisUrl: string): Redis {
  const client = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 2500,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(times * 250, 3000),
  });

  // Prevent unhandled error event crashes when Redis is temporarily unreachable
  client.on('error', () => {
    // Handled via health checks and structured operation logs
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
