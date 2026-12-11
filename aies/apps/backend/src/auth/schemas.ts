import { z } from 'zod';

export const registerRequestSchema = z.object({
  email: z.string().trim().email('Valid email address is required').toLowerCase().max(255),
  password: z
    .string()
    .min(10, 'Password must be at least 10 characters')
    .max(128, 'Password exceeds maximum length')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number'),
  displayName: z.string().trim().min(2, 'Display name must be at least 2 characters').max(120),
});

export type ValidatedRegisterRequest = z.infer<typeof registerRequestSchema>;

export const loginRequestSchema = z.object({
  email: z.string().trim().email('Valid email address is required').toLowerCase().max(255),
  password: z.string().min(1, 'Password is required').max(128),
});

export type ValidatedLoginRequest = z.infer<typeof loginRequestSchema>;

export const refreshTokenRequestSchema = z.object({
  refreshToken: z.string().trim().min(20, 'Refresh token is required').max(512),
});

export const logoutRequestSchema = z.object({
  refreshToken: z.string().trim().min(20).max(512).optional(),
  revokeAllSessions: z.boolean().default(false),
});
