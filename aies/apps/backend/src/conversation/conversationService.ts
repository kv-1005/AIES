import crypto from 'node:crypto';
import type {
  ChatResponse,
  ConversationMessage,
  ConversationSession,
} from '@aies/shared-types';
import { validateAlexaSsml, wrapPlainTextAsSsml } from '@aies/shared-utils';
import type { Logger } from 'pino';
import { aiGenerateRequestSchema, type AiService } from '../ai/index.js';
import type { MemoryService } from '../memory/memoryService.js';
import type { ContextBuilder } from './contextBuilder.js';
import type { ConversationHistoryRepository } from './conversationHistory.js';
import type { IntentClassifier } from './intentClassifier.js';
import type { LanguageManager } from './languageManager.js';
import type { ReferenceResolver } from './referenceResolver.js';
import type { ResponseModeManager } from './responseModeManager.js';
import type { ValidatedChatRequest } from './schemas.js';
import type { SessionManager } from './sessionManager.js';
import type { IIdempotencyStore } from './types.js';
import type { VoiceContinuationManager } from './voiceContinuationManager.js';

export interface ConversationServiceConfig {
  alexaMaxLatencyMs: number;
  idempotencyTtlSeconds: number;
}

export interface ConversationServiceDeps {
  config: ConversationServiceConfig;
  aiService: AiService;
  sessionManager: SessionManager;
  historyRepo: ConversationHistoryRepository;
  contextBuilder: ContextBuilder;
  intentClassifier: IntentClassifier;
  referenceResolver: ReferenceResolver;
  responseModeManager: ResponseModeManager;
  languageManager: LanguageManager;
  voiceContinuationManager: VoiceContinuationManager;
  idempotencyStore: IIdempotencyStore;
  memoryService?: MemoryService;
  logger: Logger;
}

/**
 * Multi-turn Conversation Engine orchestrator.
 * Channel-independent, strictly user-scoped, concurrency-safe per session,
 * and reuses Phase 3 AiService without rewriting it.
 */
export class ConversationService {
  constructor(private readonly deps: ConversationServiceDeps) {}

