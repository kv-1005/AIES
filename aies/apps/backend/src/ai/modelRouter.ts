import type { AiChannel, ResponseMode } from '@aies/shared-types';
import { AppError } from '../middleware/errorHandler.js';
import type { ModelRoutingDecision } from './types.js';

export interface ModelRouterConfig {
  defaultModel: string;
  reasoningModel: string;
  fastModel: string;
  fallbackModel: string;
  allowedModels: string[];
}

export interface RouteRequestInput {
  channel: AiChannel;
  mode: ResponseMode;
  modelOverride?: string;
  downgradeForUsageLimit?: boolean;
}

/**
 * Selects primary and fallback Gemini models cleanly from environment-driven config.
 * Voice channels favor low-latency models to stay conservatively within Alexa's 8s deadline.
 */
export class ModelRouter {
  private readonly allowedSet: Set<string>;

  constructor(private readonly config: ModelRouterConfig) {
    this.allowedSet = new Set([
      ...config.allowedModels,
      config.defaultModel,
      config.reasoningModel,
      config.fastModel,
      config.fallbackModel,
    ]);
  }

  public getConfig(): ModelRouterConfig {
    return {
      ...this.config,
      allowedModels: Array.from(this.allowedSet),
    };
  }

  public route(input: RouteRequestInput): ModelRoutingDecision {
    if (input.downgradeForUsageLimit) {
      return {
        primaryModel: this.config.fastModel,
        fallbackModel:
          this.config.fallbackModel !== this.config.fastModel ? this.config.fallbackModel : null,
        downgradedByUsageLimit: true,
        reason: 'downgraded_to_fast_model_by_usage_limit',
      };
    }

    if (input.modelOverride) {
      if (!this.allowedSet.has(input.modelOverride)) {
        throw new AppError(
          400,
          'INVALID_MODEL_SELECTION',
          `Model "${input.modelOverride}" is not in the configured allowed model list`,
        );
      }

      const fallback =
        input.modelOverride === this.config.fallbackModel
          ? this.config.defaultModel !== input.modelOverride
            ? this.config.defaultModel
            : null
          : this.config.fallbackModel;

      return {
        primaryModel: input.modelOverride,
        fallbackModel: fallback,
        downgradedByUsageLimit: false,
        reason: 'explicit_model_override',
      };
    }

    // Voice requests prioritize fast turnaround to respect Alexa's 8-second deadline
    if (input.channel === 'alexa' || input.channel === 'voice_lab') {
      const primary =
        input.mode === 'quick' ? this.config.fastModel : this.config.defaultModel;
      const fallback =
        primary === this.config.fallbackModel ? null : this.config.fallbackModel;

      return {
        primaryModel: primary,
        fallbackModel: fallback,
        downgradedByUsageLimit: false,
        reason: input.mode === 'quick' ? 'voice_quick_fast_model' : 'voice_default_low_latency_model',
      };
    }

    // Non-voice channels (web dashboard / API) can leverage reasoning model for deep modes
    if (input.mode === 'detailed' || input.mode === 'professional') {
      return {
        primaryModel: this.config.reasoningModel,
        fallbackModel:
          this.config.defaultModel !== this.config.reasoningModel
            ? this.config.defaultModel
            : this.config.fallbackModel,
        downgradedByUsageLimit: false,
        reason: 'non_voice_reasoning_model',
      };
    }

    if (input.mode === 'quick') {
      return {
        primaryModel: this.config.fastModel,
        fallbackModel:
          this.config.fallbackModel !== this.config.fastModel ? this.config.fallbackModel : null,
        downgradedByUsageLimit: false,
        reason: 'quick_mode_fast_model',
      };
    }

    return {
      primaryModel: this.config.defaultModel,
      fallbackModel:
        this.config.fallbackModel !== this.config.defaultModel ? this.config.fallbackModel : null,
      downgradedByUsageLimit: false,
      reason: 'default_model',
    };
  }
}
