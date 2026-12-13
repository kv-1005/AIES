import type { AlexaBackendBridge } from '@aies/alexa-skill';
import type { Logger } from 'pino';
import type { ConversationService } from '../conversation/conversationService.js';
import { chatRequestSchema } from '../conversation/schemas.js';
import type { OAuthService } from '../oauth/oauthService.js';

/**
 * Connects the ASK SDK v2 skill directly to existing AIES OAuthService and
 * ConversationService (which orchestrates MemoryService, AiService, and ToolExecutor).
 * Emits structured latency & operational telemetry while never logging tokens or user utterances.
 */
export function createAlexaBackendBridge(deps: {
  oauthService: OAuthService;
  conversationService: ConversationService;
  logger?: Logger;
}): AlexaBackendBridge {
  return {
    async resolveLinkedUser(params) {
      const startMs = performance.now();
      const result = await deps.oauthService.resolveAlexaIdentityDetailed({
        accessToken: params.accessToken,
        alexaUserId: params.alexaUserId,
        locale: params.locale,
      });
      const authLatencyMs = Math.max(1, Math.round(performance.now() - startMs));

      if (!result.ok || !result.identity) {
        deps.logger?.warn(
          {
            event: 'alexa_auth_unlinked',
            reason: result.reason ?? 'access_token_invalid',
            ...result.diagnostics,
            locale: params.locale,
            authLatencyMs,
          },
          'Alexa request arrived without a valid linked OAuth token',
        );
        return null;
      }

      const resolved = result.identity;
      deps.logger?.debug(
        {
          event: 'alexa_auth_resolved',
          linkedUserId: resolved.userId,
          locale: params.locale,
          authLatencyMs,
        },
        'Alexa OAuth identity verified',
      );

      return {
        userId: resolved.userId,
        role: resolved.role,
        scopes: resolved.scopes,
      };
    },

    async handleConversationTurn(params) {
      const startMs = performance.now();
      const language = params.locale.toLowerCase().startsWith('hi') ? 'hi' : undefined;
      const parsed = chatRequestSchema.parse({
        sessionId: params.existingAiesSessionId,
        message: params.message,
        channel: 'alexa',
        responseMode: params.responseMode,
        language,
        includeSsml: true,
        requestId: params.requestId,
      });

      const response = await deps.conversationService.sendMessage(
        params.userId,
        parsed,
        params.requestId,
      );

      const conversationLatencyMs = Math.max(1, Math.round(performance.now() - startMs));
      deps.logger?.info(
        {
          event: 'alexa_turn_completed',
          alexaRequestId: params.requestId,
          linkedUserId: params.userId,
          conversationId: response.sessionId,
          locale: params.locale,
          intent: response.intent,
          selectedModel: response.modelId,
          responseStatus: response.status,
          fallbackUsed: response.fallbackUsed,
          isContinuation: response.isContinuation,
          hasMoreChunks: response.hasMoreChunks,
          conversationLatencyMs,
        },
        'Alexa voice turn completed',
      );

      return response;
    },

    async terminateSession(params) {
      if (!params.aiesSessionId) return;
      await deps.conversationService.deleteSession(params.aiesSessionId, params.userId);
      deps.logger?.info(
        {
          event: 'alexa_session_terminated',
          linkedUserId: params.userId,
          conversationId: params.aiesSessionId,
        },
        'Alexa conversation session terminated',
      );
    },
  };
}
