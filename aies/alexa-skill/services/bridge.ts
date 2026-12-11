import type {
  ChatResponse,
  ConversationResponseMode,
  UserRole,
} from '@aies/shared-types';
import type { ProgressiveFetchFn } from './progressiveResponse.js';

export interface LinkedAlexaUser {
  userId: string;
  role: UserRole;
  scopes: string[];
}

/**
 * Clean Dependency Injection bridge connecting Alexa Skill handlers to the
 * existing AIES backend services (OAuthService, ConversationService, MemoryService, ToolExecutor).
 * Zero AI, memory, or tool logic is duplicated inside the Alexa Skill.
 */
export interface AlexaBackendBridge {
  resolveLinkedUser(params: {
    accessToken?: string;
    alexaUserId?: string;
    locale?: string;
  }): Promise<LinkedAlexaUser | null>;

  handleConversationTurn(params: {
    userId: string;
    userRole: UserRole;
    alexaSessionId: string;
    existingAiesSessionId?: string;
    message: string;
    locale: string;
    responseMode?: ConversationResponseMode;
    requestId: string;
  }): Promise<ChatResponse>;

  terminateSession(params: {
    userId: string;
    aiesSessionId?: string;
  }): Promise<void>;
}

export interface CreateAiesSkillOptions {
  bridge: AlexaBackendBridge;
  expectedSkillId?: string;
  progressiveFetchFn?: ProgressiveFetchFn;
  enableProgressiveResponses?: boolean;
}
