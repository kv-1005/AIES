import pino, { type Logger } from 'pino';

export function createLogger(level = 'info', nodeEnv = 'development'): Logger {
  const isDev = nodeEnv === 'development';

  return pino({
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.apiKey',
        '*.api_key',
        '*.password',
        '*.passwordHash',
        '*.secret',
        '*.token',
        '*.accessToken',
        '*.refreshToken',
        '*.encryptedCredentials',
        '*.prompt',
        '*.userPrompt',
        '*.systemInstruction',
        '*.customSystemInstruction',
        '*.geminiApiKey',
        '*.message',
        '*.reply',
        '*.contentText',
        '*.runningSummary',
        '*.content',
        '*.memoryContent',
        '*.embedding',
      ],
      censor: '[REDACTED]',
    },
    ...(isDev
      ? {
          transport: {
            target: 'pino-pretty',
            options: {
              colorize: true,
              translateTime: 'SYS:standard',
              ignore: 'pid,hostname',
            },
          },
        }
      : {}),
  });
}
