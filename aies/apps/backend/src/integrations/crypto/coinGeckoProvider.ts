import { z } from 'zod';
import {
  ToolProviderError,
  type RegisteredTool,
  type ToolExecutionContext,
  type ToolProviderOutput,
} from '../../tools/types.js';
import { fetchProviderJson, type HttpFetchFn } from '../httpClient.js';

export const cryptoToolInputSchema = z.object({
  coin: z.string().trim().min(1, 'Coin name or ticker symbol is required').max(64),
  vsCurrency: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z]{3,5}$/, 'vsCurrency must be a valid currency code (e.g. usd, inr, eur)')
    .default('usd'),
});

export type CryptoToolInput = z.infer<typeof cryptoToolInputSchema>;

export interface NormalizedCryptoData {
  coinId: string;
  symbol: string;
  name: string;
  vsCurrency: string;
  price: number;
  marketCap: number | null;
  change24hPercent: number | null;
  lastUpdatedAt: string | null;
  provider: 'coingecko';
  disclaimer: string;
}

const COMMON_COIN_MAP: Record<string, { id: string; symbol: string; name: string }> = {
  btc: { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  bitcoin: { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin' },
  eth: { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  ethereum: { id: 'ethereum', symbol: 'ETH', name: 'Ethereum' },
  sol: { id: 'solana', symbol: 'SOL', name: 'Solana' },
  solana: { id: 'solana', symbol: 'SOL', name: 'Solana' },
  ada: { id: 'cardano', symbol: 'ADA', name: 'Cardano' },
  cardano: { id: 'cardano', symbol: 'ADA', name: 'Cardano' },
  xrp: { id: 'ripple', symbol: 'XRP', name: 'XRP' },
  ripple: { id: 'ripple', symbol: 'XRP', name: 'XRP' },
  doge: { id: 'dogecoin', symbol: 'DOGE', name: 'Dogecoin' },
  dogecoin: { id: 'dogecoin', symbol: 'DOGE', name: 'Dogecoin' },
  bnb: { id: 'binancecoin', symbol: 'BNB', name: 'BNB' },
  matic: { id: 'matic-network', symbol: 'MATIC', name: 'Polygon' },
  usdt: { id: 'tether', symbol: 'USDT', name: 'Tether' },
  usdc: { id: 'usd-coin', symbol: 'USDC', name: 'USD Coin' },
};

interface CoinGeckoSearchResponse {
  coins?: Array<{ id: string; name: string; symbol: string }>;
}

type CoinGeckoSimplePriceResponse = Record<string, Record<string, number | undefined>>;

export interface CoinGeckoConfig {
  baseUrl: string;
  apiKey?: string;
  cacheTtlSeconds: number;
  timeoutMs: number;
  fetchFn?: HttpFetchFn;
}

export function createCoinGeckoCryptoTool(
  config: CoinGeckoConfig,
): RegisteredTool<CryptoToolInput, NormalizedCryptoData> {
  const fetchFn = config.fetchFn ?? globalThis.fetch;

  return {
    toolId: 'crypto.coingecko',
    name: 'get_crypto_price',
    description:
      'Retrieve current cryptocurrency price, market capitalization, and 24-hour percentage change via CoinGecko. Informational market data only, not financial advice.',
    provider: 'coingecko',
    inputSchema: cryptoToolInputSchema,
    parametersJsonSchema: {
      type: 'object',
      properties: {
        coin: {
          type: 'string',
          description: 'Cryptocurrency name or ticker symbol, e.g. "bitcoin", "BTC", "ETH", "solana".',
        },
        vsCurrency: {
          type: 'string',
          description: 'Target fiat currency code, e.g. "usd", "inr", "eur". Defaults to "usd".',
        },
      },
      required: ['coin'],
    },
    permissionLevel: 'PUBLIC_READ',
    riskLevel: 'LOW',
    idempotent: true,
    timeoutMs: config.timeoutMs,
    maxRetries: 1,
    cachePolicy: {
      enabled: true,
      ttlSeconds: config.cacheTtlSeconds,
      scope: 'GLOBAL',
    },
    rateLimit: { maxRequests: 20, windowSeconds: 60 },
    execute: async (
      args: CryptoToolInput,
      ctx: ToolExecutionContext,
    ): Promise<ToolProviderOutput<NormalizedCryptoData>> => {
      const headers: Record<string, string> = {};
      if (config.apiKey && config.apiKey.trim().length > 0) {
        headers['x-cg-demo-api-key'] = config.apiKey.trim();
      }

      const normalizedInput = args.coin.toLowerCase();
      let resolved = COMMON_COIN_MAP[normalizedInput];

      if (!resolved) {
        const searchUrl = `${config.baseUrl.replace(/\/$/, '')}/search?query=${encodeURIComponent(args.coin)}`;
        const searchRes = await fetchProviderJson<CoinGeckoSearchResponse>(fetchFn, searchUrl, {
          signal: ctx.signal,
          headers,
          providerName: 'CoinGecko',
        });
        const first = searchRes.coins?.[0];
        if (!first) {
          throw new ToolProviderError(
            'not_found',
            `Cryptocurrency "${args.coin}" was not found on CoinGecko.`,
            { retryable: false, statusCode: 404 },
          );
        }
        resolved = { id: first.id, symbol: first.symbol.toUpperCase(), name: first.name };
      }

      const vs = args.vsCurrency.toLowerCase();
      const priceUrl =
        `${config.baseUrl.replace(/\/$/, '')}/simple/price` +
        `?ids=${encodeURIComponent(resolved.id)}` +
        `&vs_currencies=${encodeURIComponent(vs)}` +
        `&include_market_cap=true&include_24hr_change=true&include_last_updated_at=true`;

      const raw = await fetchProviderJson<CoinGeckoSimplePriceResponse>(fetchFn, priceUrl, {
        signal: ctx.signal,
        headers,
        providerName: 'CoinGecko',
      });

      const entry = raw[resolved.id];
      const price = entry?.[vs];
      if (typeof price !== 'number' || !Number.isFinite(price)) {
        throw new ToolProviderError(
          'not_found',
          `Price data for ${resolved.name} in ${vs.toUpperCase()} is currently unavailable.`,
          { retryable: false, statusCode: 404 },
        );
      }

      const marketCapRaw = entry?.[`${vs}_market_cap`];
      const change24hRaw = entry?.[`${vs}_24h_change`];
      const lastUpdatedEpoch = entry?.last_updated_at;

      const disclaimer =
        'Informational market data provided by CoinGecko only; this is not financial or investment advice.';
      const retrievedAt = new Date().toISOString();

      const data: NormalizedCryptoData = {
        coinId: resolved.id,
        symbol: resolved.symbol,
        name: resolved.name,
        vsCurrency: vs.toUpperCase(),
        price,
        marketCap: typeof marketCapRaw === 'number' ? Math.round(marketCapRaw) : null,
        change24hPercent:
          typeof change24hRaw === 'number' ? Number(change24hRaw.toFixed(2)) : null,
        lastUpdatedAt:
          typeof lastUpdatedEpoch === 'number'
            ? new Date(lastUpdatedEpoch * 1000).toISOString()
            : null,
        provider: 'coingecko',
        disclaimer,
      };

      const changeClause =
        data.change24hPercent !== null
          ? `, ${data.change24hPercent >= 0 ? 'up' : 'down'} ${Math.abs(data.change24hPercent)} percent over the last 24 hours`
          : '';
      const voiceSummary = `${data.name} is currently trading around ${data.price} ${data.vsCurrency}${changeClause}, according to CoinGecko. This is market information only, not investment advice.`;

      return {
        data,
        voiceSummary,
        retrievedAt,
        sources: [
          {
            provider: 'CoinGecko',
            url: `https://www.coingecko.com/en/coins/${resolved.id}`,
            title: `CoinGecko ${resolved.name} (${resolved.symbol})`,
            retrievedAt,
            note: disclaimer,
          },
        ],
        auditSummary: {
          coinId: resolved.id,
          vsCurrency: data.vsCurrency,
          price: data.price,
        },
      };
    },
  };
}
