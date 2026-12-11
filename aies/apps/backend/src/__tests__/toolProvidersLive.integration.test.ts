import { describe, expect, it } from 'vitest';
import {
  createCoinGeckoCryptoTool,
  createFrankfurterCurrencyTool,
  createOpenMeteoWeatherTool,
} from '../integrations/index.js';

const runLive = process.env.RUN_LIVE_PROVIDER_TESTS === 'true';

describe('Live External Provider Integration Tests (opt-in)', () => {
  const ctx = {
    executionId: '00000000-0000-4000-8000-000000000001',
    userId: '00000000-0000-4000-8000-000000000002',
    userRole: 'user' as const,
    channel: 'api' as const,
    timeoutMs: 8000,
    signal: AbortSignal.timeout(8000),
  };

  it.runIf(runLive)(
    'fetches live weather from Open-Meteo for Chennai',
    async () => {
      const tool = createOpenMeteoWeatherTool({
        baseUrl: 'https://api.open-meteo.com/v1',
        geocodingUrl: 'https://geocoding-api.open-meteo.com/v1',
        currentCacheTtlSeconds: 300,
        forecastCacheTtlSeconds: 1800,
        timeoutMs: 8000,
      });
      const res = await tool.execute({ location: 'Chennai', forecastDays: 2, includeHourly: false }, ctx);
      expect(res.data.location.name.toLowerCase()).toContain('chennai');
      expect(typeof res.data.current.temperatureC).toBe('number');
    },
    12_000,
  );

  it.runIf(runLive)(
    'fetches live ECB reference exchange rate from Frankfurter (500 USD -> INR)',
    async () => {
      const tool = createFrankfurterCurrencyTool({
        baseUrl: 'https://api.frankfurter.app',
        cacheTtlSeconds: 1800,
        timeoutMs: 8000,
      });
      const res = await tool.execute({ amount: 500, from: 'USD', to: 'INR' }, ctx);
      expect(res.data.exchangeRate).toBeGreaterThan(0);
      expect(res.data.convertedAmount).toBeGreaterThan(0);
    },
    12_000,
  );

  it.runIf(runLive)(
    'fetches live Bitcoin price from CoinGecko',
    async () => {
      const tool = createCoinGeckoCryptoTool({
        baseUrl: 'https://api.coingecko.com/api/v3',
        cacheTtlSeconds: 45,
        timeoutMs: 8000,
      });
      const res = await tool.execute({ coin: 'bitcoin', vsCurrency: 'usd' }, ctx);
      expect(res.data.price).toBeGreaterThan(0);
    },
    12_000,
  );
});
