import { z } from 'zod';

export const aiGenerateRequestSchema = z.object({
  prompt: z.string().trim().min(1, 'Prompt is required').max(8000, 'Prompt exceeds maximum length'),
  channel: z.enum(['alexa', 'web', 'api', 'voice_lab']).default('api'),
  mode: z
    .enum(['normal', 'detailed', 'learning', 'professional', 'quick', 'conversational'])
    .default('normal'),
  personality: z
    .enum([
      'professional_assistant',
      'friendly_companion',
      'technical_expert',
      'learning_assistant',
      'concise_assistant',
    ])
    .default('friendly_companion'),
  responseLength: z.enum(['short', 'medium', 'detailed']).default('medium'),
  language: z.string().trim().min(2).max(16).default('en-IN'),
  modelOverride: z.string().trim().min(1).max(80).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.number().int().min(32).max(4096).optional(),
  customSystemInstruction: z.string().trim().max(1000).optional(),
  enableSearchGrounding: z.boolean().optional(),
  includeSsml: z.boolean().optional(),
  userId: z.string().uuid().optional(),
  conversationId: z.string().uuid().optional(),
});

export type ValidatedAiGenerateRequest = z.infer<typeof aiGenerateRequestSchema>;

export const modelPricingOverrideSchema = z.record(
  z.string().min(1),
  z.object({
    inputPerMillionUsd: z.number().nonnegative(),
    outputPerMillionUsd: z.number().nonnegative(),
  }),
);
