import { GoogleGenAI, type Content, type Part } from '@google/genai';
import type {
  GeminiFunctionCall,
  GeminiGenerationParams,
  GeminiRawResult,
  GroundingSource,
  IGeminiClient,
} from './types.js';

export class GeminiClientError extends Error {
  public readonly statusCode?: number;
  public readonly errorCode?: string;
  public readonly isTimeout: boolean;

  constructor(
    message: string,
    options?: { statusCode?: number; errorCode?: string; isTimeout?: boolean; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'GeminiClientError';
    this.statusCode = options?.statusCode;
    this.errorCode = options?.errorCode;
    this.isTimeout = options?.isTimeout ?? false;
  }
}

export interface GoogleGenAiClientOptions {
  apiKey: string;
}

/**
 * Thin, injectable wrapper around the official @google/genai SDK.
 * Enforces strict request timeouts and never exposes or logs the API key.
 */
export class GoogleGenAiClient implements IGeminiClient {
  private readonly apiKey: string;
  private sdkClient: GoogleGenAI | null = null;

  constructor(options: GoogleGenAiClientOptions) {
    this.apiKey = options.apiKey.trim();
  }

  public isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  private getSdkClient(): GoogleGenAI {
    if (!this.isConfigured()) {
      throw new GeminiClientError('Gemini API key is not configured', {
        statusCode: 401,
        errorCode: 'API_KEY_MISSING',
      });
    }
    if (!this.sdkClient) {
      this.sdkClient = new GoogleGenAI({ apiKey: this.apiKey });
    }
    return this.sdkClient;
  }

  public async generateContent(params: GeminiGenerationParams): Promise<GeminiRawResult> {
    const start = performance.now();
    const client = this.getSdkClient();
    const controller = new AbortController();

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        controller.abort();
        reject(
          new GeminiClientError(`Gemini request timed out after ${params.timeoutMs}ms`, {
            statusCode: 504,
            errorCode: 'TIMEOUT',
            isTimeout: true,
          }),
        );
      }, params.timeoutMs);
    });

    try {
      const hasStructuredHistory =
        (params.history && params.history.length > 0) ||
        (params.toolTurns && params.toolTurns.length > 0);

      let contents: string | Content[];
      if (hasStructuredHistory) {
        const turns: Content[] = [];
        for (const turn of params.history ?? []) {
          turns.push({
            role: turn.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: turn.content }],
          });
        }
        turns.push({ role: 'user', parts: [{ text: params.prompt }] });

        for (const toolTurn of params.toolTurns ?? []) {
          const callParts: Part[] = toolTurn.calls.map((fc) => ({
            functionCall: {
              ...(fc.id ? { id: fc.id } : {}),
              name: fc.name,
              args: fc.args,
            },
          }));
          turns.push({ role: 'model', parts: callParts });

          const responseParts: Part[] = toolTurn.responses.map((fr) => ({
            functionResponse: {
              ...(fr.id ? { id: fr.id } : {}),
              name: fr.name,
              response: fr.response,
            },
          }));
          turns.push({ role: 'user', parts: responseParts });
        }
        contents = turns;
      } else {
        contents = params.prompt;
      }

      const toolsConfig =
        params.functionDeclarations && params.functionDeclarations.length > 0
          ? [{ functionDeclarations: params.functionDeclarations }]
          : params.enableSearchGrounding
            ? [{ googleSearch: {} }]
            : undefined;

      const sdkPromise = client.models.generateContent({
        model: params.model,
        contents,
        config: {
          systemInstruction: params.systemInstruction,
          temperature: params.temperature,
          maxOutputTokens: params.maxOutputTokens,
          abortSignal: controller.signal,
          ...(toolsConfig ? { tools: toolsConfig } : {}),
        },
      });
      // Prevent unhandled rejection if timeoutPromise wins the race and aborts sdkPromise
      sdkPromise.catch(() => {});

      const response = await Promise.race([sdkPromise, timeoutPromise]);
      const durationMs = Math.max(1, Math.round(performance.now() - start));

      const rawFunctionCalls: GeminiFunctionCall[] = (response.functionCalls ?? [])
        .filter((fc): fc is typeof fc & { name: string } => typeof fc.name === 'string' && fc.name.length > 0)
        .map((fc) => ({
          ...(fc.id ? { id: fc.id } : {}),
          name: fc.name,
          args: (fc.args as Record<string, unknown> | undefined) ?? {},
        }));

      const text = (response.text ?? '').trim();
      const firstCandidate = response.candidates?.[0];
      const finishReason = firstCandidate?.finishReason
        ? String(firstCandidate.finishReason)
        : undefined;

      if (!text && rawFunctionCalls.length === 0 && finishReason === 'SAFETY') {
        throw new GeminiClientError('Response blocked by safety filters', {
          statusCode: 422,
          errorCode: 'SAFETY_BLOCKED',
        });
      }

      const sources: GroundingSource[] = [];
      const groundingChunks = firstCandidate?.groundingMetadata?.groundingChunks;
      if (Array.isArray(groundingChunks)) {
        for (const chunk of groundingChunks) {
          const uri = chunk?.web?.uri;
          if (typeof uri === 'string' && uri.length > 0) {
            sources.push({
              uri,
              ...(typeof chunk.web?.title === 'string' ? { title: chunk.web.title } : {}),
            });
          }
        }
      }

      const usageMetadata = response.usageMetadata
        ? {
            ...(response.usageMetadata.promptTokenCount !== undefined
              ? { promptTokenCount: response.usageMetadata.promptTokenCount }
              : {}),
            ...(response.usageMetadata.candidatesTokenCount !== undefined
              ? { candidatesTokenCount: response.usageMetadata.candidatesTokenCount }
              : {}),
            ...(response.usageMetadata.totalTokenCount !== undefined
              ? { totalTokenCount: response.usageMetadata.totalTokenCount }
              : {}),
          }
        : undefined;

      return {
        text,
        model: params.model,
        ...(finishReason ? { finishReason } : {}),
        ...(usageMetadata ? { usageMetadata } : {}),
        ...(sources.length > 0 ? { sources } : {}),
        ...(rawFunctionCalls.length > 0 ? { functionCalls: rawFunctionCalls } : {}),
        durationMs,
      };
    } catch (err) {
      if (err instanceof GeminiClientError) {
        throw err;
      }

      const statusCode = extractStatusCode(err);
      const rawMessage = err instanceof Error ? err.message : 'Gemini SDK error';
      // Scrub any accidental key substring before wrapping
      const safeMessage = this.apiKey ? rawMessage.split(this.apiKey).join('[REDACTED]') : rawMessage;

      throw new GeminiClientError(safeMessage, {
        statusCode,
        isTimeout: controller.signal.aborted,
        cause: err,
      });
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  }
}

function extractStatusCode(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null) {
    const candidate = err as { status?: unknown; statusCode?: unknown; code?: unknown };
    if (typeof candidate.status === 'number') return candidate.status;
    if (typeof candidate.statusCode === 'number') return candidate.statusCode;
    if (typeof candidate.code === 'number') return candidate.code;
  }
  return undefined;
}
