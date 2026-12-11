import { z } from 'zod';

export const conversationResponseModeSchema = z.enum([
  'NORMAL',
  'CONCISE',
  'DETAILED',
  'TECHNICAL',
  'VOICE_FRIENDLY',
]);

export const supportedLanguageSchema = z.enum(['en', 'hi', 'ta', 'tanglish']);

export const chatRequestSchema = z.object({
  sessionId: z.string().uuid('sessionId must be a valid UUID').optional(),
  message: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty')
    .max(8000, 'Message exceeds maximum length'),
  channel: z.enum(['alexa', 'web', 'api', 'voice_lab']).default('web'),
  responseMode: conversationResponseModeSchema.optional(),
  language: supportedLanguageSchema.optional(),
  includeSsml: z.boolean().optional(),
  requestId: z.string().trim().min(1).max(128).optional(),
});

export type ValidatedChatRequest = z.infer<typeof chatRequestSchema>;

export const sessionIdParamSchema = z.object({
  sessionId: z.string().uuid('sessionId must be a valid UUID'),
});

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
