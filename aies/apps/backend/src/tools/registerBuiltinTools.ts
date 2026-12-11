import type { IGeminiClient } from '../ai/types.js';
import type { AppEnv } from '../config/env.js';
import {
  createCoinGeckoCryptoTool,
  createFrankfurterCurrencyTool,
  createGeminiSearchGroundingTool,
  createOpenMeteoWeatherTool,
  type HttpFetchFn,
} from '../integrations/index.js';
import type { ToolRegistry } from './toolRegistry.js';

export interface RegisterBuiltinToolsDeps {
  env: AppEnv;
  geminiClient: IGeminiClient;
  fetchFn?: HttpFetchFn;
}

/**
 * Registers the Phase 6 built-in real-time intelligence tools via Dependency Injection.
 * Future Phase 10/11 tools (reminders, calendar, smart home) register through the same ToolRegistry seam.
 */
export function registerBuiltinTools(
  registry: ToolRegistry,
  deps: RegisterBuiltinToolsDeps,
): void {
  const { env, geminiClient, fetchFn } = deps;

  registry.register(
    createOpenMeteoWeatherTool({
      baseUrl: env.OPEN_METEO_BASE_URL,
      geocodingUrl: env.OPEN_METEO_GEOCODING_URL,
      currentCacheTtlSeconds: env.TOOL_WEATHER_CURRENT_CACHE_TTL_SECONDS,
      forecastCacheTtlSeconds: env.TOOL_WEATHER_FORECAST_CACHE_TTL_SECONDS,
      timeoutMs: env.TOOL_DEFAULT_TIMEOUT_MS,
      fetchFn,
    }),
  );

  registry.register(
    createFrankfurterCurrencyTool({
      baseUrl: env.FRANKFURTER_BASE_URL,
      cacheTtlSeconds: env.TOOL_CURRENCY_CACHE_TTL_SECONDS,
      timeoutMs: env.TOOL_DEFAULT_TIMEOUT_MS,
      fetchFn,
    }),
  );

  registry.register(
    createCoinGeckoCryptoTool({
      baseUrl: env.COINGECKO_BASE_URL,
      apiKey: env.COINGECKO_API_KEY,
      cacheTtlSeconds: env.TOOL_CRYPTO_CACHE_TTL_SECONDS,
      timeoutMs: env.TOOL_DEFAULT_TIMEOUT_MS,
      fetchFn,
    }),
  );

  registry.register(
    createGeminiSearchGroundingTool({
      model: env.GEMINI_DEFAULT_MODEL,
      enabled: env.GEMINI_SEARCH_GROUNDING_ENABLED,
      cacheTtlSeconds: env.TOOL_SEARCH_CACHE_TTL_SECONDS,
      timeoutMs: Math.min(env.TOOL_DEFAULT_TIMEOUT_MS + 500, env.GEMINI_TIMEOUT_MS),
      geminiClient,
    }),
  );
}
