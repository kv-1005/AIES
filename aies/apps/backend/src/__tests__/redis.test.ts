import net from 'node:net';
import type { Logger } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkRedisHealth,
  closeRedisConnection,
  createRedisClient,
  initializeRedisConnection,
  parseRedisHostname,
  sanitizeRedisErrorMessage,
} from '../database/redis.js';
import { RedisToolCache } from '../tools/toolCache.js';

interface RecordedLog {
  level: 'info' | 'warn' | 'error' | 'debug';
  obj: Record<string, unknown>;
  msg?: string;
}

function createMockLogger(): { logger: Logger; logs: RecordedLog[] } {
  const logs: RecordedLog[] = [];
  const record =
    (level: RecordedLog['level']) =>
    (obj: Record<string, unknown>, msg?: string): void => {
      logs.push({ level, obj, msg });
    };

  const logger = {
    info: vi.fn(record('info')),
    warn: vi.fn(record('warn')),
    error: vi.fn(record('error')),
    debug: vi.fn(record('debug')),
  } as unknown as Logger;

  return { logger, logs };
}

async function startMockRespServer(options?: {
  hangQuit?: boolean;
}): Promise<{ server: net.Server; port: number; close: () => Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const store = new Map<string, string>();

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));

    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (buffer.includes('\r\n')) {
        // Parse basic RESP arrays: *N\r\n$len\r\nARG\r\n...
        if (!buffer.startsWith('*')) {
          buffer = '';
          break;
        }
        const lines = buffer.split('\r\n');
        const argCount = Number.parseInt(lines[0].slice(1), 10);
        const neededLines = 1 + argCount * 2;
        if (lines.length < neededLines + 1) {
          break;
        }

        const args: string[] = [];
        for (let i = 0; i < argCount; i += 1) {
          args.push(lines[2 + i * 2] ?? '');
        }
        buffer = lines.slice(neededLines).join('\r\n');

        const cmd = (args[0] ?? '').toUpperCase();
        if (cmd === 'INFO') {
          const payload = 'redis_version:7.2.0\r\nloading:0\r\n';
          socket.write(`$${Buffer.byteLength(payload)}\r\n${payload}\r\n`);
        } else if (cmd === 'PING') {
          socket.write('+PONG\r\n');
        } else if (cmd === 'AUTH' || cmd === 'CLIENT' || cmd === 'SELECT') {
          socket.write('+OK\r\n');
        } else if (cmd === 'SET') {
          store.set(args[1] ?? '', args[2] ?? '');
          socket.write('+OK\r\n');
        } else if (cmd === 'GET') {
          const val = store.get(args[1] ?? '');
          if (val === undefined) {
            socket.write('$-1\r\n');
          } else {
            socket.write(`$${Buffer.byteLength(val)}\r\n${val}\r\n`);
          }
        } else if (cmd === 'QUIT') {
          if (!options?.hangQuit) {
            socket.write('+OK\r\n');
            socket.end();
          }
        } else {
          socket.write('+OK\r\n');
        }
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as net.AddressInfo;

  return {
    server,
    port: addr.port,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function getUnusedPort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const port = (srv.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

describe('Redis client lifecycle, diagnostics, health, and graceful shutdown', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('extracts hostname safely and sanitizes credentials from error messages', () => {
    expect(parseRedisHostname('redis://default:superSecret123@redis.railway.internal:6379')).toBe(
      'redis.railway.internal',
    );
    expect(parseRedisHostname('not-a-valid-url')).toBe('unknown');

    const sanitized = sanitizeRedisErrorMessage(
      'Failed connecting to rediss://admin:topSecretPass@redis.internal:6379 with password=mySecret',
    );
    expect(sanitized).not.toContain('topSecretPass');
    expect(sanitized).not.toContain('mySecret');
    expect(sanitized).toContain('[REDACTED_REDIS_URL]');
    expect(sanitized).toContain('password=[REDACTED]');
  });

  it('connects successfully with dual-stack family: 0, logs lifecycle events without secrets, reports healthy, and preserves cache behavior', async () => {
    const mockServer = await startMockRespServer();
    cleanups.push(mockServer.close);

    const { logger, logs } = createMockLogger();
    const secretPassword = 'ultra-secret-redis-password-999';
    const redisUrl = `redis://default:${secretPassword}@127.0.0.1:${mockServer.port}`;
    const client = createRedisClient(redisUrl, logger);
    cleanups.push(async () => {
      await closeRedisConnection(client, logger, 500);
    });

    // Verify preserved options + dual-stack DNS family: 0 without altering TLS
    expect(client.options.family).toBe(0);
    expect(client.options.lazyConnect).toBe(true);
    expect(client.options.maxRetriesPerRequest).toBe(1);
    expect(client.options.connectTimeout).toBe(2500);
    expect(client.options.enableReadyCheck).toBe(true);
    expect(client.options.tls).toBeUndefined();

    const initialized = await initializeRedisConnection(client, logger, 2000);
    expect(initialized).toBe(true);
    expect(client.status).toBe('ready');

    // Verify health reporting structure and accuracy
    const health = await checkRedisHealth(client);
    expect(health.connected).toBe(true);
    expect(typeof health.latencyMs).toBe('number');
    expect(health.error).toBeUndefined();

    // Verify existing Redis cache behavior still works
    const toolCache = new RedisToolCache(client, logger);
    await toolCache.set('test-key', { value: 42 }, 60);
    const cached = await toolCache.get<{ value: number }>('test-key');
    expect(cached).toEqual({ value: 42 });

    // Verify structured lifecycle logs and zero secret leakage
    const events = logs.map((l) => l.obj.event);
    expect(events).toContain('init');
    expect(events).toContain('connect');
    expect(events).toContain('ready');

    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).toContain('"host":"127.0.0.1"');
    expect(serializedLogs).not.toContain(secretPassword);
    expect(serializedLogs).not.toContain(redisUrl);
  });

  it('handles connection failure cleanly within bounded timeout, logs sanitized error diagnostics, and reports unhealthy', async () => {
    const unusedPort = await getUnusedPort();
    const { logger, logs } = createMockLogger();
    const secretPassword = 'never-leak-this-password';
    const redisUrl = `redis://appuser:${secretPassword}@127.0.0.1:${unusedPort}`;
    const client = createRedisClient(redisUrl, logger);
    cleanups.push(async () => {
      await closeRedisConnection(client, logger, 500);
    });

    const initialized = await initializeRedisConnection(client, logger, 600);
    expect(initialized).toBe(false);
    expect(client.status).not.toBe('ready');

    // Existing Redis cache gracefully degrades when not ready
    const toolCache = new RedisToolCache(client, logger);
    await expect(toolCache.get('missing-key')).resolves.toBeNull();
    await expect(toolCache.set('missing-key', { ok: true }, 30)).resolves.toBeUndefined();

    // Health check reports connected: false with exact shape
    const health = await checkRedisHealth(client);
    expect(health.connected).toBe(false);
    expect(typeof health.latencyMs).toBe('number');
    expect(typeof health.error).toBe('string');
    expect(health.error).not.toContain(secretPassword);

    const errorLog = logs.find((l) => l.level === 'error' && l.obj.event === 'error');
    expect(errorLog).toBeDefined();
    expect(typeof errorLog?.obj.errorName).toBe('string');
    expect(typeof errorLog?.obj.errorMessage).toBe('string');
    expect(typeof errorLog?.obj.status).toBe('string');
    expect(errorLog?.obj.host).toBe('127.0.0.1');

    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain(secretPassword);
    expect(serializedLogs).not.toContain('appuser');
    expect(serializedLogs).not.toContain(redisUrl);
  });

  it('shuts down immediately without calling quit() when Redis is disconnected (wait status)', async () => {
    const unusedPort = await getUnusedPort();
    const { logger, logs } = createMockLogger();
    const client = createRedisClient(`redis://127.0.0.1:${unusedPort}`, logger);
    const quitSpy = vi.spyOn(client, 'quit');
    const disconnectSpy = vi.spyOn(client, 'disconnect');

    expect(client.status).toBe('wait');
    await closeRedisConnection(client, logger, 500);

    expect(quitSpy).not.toHaveBeenCalled();
    expect(disconnectSpy).toHaveBeenCalledWith(false);
    expect(logs.some((l) => l.obj.event === 'shutdown_disconnect')).toBe(true);
  });

  it('enforces bounded shutdown timeout if Redis quit() hangs', async () => {
    const mockServer = await startMockRespServer({ hangQuit: true });
    cleanups.push(mockServer.close);

    const { logger, logs } = createMockLogger();
    const client = createRedisClient(`redis://127.0.0.1:${mockServer.port}`, logger);

    const initialized = await initializeRedisConnection(client, logger, 2000);
    expect(initialized).toBe(true);

    const start = Date.now();
    await closeRedisConnection(client, logger, 150);
    const elapsedMs = Date.now() - start;

    expect(elapsedMs).toBeLessThan(1000);
    expect(logs.some((l) => l.obj.event === 'shutdown_quit_timeout')).toBe(true);
  });
});
