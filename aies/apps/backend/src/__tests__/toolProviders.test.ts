import { describe, expect, it, vi } from 'vitest';
import type { GeminiGenerationParams, GeminiRawResult, IGeminiClient } from '../ai/index.js';
import { buildToolEngineFromEnv } from '../app.js';
import { parseEnv } from '../config/env.js';
import { createLogger } from '../config/logger.js';
import type {
  NormalizedCryptoData,
  NormalizedCurrencyData,
  NormalizedSearchData,
  NormalizedWeatherData,
} from '../integrations/index.js';

const silentLogger = createLogger('silent', 'test');
const USER_A = '11111111-1111-4111-8111-111111111111';

function buildEnv() {
  return parseEnv({
    NODE_ENV: 'test',
    PORT: '3001',
    JWT_ACCESS_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    APP_ENCRYPTION_KEY: '0123456789abcdef'.repeat(4),
    DATABASE_URL: 'postgresql://aies:password@localhost:5432/aies',
    REDIS_URL: 'redis://localhost:6379',
    OAUTH_ALEXA_CLIENT_SECRET: 'c'.repeat(24),
    GEMINI_API_KEY: 'test-key',
  });
}

describe('Phase 6 – External Provider Adapters & Result Normalization', () => {
  it('14 & 18 & 25. Open-Meteo Weather provider returns normalized weather, hourly/daily forecasts, and handles missing locations/errors', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = String(input);
      if (url.includes('name=AtlantisNowhere')) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      if (url.includes('name=OutageCity')) {
        return new Response('Internal error', { status: 503 });
      }
      if (url.includes('geocoding')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                name: 'Bengaluru',
                admin1: 'Karnataka',
                country: 'India',
                latitude: 12.9716,
                longitude: 77.5946,
                timezone: 'Asia/Kolkata',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          timezone: 'Asia/Kolkata',
          current: {
            time: '2026-12-11T15:00',
            temperature_2m: 26.4,
            apparent_temperature: 27.1,
            relative_humidity_2m: 58,
            wind_speed_10m: 11.5,
            weather_code: 2,
          },
          hourly: {
            time: ['2026-12-11T15:00', '2026-12-11T16:00'],
            temperature_2m: [26.4, 25.8],
            precipitation_probability: [20, 35],
            weather_code: [2, 61],
          },
          daily: {
            time: ['2026-12-11', '2026-12-12'],
            weather_code: [2, 61],
            temperature_2m_max: [28.0, 26.5],
            temperature_2m_min: [18.2, 17.9],
            precipitation_probability_max: [35, 70],
          },
        }),
        { status: 200 },
      );
    });

    const geminiStub: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(),
    };
    const { executor } = buildToolEngineFromEnv(buildEnv(), silentLogger, geminiStub, {
      fetchFn: fetchMock as typeof globalThis.fetch,
    });

    const ok = await executor.execute({
      toolIdOrName: 'weather.open_meteo',
      rawArguments: { location: 'Bengaluru', forecastDays: 2, includeHourly: true },
      userId: USER_A,
      userRole: 'user',
      channel: 'alexa',
    });

    expect(ok.success).toBe(true);
    expect(ok.toolId).toBe('weather.open_meteo');
    expect(ok.provider).toBe('open-meteo');
    expect(ok.sources[0]?.provider).toBe('Open-Meteo');
    const data = ok.data as NormalizedWeatherData;
    expect(data.location.name).toBe('Bengaluru');
    expect(data.units.temperature).toBe('°C');
    expect(data.current.condition).toBe('Partly cloudy');
    expect(data.current.rainProbabilityPercent).toBe(20);
    expect(data.dailyForecast).toHaveLength(2);
    expect(data.hourlyForecast).toHaveLength(2);

    const missing = await executor.execute({
      toolIdOrName: 'weather.open_meteo',
      rawArguments: { location: 'AtlantisNowhere' },
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(missing.success).toBe(false);
    expect(missing.error?.category).toBe('not_found');

    const outage = await executor.execute({
      toolIdOrName: 'weather.open_meteo',
      rawArguments: { location: 'OutageCity' },
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(outage.success).toBe(false);
    expect(outage.error?.category).toBe('provider_unavailable');
  });

  it('15 & 18. Frankfurter Currency provider converts 500 USD to INR, supports historical dates, and notes ECB reference rate', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = String(input);
      if (url.includes('/2025-01-15')) {
        return new Response(
          JSON.stringify({ amount: 1, base: 'USD', date: '2025-01-15', rates: { INR: 86.25 } }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ amount: 1, base: 'USD', date: '2026-12-11', rates: { INR: 84.5 } }),
        { status: 200 },
      );
    });

    const { executor } = buildToolEngineFromEnv(
      buildEnv(),
      silentLogger,
      { isConfigured: () => true, generateContent: vi.fn() },
      { fetchFn: fetchMock as typeof globalThis.fetch },
    );

    const res = await executor.execute({
      toolIdOrName: 'currency.frankfurter',
      rawArguments: { amount: 500, from: 'usd', to: 'inr' },
      userId: USER_A,
      userRole: 'user',
      channel: 'alexa',
    });

    expect(res.success).toBe(true);
    const data = res.data as NormalizedCurrencyData;
    expect(data.originalAmount).toBe(500);
    expect(data.sourceCurrency).toBe('USD');
    expect(data.targetCurrency).toBe('INR');
    expect(data.exchangeRate).toBe(84.5);
    expect(data.convertedAmount).toBe(42250);
    expect(data.rateDate).toBe('2026-12-11');
    expect(data.disclaimer).toMatch(/not a live real-time trading/i);

    const hist = await executor.execute({
      toolIdOrName: 'currency.frankfurter',
      rawArguments: { amount: 100, from: 'USD', to: 'INR', date: '2025-01-15' },
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(hist.success).toBe(true);
    expect((hist.data as NormalizedCurrencyData).rateDate).toBe('2025-01-15');
  });

  it('16 & 18 & 25. CoinGecko Crypto provider returns price, market cap, 24h change, non-advice disclaimer, and handles 429 rate limits', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = String(input);
      if (url.includes('query=unknowncoin999')) {
        return new Response(JSON.stringify({ coins: [] }), { status: 200 });
      }
      if (url.includes('ids=ethereum')) {
        return new Response('Rate limit exceeded', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          bitcoin: {
            usd: 94500,
            usd_market_cap: 1860000000000,
            usd_24h_change: 2.345,
            last_updated_at: 1765465200,
          },
        }),
        { status: 200 },
      );
    });

    const { executor } = buildToolEngineFromEnv(
      buildEnv(),
      silentLogger,
      { isConfigured: () => true, generateContent: vi.fn() },
      { fetchFn: fetchMock as typeof globalThis.fetch },
    );

    const btc = await executor.execute({
      toolIdOrName: 'crypto.coingecko',
      rawArguments: { coin: 'BTC', vsCurrency: 'usd' },
      userId: USER_A,
      userRole: 'user',
      channel: 'alexa',
    });
    expect(btc.success).toBe(true);
    const data = btc.data as NormalizedCryptoData;
    expect(data.coinId).toBe('bitcoin');
    expect(data.price).toBe(94500);
    expect(data.change24hPercent).toBe(2.35);
    expect(data.marketCap).toBe(1860000000000);
    expect(data.disclaimer).toMatch(/not financial or investment advice/i);

    const rateLimited = await executor.execute({
      toolIdOrName: 'crypto.coingecko',
      rawArguments: { coin: 'ETH', vsCurrency: 'usd' },
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(rateLimited.success).toBe(false);
    expect(rateLimited.error?.category).toBe('rate_limited');

    const unknownCoin = await executor.execute({
      toolIdOrName: 'crypto.coingecko',
      rawArguments: { coin: 'unknowncoin999' },
      userId: USER_A,
      userRole: 'user',
      channel: 'api',
    });
    expect(unknownCoin.success).toBe(false);
    expect(unknownCoin.error?.category).toBe('not_found');
  });

  it('17 & 18. Gemini Search Grounding preserves real source URLs and never fabricates citations', async () => {
    const groundingClient: IGeminiClient = {
      isConfigured: () => true,
      generateContent: vi.fn(async (params: GeminiGenerationParams): Promise<GeminiRawResult> => {
        expect(params.enableSearchGrounding).toBe(true);
        return {
          text: 'The James Webb Space Telescope observed new exoplanet atmospheric spectra.',
          model: params.model,
          durationMs: 120,
          sources: [
            { title: 'NASA JWST News', uri: 'https://science.nasa.gov/mission/webb/' },
            { title: 'NASA JWST News Duplicate', uri: 'https://science.nasa.gov/mission/webb/' },
            { title: 'ESA Webb Updates', uri: 'https://esawebb.org/news/' },
          ],
        };
      }),
    };

    const { executor } = buildToolEngineFromEnv(buildEnv(), silentLogger, groundingClient);
    const res = await executor.execute({
      toolIdOrName: 'search.gemini_grounding',
      rawArguments: { query: 'Latest JWST exoplanet findings', focus: 'news' },
      userId: USER_A,
      userRole: 'user',
      channel: 'web',
    });

    expect(res.success).toBe(true);
    const data = res.data as NormalizedSearchData;
    expect(data.grounded).toBe(true);
    expect(data.citations).toHaveLength(2); // Deduplicated real URLs preserved
    expect(res.sources.map((s) => s.url)).toEqual([
      'https://science.nasa.gov/mission/webb/',
      'https://esawebb.org/news/',
    ]);
  });
});
