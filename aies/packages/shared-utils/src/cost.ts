export interface ModelPricingRate {
  /** USD per 1 million input tokens */
  inputPerMillionUsd: number;
  /** USD per 1 million output tokens */
  outputPerMillionUsd: number;
}

/**
 * Default approximate reference pricing table (USD per 1M tokens) based on
 * official Google AI Studio Gemini Developer API rates (Dec 2026).
 * Override via GEMINI_MODEL_PRICING_JSON or customPricing parameter anytime.
 */
export const DEFAULT_GEMINI_PRICING: Record<string, ModelPricingRate> = {
  'gemini-3.8-flash': { inputPerMillionUsd: 0.75, outputPerMillionUsd: 3.75 },
  'gemini-3.6-flash': { inputPerMillionUsd: 0.75, outputPerMillionUsd: 3.75 },
  'gemini-3.5-flash-lite': { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
  'gemini-3.1-flash-lite': { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.4 },
  'gemini-4-hydrogen': { inputPerMillionUsd: 0.5, outputPerMillionUsd: 3.0 },
  'gemini-4-neon': { inputPerMillionUsd: 1.5, outputPerMillionUsd: 10.0 },
  'gemini-4-carbon': { inputPerMillionUsd: 2.5, outputPerMillionUsd: 15.0 },
  'gemini-embedding-001': { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.0 },
};

const FALLBACK_RATE: ModelPricingRate = {
  inputPerMillionUsd: 0.75,
  outputPerMillionUsd: 3.75,
};

export function estimateGeminiCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
  customPricing?: Record<string, ModelPricingRate>,
): number {
  const rate =
    customPricing?.[model] ??
    DEFAULT_GEMINI_PRICING[model] ??
    FALLBACK_RATE;

  const safePrompt = Math.max(0, promptTokens);
  const safeCompletion = Math.max(0, completionTokens);

  const cost =
    (safePrompt / 1_000_000) * rate.inputPerMillionUsd +
    (safeCompletion / 1_000_000) * rate.outputPerMillionUsd;

  return Number(cost.toFixed(6));
}
