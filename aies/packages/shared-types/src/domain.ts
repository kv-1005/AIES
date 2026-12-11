import type { FallbackBehavior, PersonalityPreset, ResponseLength, ResponseMode, UsageLimitAction } from './ai.js';

export type UserRole = 'admin' | 'user';

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  alexaUserId: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface UserPreferences {
  userId: string;
  assistantName: string;
  preferredLanguage: string;
  defaultResponseMode: ResponseMode;
  responseLength: ResponseLength;
  personalityPreset: PersonalityPreset;
  customSystemInstruction: string | null;
  geminiModel: string;
  geminiFallbackModel: string;
  fallbackBehavior: FallbackBehavior;
  geminiTemperature: number;
  memoryEnabled: boolean;
  autoMemoryConsent: boolean;
  preferredNewsSources: string[];
  dailyBriefingSections: string[];
  timezone: string;
}

export interface UsageLimitRecord {
  id: string;
  userId: string | null;
  dailyTokenLimit: number;
  monthlyCostLimitUsd: number;
  softWarningPercent: number;
  enforcementAction: UsageLimitAction;
  isActive: boolean;
}

export type IntegrationProviderType =
  | 'gemini'
  | 'alexa'
  | 'web_search'
  | 'news'
  | 'weather'
  | 'sports'
  | 'finance'
  | 'google_calendar'
  | 'home_assistant'
  | 'mqtt';

export type IntegrationStatus = 'connected' | 'disconnected' | 'degraded' | 'error';

export interface IntegrationSummary {
  id: string;
  providerType: IntegrationProviderType;
  displayName: string;
  status: IntegrationStatus;
  hasCredentials: boolean;
  lastHealthCheckAt: string | null;
  lastError: string | null;
}
