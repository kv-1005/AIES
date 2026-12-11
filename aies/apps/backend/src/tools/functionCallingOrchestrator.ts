import type {
  AiChannel,
  ConversationTurnMessage,
  NormalizedToolResult,
  UserRole,
} from '@aies/shared-types';
import type { Logger } from 'pino';
import type {
  GeminiFunctionTurn,
  GeminiRawUsage,
  GroundingSource,
  IGeminiClient,
  PromptBuildResult,
} from '../ai/types.js';
import { hashToolArgs } from './permissionGateway.js';
import type { ToolExecutor } from './toolExecutor.js';
import type { ToolRegistry } from './toolRegistry.js';

export interface FunctionCallingConfig {
  maxRounds: number;
}

export interface FunctionCallingInput {
  model: string;
  promptBuild: PromptBuildResult;
  history?: ConversationTurnMessage[];
  userId: string;
  userRole: UserRole;
  channel: AiChannel;
  conversationId?: string;
  sessionId?: string;
  deadlineMs: number;
  perCallTimeoutMs: number;
}

export interface FunctionCallingOutcome {
  handled: boolean;
  text: string;
  model: string;
  usageMetadata: GeminiRawUsage;
  sources: GroundingSource[];
  toolResults: NormalizedToolResult<unknown>[];
  roundsExecuted: number;
  loopGuardTriggered: boolean;
  durationMs: number;
}

/**
 * Bounded Gemini Function Calling loop.
 * - Converts ToolRegistry entries into official Gemini FunctionDeclarations
 * - Executes parallel tool calls strictly through ToolExecutor (Zod + Permission Gateway + Audit)
 * - Prevents infinite loops via maxRounds and duplicate-call signature detection
 * - Enforces remaining Alexa deadline budget on every round
 */
export class FunctionCallingOrchestrator {
  constructor(
    private readonly geminiClient: IGeminiClient,
    private readonly registry: ToolRegistry,
    private readonly executor: ToolExecutor,
    private readonly logger: Logger,
    private readonly config: FunctionCallingConfig,
  ) {}

