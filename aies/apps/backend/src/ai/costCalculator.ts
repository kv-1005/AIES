import type { AiUsageMetrics } from '@aies/shared-types';
import {
  DEFAULT_GEMINI_PRICING,
  estimateGeminiCostUsd,
  type ModelPricingRate,
} from '@aies/shared-utils';
import { modelPricingOverrideSchema } from './schemas.js';
import type { GeminiRawUsage } from './types.js';

/**
 * Calculates token usage and estimated USD cost.
 * Prefers actual usageMetadata returned by Gemini; falls back to a clearly
 * flagged character heuristic only when metadata is unavailable.
 */
export class CostCalculator {
  private readonly pricingTable: Record<string, ModelPricingRate>;

  constructor(customPricingJson?: string) {
    let overrides: Record<string, ModelPricingRate> = {};
    if (customPricingJson && customPricingJson.trim().length > 0) {
      const parsed = JSON.parse(customPricingJson) as unknown;
      overrides = modelPricingOverrideSchema.parse(parsed);
    }
    this.pricingTable = {
      ...DEFAULT_GEMINI_PRICING,
      ...overrides,
    };
  }

  public getPricingTable(): Record<string, ModelPricingRate> {
    return { ...this.pricingTable };
  }

  public compute(params: {
    modelId: string;
    usageMetadata?: GeminiRawUsage;
    promptText?: string;
    outputText?: string;
    billable?: boolean;
  }): AiUsageMetrics {
    if (params.billable === false) {
      return {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        usageEstimated: false,
      };
    }

    const hasActual =
      params.usageMetadata !== undefined &&
      (params.usageMetadata.promptTokenCount !== undefined ||
        params.usageMetadata.candidatesTokenCount !== undefined ||
        params.usageMetadata.totalTokenCount !== undefined);

    if (hasActual && params.usageMetadata) {
      const inputTokens = Math.max(0, params.usageMetadata.promptTokenCount ?? 0);
      const outputTokens = Math.max(0, params.usageMetadata.candidatesTokenCount ?? 0);
      const totalTokens = Math.max(
        inputTokens + outputTokens,
        params.usageMetadata.totalTokenCount ?? 0,
      );

      return {
        inputTokens,
        outputTokens,
        totalTokens,
        estimatedCostUsd: estimateGeminiCostUsd(
          params.modelId,
          inputTokens,
          outputTokens,
          this.pricingTable,
        ),
        usageEstimated: false,
      };
    }

    // Conservative fallback estimation (~4 chars/token) explicitly marked usageEstimated: true
    const inputTokens = params.promptText ? Math.ceil(params.promptText.length / 4) : 0;
    const outputTokens = params.outputText ? Math.ceil(params.outputText.length / 4) : 0;
    const totalTokens = inputTokens + outputTokens;

    return {
      inputTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd: estimateGeminiCostUsd(
        params.modelId,
        inputTokens,
        outputTokens,
        this.pricingTable,
      ),
      usageEstimated: true,
    };
  }
}
