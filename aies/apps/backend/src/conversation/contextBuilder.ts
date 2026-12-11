import type {
  AiChannel,
  ConversationMessage,
  ConversationTurnMessage,
} from '@aies/shared-types';
import type { ConversationHistoryRepository } from './conversationHistory.js';
import { estimateTokenCount } from './types.js';

export interface ContextBuilderConfig {
  voiceContextTokenBudget: number;
  webContextTokenBudget: number;
  summaryTriggerTurns: number;
  maxSummaryChars?: number;
}

export interface BuiltConversationContext {
  history: ConversationTurnMessage[];
  runningSummary: string | null;
  summaryUpdated: boolean;
  relevantMemoriesBlock: string | null;
  selectedMemoryCount: number;
  selectedMessageCount: number;
  omittedMessageCount: number;
  estimatedHistoryTokens: number;
  estimatedMemoryTokens: number;
  tokenBudget: number;
}

/**
 * Constructs ordered, token-budgeted Gemini conversation context and maintains
 * lightweight rolling summaries without spending an extra LLM round-trip per turn.
 */
export class ContextBuilder {
  private readonly maxSummaryChars: number;

  constructor(
    private readonly historyRepo: ConversationHistoryRepository,
    private readonly config: ContextBuilderConfig,
  ) {
    this.maxSummaryChars = config.maxSummaryChars ?? 800;
  }

  public build(params: {
    channel: AiChannel;
    recentMessages: ConversationMessage[];
    existingSummary?: string | null;
    turnCount: number;
    currentMessageText: string;
    relevantMemoriesBlock?: string | null;
    selectedMemoryCount?: number;
    estimatedMemoryTokens?: number;
  }): BuiltConversationContext {
    const isVoice = params.channel === 'alexa' || params.channel === 'voice_lab';
    const totalBudget = isVoice
      ? this.config.voiceContextTokenBudget
      : this.config.webContextTokenBudget;

    // Reserve tokens for the current user turn, existing summary, and injected memories
    const currentTokens = estimateTokenCount(params.currentMessageText);
    const summaryTokens = params.existingSummary
      ? estimateTokenCount(params.existingSummary)
      : 0;
    const memoryTokens =
      params.estimatedMemoryTokens ??
      (params.relevantMemoriesBlock ? estimateTokenCount(params.relevantMemoriesBlock) : 0);
    const historyBudget = Math.max(120, totalBudget - currentTokens - summaryTokens - memoryTokens);

    const { selected, omitted, tokensUsed } = this.historyRepo.selectWithinTokenBudget(
      params.recentMessages,
      historyBudget,
    );

    const history: ConversationTurnMessage[] = selected
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.contentText,
      }));

    let runningSummary = params.existingSummary?.trim() || null;
    let summaryUpdated = false;

    const shouldSummarize =
      omitted.length > 0 ||
      (params.turnCount >= this.config.summaryTriggerTurns && selected.length >= 6);

    if (shouldSummarize) {
      const sourceForSummary = omitted.length > 0 ? omitted : selected.slice(0, 4);
      const compactSnippet = this.buildCompactExtractiveSummary(
        runningSummary,
        sourceForSummary,
      );
      if (compactSnippet && compactSnippet !== runningSummary) {
        runningSummary = compactSnippet;
        summaryUpdated = true;
      }
    }

    return {
      history,
      runningSummary,
      summaryUpdated,
      relevantMemoriesBlock: params.relevantMemoriesBlock ?? null,
      selectedMemoryCount: params.selectedMemoryCount ?? 0,
      selectedMessageCount: history.length,
      omittedMessageCount: omitted.length,
      estimatedHistoryTokens: tokensUsed,
      estimatedMemoryTokens: memoryTokens,
      tokenBudget: totalBudget,
    };
  }

  private buildCompactExtractiveSummary(
    existingSummary: string | null,
    messagesToFold: ConversationMessage[],
  ): string | null {
    const lines: string[] = [];
    if (existingSummary) {
      lines.push(existingSummary);
    }

    for (const msg of messagesToFold) {
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      const prefix = msg.role === 'user' ? 'User' : 'Assistant';
      const firstSentence = msg.contentText
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
      if (firstSentence) {
        lines.push(`${prefix}: ${firstSentence}`);
      }
    }

    if (lines.length === 0) return null;

    const merged = lines.join(' | ');
    if (merged.length <= this.maxSummaryChars) {
      return merged;
    }
    // Keep the most recent portion of the rolling summary within maxSummaryChars
    return merged.slice(merged.length - this.maxSummaryChars).trim();
  }
}
