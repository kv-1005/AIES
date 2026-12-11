import type { ToolSourceAttribution } from '@aies/shared-types';
import { z } from 'zod';
import type { IGeminiClient } from '../../ai/types.js';
import {
  ToolProviderError,
  type RegisteredTool,
  type ToolExecutionContext,
  type ToolProviderOutput,
} from '../../tools/types.js';

export const searchToolInputSchema = z.object({
  query: z.string().trim().min(2, 'Search query must be at least 2 characters').max(400),
  focus: z.enum(['general', 'news', 'research']).default('general'),
});

export type SearchToolInput = z.infer<typeof searchToolInputSchema>;

export interface NormalizedSearchData {
  query: string;
  focus: 'general' | 'news' | 'research';
  summary: string;
  citations: Array<{ title: string; url: string }>;
  grounded: boolean;
}

export interface GeminiSearchConfig {
  model: string;
  enabled: boolean;
  cacheTtlSeconds: number;
  timeoutMs: number;
  geminiClient: IGeminiClient;
}

export function createGeminiSearchGroundingTool(
  config: GeminiSearchConfig,
): RegisteredTool<SearchToolInput, NormalizedSearchData> {
  return {
    toolId: 'search.gemini_grounding',
    name: 'search_web',
    description:
      'Search the live web using Gemini Search Grounding for current events, news, and recent facts, returning a grounded summary and verified source URLs.',
    provider: 'gemini_search_grounding',
    inputSchema: searchToolInputSchema,
    parametersJsonSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Web search query for current events, recent news, or up-to-date facts.',
        },
        focus: {
          type: 'string',
          enum: ['general', 'news', 'research'],
          description: 'Optional focus mode. Defaults to "general".',
        },
      },
      required: ['query'],
    },
    permissionLevel: 'AUTHENTICATED_READ',
    riskLevel: 'LOW',
    idempotent: true,
    timeoutMs: config.timeoutMs,
    maxRetries: 0, // Do not retry slow search calls inside voice deadlines
    cachePolicy: {
      enabled: true,
      ttlSeconds: config.cacheTtlSeconds,
      scope: 'GLOBAL',
    },
    rateLimit: { maxRequests: 15, windowSeconds: 60 },
    execute: async (
      args: SearchToolInput,
      ctx: ToolExecutionContext,
    ): Promise<ToolProviderOutput<NormalizedSearchData>> => {
      if (!config.enabled || !config.geminiClient.isConfigured()) {
        throw new ToolProviderError(
          'provider_unavailable',
          'Gemini Search Grounding is not enabled or GEMINI_API_KEY is not configured.',
          { retryable: false, statusCode: 503 },
        );
      }

      const retrievedAt = new Date().toISOString();
      const raw = await config.geminiClient.generateContent({
        model: config.model,
        prompt: `Find current, factual information for this ${args.focus} search query and summarize concisely in 2 to 4 plain sentences without fabricating any sources: ${args.query}`,
        systemInstruction:
          'You are a web research synthesizer using Google Search grounding. Provide factual, current summaries grounded strictly in search results. Never fabricate URLs or sources.',
        temperature: 0.2,
        maxOutputTokens: 320,
        timeoutMs: ctx.timeoutMs,
        enableSearchGrounding: true,
      });

      // Preserve ONLY real URLs returned by Gemini groundingMetadata (never fabricate URLs)
      const uniqueCitations: Array<{ title: string; url: string }> = [];
      const seenUrls = new Set<string>();
      for (const src of raw.sources ?? []) {
        if (!src.uri || seenUrls.has(src.uri)) continue;
        seenUrls.add(src.uri);
        uniqueCitations.push({
          title: src.title ?? src.uri,
          url: src.uri,
        });
      }

      const sources: ToolSourceAttribution[] = uniqueCitations.map((c) => ({
        provider: 'Gemini Search Grounding',
        url: c.url,
        title: c.title,
        retrievedAt,
      }));

      const data: NormalizedSearchData = {
        query: args.query,
        focus: args.focus,
        summary: raw.text,
        citations: uniqueCitations,
        grounded: uniqueCitations.length > 0,
      };

      return {
        data,
        voiceSummary: raw.text,
        retrievedAt,
        sources,
        auditSummary: {
          focus: args.focus,
          citationCount: uniqueCitations.length,
          grounded: data.grounded,
        },
      };
    },
  };
}