  public async sendMessage(
    userId: string,
    input: ValidatedChatRequest,
    idempotencyKeyHeader?: string,
  ): Promise<ChatResponse> {
    const turnStartMs = performance.now();
    const effectiveRequestId = idempotencyKeyHeader?.trim() || input.requestId?.trim();

    // 1. Resolve or create session (strictly owner-scoped)
    const session = input.sessionId
      ? await this.deps.sessionManager.getOwnedSession(input.sessionId, userId)
      : await this.deps.sessionManager.createSession({
          userId,
          channel: input.channel,
          responseMode: input.responseMode,
          language: input.language,
          title: input.message.slice(0, 80),
        });

    // 2. Serialize all concurrent turns within the same session
    return this.deps.sessionManager.withSessionLock(session.id, async () => {
      const idempotencyCompositeKey = effectiveRequestId
        ? `${userId}:${session.id}:${effectiveRequestId}`
        : undefined;

      if (idempotencyCompositeKey) {
        const replayed = await this.deps.idempotencyStore.get(idempotencyCompositeKey);
        if (replayed) {
          return {
            ...replayed,
            idempotentReplay: true,
          };
        }
      }

      // Reload fresh session inside lock in case an earlier queued message updated mode/language/turns
      const activeSession = await this.deps.sessionManager.getOwnedSession(session.id, userId);
      const isVoice = input.channel === 'alexa' || input.channel === 'voice_lab';

      // 3. Check voice continuation fast path (zero Gemini call needed!)
      if (this.deps.voiceContinuationManager.isContinuationRequest(input.message)) {
        const continuation = await this.deps.voiceContinuationManager.consumeNextChunk(
          activeSession.id,
          userId,
        );
        if (continuation.found) {
          const updatedSession = await this.deps.sessionManager.updateSessionState(
            activeSession.id,
            { turnCountDelta: 1 },
          );
          const durationMs = Math.max(1, Math.round(performance.now() - turnStartMs));
          const response: ChatResponse = {
            sessionId: activeSession.id,
            messageId: continuation.messageId ?? crypto.randomUUID(),
            reply: continuation.chunkText,
            spokenText: continuation.spokenText,
            ssml: continuation.ssml,
            ssmlValid: continuation.ssmlValid,
            intent: 'FOLLOW_UP',
            responseMode: activeSession.responseMode,
            language: activeSession.language,
            languageCompatibility: this.deps.languageManager.getCompatibility(
              activeSession.language,
            ),
            modelId: 'voice_continuation',
            status: 'success',
            fallbackUsed: false,
            isContinuation: true,
            hasMoreChunks: continuation.hasMoreChunks,
            remainingChunks: continuation.remainingChunks,
            idempotentReplay: false,
            turnCount: updatedSession.turnCount,
            durationMs,
            usage: {
              inputTokens: 0,
              outputTokens: 0,
              totalTokens: 0,
              estimatedCostUsd: 0,
              usageEstimated: false,
            },
          };

          if (idempotencyCompositeKey) {
            await this.deps.idempotencyStore.set(
              idempotencyCompositeKey,
              response,
              this.deps.config.idempotencyTtlSeconds,
            );
          }
          return response;
        }
      }

      // 4. Resolve response mode & language changes for this session
      const modeRes = this.deps.responseModeManager.resolve({
        currentMode: activeSession.responseMode,
        explicitMode: input.responseMode,
        message: input.message,
      });

      const langRes = this.deps.languageManager.resolve({
        currentLanguage: activeSession.language,
        explicitLanguage: input.language,
        message: input.message,
        channel: input.channel,
      });

      // Deterministic fast-path for pure preference-switch commands (no Gemini round-trip needed)
      if (modeRes.isModeSwitchOnly || langRes.isLanguageSwitchOnly) {
        const confirmationText = modeRes.isModeSwitchOnly
          ? `Okay, I've switched this conversation to ${modeRes.mode.toLowerCase().replace('_', ' ')} mode.`
          : `Okay, I've set the conversation language to ${langRes.language === 'tanglish' ? 'Tanglish' : langRes.language.toUpperCase()}.`;

        const userMsgId = crypto.randomUUID();
        const assistantMsgId = crypto.randomUUID();

        await this.deps.historyRepo.appendMessage({
          id: userMsgId,
          conversationId: activeSession.id,
          userId,
          role: 'user',
          contentText: input.message,
          intentCategory: 'TASK_REQUEST',
          languageDetected: langRes.language,
          responseMode: modeRes.mode,
          clientRequestId: effectiveRequestId ?? null,
        });

        const ssml =
          isVoice || input.includeSsml ? wrapPlainTextAsSsml(confirmationText) : undefined;

        await this.deps.historyRepo.appendMessage({
          id: assistantMsgId,
          conversationId: activeSession.id,
          userId,
          role: 'assistant',
          contentText: confirmationText,
          spokenSsml: ssml ?? null,
          intentCategory: 'TASK_REQUEST',
          languageDetected: langRes.language,
          responseMode: modeRes.mode,
          latencyMs: Math.max(1, Math.round(performance.now() - turnStartMs)),
        });

        const updatedSession = await this.deps.sessionManager.updateSessionState(
          activeSession.id,
          {
            responseMode: modeRes.mode,
            language: langRes.language,
            turnCountDelta: 1,
          },
        );

        const response: ChatResponse = {
          sessionId: activeSession.id,
          messageId: assistantMsgId,
          reply: confirmationText,
          ...(isVoice || input.includeSsml
            ? {
                spokenText: confirmationText,
                ssml,
                ssmlValid: ssml ? validateAlexaSsml(ssml).valid : undefined,
              }
            : {}),
          intent: 'TASK_REQUEST',
          responseMode: modeRes.mode,
          language: langRes.language,
          languageCompatibility: langRes.compatibility,
          modelId: 'deterministic_preference',
          status: 'success',
          fallbackUsed: false,
          isContinuation: false,
          hasMoreChunks: false,
          remainingChunks: 0,
          idempotentReplay: false,
          turnCount: updatedSession.turnCount,
          durationMs: Math.max(1, Math.round(performance.now() - turnStartMs)),
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            estimatedCostUsd: 0,
            usageEstimated: false,
          },
        };

        if (idempotencyCompositeKey) {
          await this.deps.idempotencyStore.set(
            idempotencyCompositeKey,
            response,
            this.deps.config.idempotencyTtlSeconds,
          );
        }
        return response;
      }

      // 5. Load recent history & relevant semantic memories in parallel, resolve references, classify intent
      const [recentMessages, memorySelection] = await Promise.all([
        this.deps.historyRepo.getRecentMessages(activeSession.id),
        this.deps.memoryService
          ? this.deps.memoryService
              .retrieveRelevantForContext({
                userId,
                query: input.message,
                channel: input.channel,
              })
              .catch(() => ({ memories: [], formattedBlock: null, estimatedTokens: 0 }))
          : Promise.resolve({ memories: [], formattedBlock: null, estimatedTokens: 0 }),
      ]);

      const referenceRes = this.deps.referenceResolver.resolve(input.message, recentMessages);

      const intent = this.deps.intentClassifier.classify({
        message: input.message,
        hasHistory: recentMessages.length > 0,
        hasResolvedReference: referenceRes.hasReference,
        channel: input.channel,
      });

      const context = this.deps.contextBuilder.build({
        channel: input.channel,
        recentMessages,
        existingSummary: activeSession.runningSummary,
        turnCount: activeSession.turnCount,
        currentMessageText: input.message,
        relevantMemoriesBlock: memorySelection.formattedBlock,
        selectedMemoryCount: memorySelection.memories.length,
        estimatedMemoryTokens: memorySelection.estimatedTokens,
      });

      // 6. Persist incoming user turn durably
      const userMsgId = crypto.randomUUID();
      await this.deps.historyRepo.appendMessage({
        id: userMsgId,
        conversationId: activeSession.id,
        userId,
        role: 'user',
        contentText: input.message,
        intentCategory: intent,
        languageDetected: langRes.language,
        responseMode: modeRes.mode,
        clientRequestId: effectiveRequestId ?? null,
        resolvedReference: referenceRes.resolvedHint ?? null,
      });

      // 7. Compute remaining Alexa deadline budget before calling Phase 3 AiService
      const elapsedBeforeAiMs = Math.round(performance.now() - turnStartMs);
      const voiceDeadlineRemainingMs = isVoice
        ? Math.max(0, this.deps.config.alexaMaxLatencyMs - elapsedBeforeAiMs)
        : undefined;

      // 8. Delegate to Phase 3 AiService (reused directly without rewriting!)
      const aiInput = aiGenerateRequestSchema.parse({
        prompt: input.message,
        channel: input.channel,
        mode: modeRes.mappedStyle.aiMode,
        personality: modeRes.mappedStyle.personality,
        responseLength: modeRes.mappedStyle.responseLength,
        language: langRes.bcp47,
        customSystemInstruction: modeRes.mappedStyle.styleInstruction,
        includeSsml: input.includeSsml || isVoice,
        userId,
        conversationId: activeSession.id,
      });

      // Avoid unnecessary function-calling schema overhead on pure offline voice queries
      // while keeping tools enabled for all real-time, weather, currency, crypto, news, and web queries.
      const shouldEnableTools = !isVoice || needsExternalToolsForVoice(input.message);

      const aiResult = await this.deps.aiService.generate(aiInput, {
        history: context.history,
        conversationSummary: context.runningSummary ?? undefined,
        resolvedReferenceHint: referenceRes.resolvedHint,
        languageInstruction: langRes.promptInstruction,
        relevantMemoriesBlock: context.relevantMemoriesBlock ?? undefined,
        deadlineOverrideMs: voiceDeadlineRemainingMs,
        enableTools: shouldEnableTools,
        sessionId: activeSession.id,
      });

      // 9. Persist assistant message & update voice continuation state
      const assistantMsgId = crypto.randomUUID();
      const totalDurationMs = Math.max(1, Math.round(performance.now() - turnStartMs));

      await this.deps.historyRepo.appendMessage({
        id: assistantMsgId,
        conversationId: activeSession.id,
        userId,
        role: 'assistant',
        contentText: aiResult.text,
        spokenSsml: aiResult.ssml ?? null,
        intentCategory: intent,
        languageDetected: langRes.language,
        responseMode: modeRes.mode,
        tokenInput: aiResult.usage.inputTokens,
        tokenOutput: aiResult.usage.outputTokens,
        latencyMs: totalDurationMs,
        metadata: {
          modelId: aiResult.modelId,
          status: aiResult.status,
          fallbackUsed: aiResult.fallbackUsed,
          contextMessagesUsed: context.selectedMessageCount,
          contextMessagesOmitted: context.omittedMessageCount,
        },
      });

      const chunks = aiResult.chunks ?? [];
      const hasMoreChunks = Boolean(aiResult.hasMoreChunks && chunks.length > 1);
      if (hasMoreChunks) {
        await this.deps.voiceContinuationManager.savePendingChunks({
          sessionId: activeSession.id,
          userId,
          messageId: assistantMsgId,
          chunks,
        });
      } else {
        await this.deps.voiceContinuationManager.clear(activeSession.id);
      }

      const updatedSession = await this.deps.sessionManager.updateSessionState(activeSession.id, {
        responseMode: modeRes.mode,
        language: langRes.language,
        primaryCategory: intent,
        turnCountDelta: 1,
        ...(context.summaryUpdated ? { runningSummary: context.runningSummary } : {}),
      });

      // Non-blocking async memory extraction & semantic summarization (never blocks voice/chat reply)
      if (this.deps.memoryService) {
        this.deps.memoryService.schedulePostTurnProcessing({
          userId,
          conversationId: activeSession.id,
          userMessage: input.message,
          turnCount: updatedSession.turnCount,
        });
      }

      this.deps.logger.info(
        {
          sessionId: activeSession.id,
          channel: input.channel,
          intent,
          responseMode: modeRes.mode,
          language: langRes.language,
          referenceDetected: referenceRes.hasReference,
          contextMessagesUsed: context.selectedMessageCount,
          modelId: aiResult.modelId,
          status: aiResult.status,
          hasMoreChunks,
          durationMs: totalDurationMs,
        },
        'Conversation turn completed',
      );

      const response: ChatResponse = {
        sessionId: activeSession.id,
        messageId: assistantMsgId,
        reply: aiResult.text,
        ...(aiResult.spokenText !== undefined ? { spokenText: aiResult.spokenText } : {}),
        ...(aiResult.ssml !== undefined ? { ssml: aiResult.ssml } : {}),
        ...(aiResult.ssmlValid !== undefined ? { ssmlValid: aiResult.ssmlValid } : {}),
        intent,
        responseMode: modeRes.mode,
        language: langRes.language,
        languageCompatibility: langRes.compatibility,
        ...(referenceRes.resolvedHint ? { referenceResolved: referenceRes.resolvedHint } : {}),
        modelId: aiResult.modelId,
        status: aiResult.status,
        fallbackUsed: aiResult.fallbackUsed,
        ...(aiResult.fallbackReason ? { fallbackReason: aiResult.fallbackReason } : {}),
        isContinuation: false,
        hasMoreChunks,
        remainingChunks: hasMoreChunks ? Math.max(0, chunks.length - 1) : 0,
        idempotentReplay: false,
        turnCount: updatedSession.turnCount,
        durationMs: totalDurationMs,
        usage: aiResult.usage,
      };

      if (idempotencyCompositeKey) {
        await this.deps.idempotencyStore.set(
          idempotencyCompositeKey,
          response,
          this.deps.config.idempotencyTtlSeconds,
        );
      }

      return response;
    });
  }

  public async listSessions(
    userId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ConversationSession[]; total: number }> {
    return this.deps.sessionManager.listUserSessions(userId, page, limit);
  }

  public async getSession(sessionId: string, userId: string): Promise<ConversationSession> {
    return this.deps.sessionManager.getOwnedSession(sessionId, userId, {
      allowEndedOrExpired: true,
    });
  }

  public async getSessionMessages(
    sessionId: string,
    userId: string,
    page: number,
    limit: number,
  ): Promise<{ items: ConversationMessage[]; total: number }> {
    // Enforce strict cross-user ownership before returning messages
    await this.deps.sessionManager.getOwnedSession(sessionId, userId, {
      allowEndedOrExpired: true,
    });
    return this.deps.historyRepo.listMessagesPaginated(sessionId, page, limit);
  }

  public async deleteSession(sessionId: string, userId: string): Promise<void> {
    await this.deps.sessionManager.terminateSession(sessionId, userId);
    await this.deps.voiceContinuationManager.clear(sessionId);
  }
}

const VOICE_REALTIME_TOOL_PATTERN =
  /\b(weather|forecast|temperature|rain|humidity|wind|climate|convert|currency|exchange rate|usd|inr|eur|gbp|jpy|rupees?|dollars?|euros?|pounds?|crypto|cryptocurrency|bitcoin|btc|ethereum|eth|solana|sol|dogecoin|doge|price of|market cap|news|latest|today|tonight|tomorrow|current|currently|right now|live|recent|trending|score|match|fixture|stock|search|look up|find out|update)\b/i;

export function needsExternalToolsForVoice(message: string): boolean {
  return VOICE_REALTIME_TOOL_PATTERN.test(message);
}