  public async run(input: FunctionCallingInput): Promise<FunctionCallingOutcome> {
    const startMs = performance.now();
    const declarations = this.registry.toGeminiFunctionDeclarations({
      userRole: input.userRole,
    });

    const toolTurns: GeminiFunctionTurn[] = [];
    const allToolResults: NormalizedToolResult<unknown>[] = [];
    const allSources: GroundingSource[] = [];
    const seenSignatures = new Set<string>();

    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;
    let roundsExecuted = 0;
    let loopGuardTriggered = false;

    const remainingBudget = () =>
      Math.max(0, Math.floor(input.deadlineMs - (performance.now() - startMs)));

    for (let round = 0; round <= this.config.maxRounds; round++) {
      const budgetLeft = remainingBudget();
      if (budgetLeft < 350) {
        this.logger.warn(
          { channel: input.channel, round, budgetLeft },
          'Stopping function-calling loop to preserve remaining deadline budget',
        );
        break;
      }

      const allowFunctionCallsThisRound = round < this.config.maxRounds;
      const callTimeout = Math.min(input.perCallTimeoutMs, budgetLeft);

      const response = await this.geminiClient.generateContent({
        model: input.model,
        prompt: input.promptBuild.userPrompt,
        history: input.history,
        systemInstruction: input.promptBuild.systemInstruction,
        temperature: input.promptBuild.temperature,
        maxOutputTokens: input.promptBuild.maxOutputTokens,
        timeoutMs: callTimeout,
        functionDeclarations: allowFunctionCallsThisRound ? declarations : undefined,
        toolTurns: toolTurns.length > 0 ? toolTurns : undefined,
      });

      promptTokens += response.usageMetadata?.promptTokenCount ?? 0;
      completionTokens += response.usageMetadata?.candidatesTokenCount ?? 0;
      totalTokens +=
        response.usageMetadata?.totalTokenCount ??
        (response.usageMetadata?.promptTokenCount ?? 0) +
          (response.usageMetadata?.candidatesTokenCount ?? 0);

      if (response.sources) {
        allSources.push(...response.sources);
      }

      const calls = response.functionCalls ?? [];
      if (calls.length === 0) {
        return {
          handled: true,
          text: response.text,
          model: response.model,
          usageMetadata: {
            promptTokenCount: promptTokens,
            candidatesTokenCount: completionTokens,
            totalTokenCount: totalTokens,
          },
          sources: this.dedupeSources(allSources),
          toolResults: allToolResults,
          roundsExecuted,
          loopGuardTriggered,
          durationMs: Math.max(1, Math.round(performance.now() - startMs)),
        };
      }

      // Guard against infinite function-calling loops (maxRounds or repeated identical call)
      if (!allowFunctionCallsThisRound) {
        loopGuardTriggered = true;
        break;
      }

      const signatures = calls.map((c) => `${c.name}:${hashToolArgs(c.args)}`);
      if (signatures.every((sig) => seenSignatures.has(sig))) {
        loopGuardTriggered = true;
        this.logger.warn(
          { round, tools: calls.map((c) => c.name) },
          'Duplicate function-calling loop detected; aborting loop safely',
        );
        break;
      }
      for (const sig of signatures) seenSignatures.add(sig);

      roundsExecuted += 1;

      // Execute tool calls in parallel within remaining Alexa deadline (avoid sequential latency!)
      const toolBudget = Math.max(250, remainingBudget() - 600);
      const results = await Promise.all(
        calls.map((call) =>
          this.executor.execute({
            toolIdOrName: call.name,
            rawArguments: call.args,
            userId: input.userId,
            userRole: input.userRole,
            channel: input.channel,
            conversationId: input.conversationId,
            sessionId: input.sessionId,
            deadlineRemainingMs: toolBudget,
          }),
        ),
      );

      allToolResults.push(...results);
      for (const res of results) {
        for (const src of res.sources) {
          if (src.url) {
            allSources.push({ uri: src.url, title: src.title ?? src.provider });
          }
        }
      }

      toolTurns.push({
        calls,
        responses: calls.map((call, idx) => {
          const res = results[idx];
          return {
            ...(call.id ? { id: call.id } : {}),
            name: call.name,
            response: res
              ? {
                  success: res.success,
                  provider: res.provider,
                  retrievedAt: res.retrievedAt,
                  data: res.data,
                  voiceSummary: res.voiceSummary,
                  error: res.error,
                  requiresConfirmation: res.requiresConfirmation,
                  confirmationId: res.confirmationId,
                }
              : { success: false, error: { category: 'unknown', message: 'Missing tool result' } },
          };
        }),
      });
    }

    // Fallback synthesis from already-gathered tool summaries if deadline or loop guard stopped the loop
    const voiceSummaries = allToolResults
      .map((r) => r.voiceSummary ?? r.error?.message)
      .filter((s): s is string => typeof s === 'string' && s.length > 0);

    const fallbackText =
      voiceSummaries.length > 0
        ? voiceSummaries.join(' ')
        : 'I could not complete the requested external lookup within the time limit. Please try again.';

    return {
      handled: true,
      text: fallbackText,
      model: input.model,
      usageMetadata: {
        promptTokenCount: promptTokens,
        candidatesTokenCount: completionTokens,
        totalTokenCount: totalTokens,
      },
      sources: this.dedupeSources(allSources),
      toolResults: allToolResults,
      roundsExecuted,
      loopGuardTriggered,
      durationMs: Math.max(1, Math.round(performance.now() - startMs)),
    };
  }

  private dedupeSources(sources: GroundingSource[]): GroundingSource[] {
    const seen = new Set<string>();
    const out: GroundingSource[] = [];
    for (const s of sources) {
      if (!s.uri || seen.has(s.uri)) continue;
      seen.add(s.uri);
      out.push(s);
    }
    return out;
  }
}
