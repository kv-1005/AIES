import { z } from 'zod';
import {
  ToolProviderError,
  type RegisteredTool,
  type ToolExecutionContext,
  type ToolProviderOutput,
} from '../../tools/types.js';
import { fetchProviderJson, type HttpFetchFn } from '../httpClient.js';

const isoCurrencySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter ISO-4217 code (e.g. USD, INR, EUR)');

export const currencyToolInputSchema = z.object({
  amount: z.number().positive('Amount must be greater than zero').default(1),
  from: isoCurrencySchema,
  to: isoCurrencySchema,
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Historical date must be in YYYY-MM-DD format')
    .optional(),
});

export type CurrencyToolInput = z.infer<typeof currencyToolInputSchema>;

export interface NormalizedCurrencyData {
  originalAmount: number;
  sourceCurrency: string;
  targetCurrency: string;
  exchangeRate: number;
  convertedAmount: number;
  rateDate: string;
  rateType: 'ecb_reference_rate';
  disclaimer: string;
}

interface FrankfurterApiResponse {
  amount: number;
  base: string;
  date: string;
  rates: Record<string, number>;
}

export interface FrankfurterConfig {
  baseUrl: string;
  cacheTtlSeconds: number;
  timeoutMs: number;
  fetchFn?: HttpFetchFn;
}

export function createFrankfurterCurrencyTool(
  config: FrankfurterConfig,
): RegisteredTool<CurrencyToolInput, NormalizedCurrencyData> {
  const fetchFn = config.fetchFn ?? globalThis.fetch;

  return {
    toolId: 'currency.frankfurter',
    name: 'get_exchange_rate',
    description:
      'Convert currencies and retrieve latest available or historical European Central Bank reference exchange rates via Frankfurter (e.g. 500 USD to INR).',
    provider: 'frankfurter',
    inputSchema: currencyToolInputSchema,
    parametersJsonSchema: {
      type: 'object',
      properties: {
        amount: {
          type: 'number',
          description: 'Positive amount to convert. Defaults to 1.',
        },
        from: {
          type: 'string',
          description: '3-letter ISO source currency code, e.g. USD, EUR, GBP.',
        },
        to: {
          type: 'string',
          description: '3-letter ISO target currency code, e.g. INR, EUR, JPY.',
        },
        date: {
          type: 'string',
          description: 'Optional historical date in YYYY-MM-DD format.',
        },
      },
      required: ['from', 'to'],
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
    rateLimit: { maxRequests: 30, windowSeconds: 60 },
    execute: async (
      args: CurrencyToolInput,
      ctx: ToolExecutionContext,
    ): Promise<ToolProviderOutput<NormalizedCurrencyData>> => {
      const retrievedAt = new Date().toISOString();
      const disclaimer =
        'Based on the latest available European Central Bank reference rate (not a live real-time trading or brokerage rate).';

      if (args.from === args.to) {
        const data: NormalizedCurrencyData = {
          originalAmount: args.amount,
          sourceCurrency: args.from,
          targetCurrency: args.to,
          exchangeRate: 1,
          convertedAmount: Number(args.amount.toFixed(4)),
          rateDate: args.date ?? retrievedAt.slice(0, 10),
          rateType: 'ecb_reference_rate',
          disclaimer,
        };
        return {
          data,
          voiceSummary: `${args.amount} ${args.from} equals ${args.amount} ${args.to}.`,
          retrievedAt,
          sources: [{ provider: 'Frankfurter (ECB)', url: 'https://www.frankfurter.app/', retrievedAt }],
          auditSummary: { from: args.from, to: args.to, rate: 1 },
        };
      }

      const pathSegment = args.date ?? 'latest';
      const url = `${config.baseUrl.replace(/\/$/, '')}/${pathSegment}?amount=1&from=${encodeURIComponent(args.from)}&to=${encodeURIComponent(args.to)}`;

      const raw = await fetchProviderJson<FrankfurterApiResponse>(fetchFn, url, {
        signal: ctx.signal,
        providerName: 'Frankfurter',
      });

      const rate = raw.rates?.[args.to];
      if (typeof rate !== 'number' || !Number.isFinite(rate)) {
        throw new ToolProviderError(
          'not_found',
          `Exchange rate from ${args.from} to ${args.to} is unavailable.`,
          { retryable: false, statusCode: 404 },
        );
      }

      const convertedAmount = Number((args.amount * rate).toFixed(4));
      const data: NormalizedCurrencyData = {
        originalAmount: args.amount,
        sourceCurrency: args.from,
        targetCurrency: args.to,
        exchangeRate: rate,
        convertedAmount,
        rateDate: raw.date,
        rateType: 'ecb_reference_rate',
        disclaimer,
      };

      const voiceSummary = `Using the latest available reference rate from ${raw.date}, ${args.amount} ${args.from} is approximately ${convertedAmount.toFixed(2)} ${args.to} at a rate of ${rate}.`;

      return {
        data,
        voiceSummary,
        retrievedAt,
        sources: [
          {
            provider: 'Frankfurter (ECB)',
            url: 'https://www.frankfurter.app/',
            title: `ECB Reference Rate (${raw.date})`,
            retrievedAt,
            note: disclaimer,
          },
        ],
        auditSummary: {
          from: args.from,
          to: args.to,
          rateDate: raw.date,
          exchangeRate: rate,
        },
      };
    },
  };
}
