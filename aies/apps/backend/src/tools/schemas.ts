import { z } from 'zod';

export const executeToolRequestSchema = z.object({
  toolId: z.string().trim().min(1, 'toolId is required').max(80),
  arguments: z.record(z.string(), z.unknown()).default({}),
  conversationId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  channel: z.enum(['alexa', 'web', 'api', 'voice_lab']).default('api'),
  confirmationId: z.string().uuid().optional(),
});

export type ValidatedExecuteToolRequest = z.infer<typeof executeToolRequestSchema>;

export const toolIdParamSchema = z.object({
  toolId: z.string().trim().min(1).max(80),
});

export const executionIdParamSchema = z.object({
  executionId: z.string().uuid('executionId must be a valid UUID'),
});

export const confirmationIdParamSchema = z.object({
  confirmationId: z.string().uuid('confirmationId must be a valid UUID'),
});

export const resolveConfirmationBodySchema = z.object({
  decision: z.enum(['approve', 'reject']),
});

export const listExecutionsQuerySchema = z.object({
  toolId: z.string().trim().min(1).max(80).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
