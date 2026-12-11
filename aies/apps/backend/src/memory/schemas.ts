import { z } from 'zod';

export const memoryCategorySchema = z.enum([
  'PERSONAL_PREFERENCE',
  'USER_PROFILE',
  'EDUCATION',
  'PROFESSIONAL_INTEREST',
  'PROJECT',
  'COMMUNICATION_PREFERENCE',
  'RECURRING_ACTIVITY',
  'IMPORTANT_EVENT',
]);

export const memoryTypeSchema = z.enum(['preference', 'fact', 'summary', 'episode']);

export const memoryConflictStatusSchema = z.enum([
  'none',
  'conflicting',
  'superseded',
  'confirmed',
]);

export const createMemorySchema = z.object({
  content: z
    .string()
    .trim()
    .min(3, 'Memory content must be at least 3 characters')
    .max(2000, 'Memory content exceeds 2000 character limit'),
  category: memoryCategorySchema.default('PERSONAL_PREFERENCE'),
  memoryType: memoryTypeSchema.default('fact'),
  factKey: z.string().trim().min(2).max(120).optional(),
  sourceConversationId: z.string().uuid().optional(),
  confidenceScore: z.number().min(0).max(1).default(0.9),
  importanceScore: z.number().min(0).max(1).default(0.7),
  isEpisodic: z.boolean().default(false),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  confirmOverwriteConflict: z.boolean().default(false),
});

export type ValidatedCreateMemory = z.infer<typeof createMemorySchema>;

export const updateMemorySchema = z
  .object({
    content: z.string().trim().min(3).max(2000).optional(),
    category: memoryCategorySchema.optional(),
    factKey: z.string().trim().min(2).max(120).nullable().optional(),
    confidenceScore: z.number().min(0).max(1).optional(),
    importanceScore: z.number().min(0).max(1).optional(),
    conflictStatus: memoryConflictStatusSchema.optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: 'At least one field must be provided for update',
  });

export type ValidatedUpdateMemory = z.infer<typeof updateMemorySchema>;

export const memoryIdParamSchema = z.object({
  memoryId: z.string().uuid('memoryId must be a valid UUID'),
});

export const listMemoryQuerySchema = z.object({
  category: memoryCategorySchema.optional(),
  episodicOnly: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === 'true'),
  includeConflicting: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => (v === undefined ? true : v === true || v === 'true')),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const searchMemoryQuerySchema = z.object({
  q: z.string().trim().min(1, 'Search query q is required').max(500),
  topK: z.coerce.number().int().min(1).max(20).optional(),
  category: memoryCategorySchema.optional(),
  minSimilarity: z.coerce.number().min(0.1).max(0.99).optional(),
});

export const updateConsentSchema = z.object({
  memoryEnabled: z.boolean(),
  explicitConsentGranted: z.boolean(),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  allowEpisodicSummaries: z.boolean().optional(),
  deleteExistingOnWithdraw: z.boolean().default(false),
});

export type ValidatedUpdateConsent = z.infer<typeof updateConsentSchema>;
