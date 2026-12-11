import { z } from 'zod';
import {
  ToolProviderError,
  type RegisteredTool,
  type ToolExecutionContext,
  type ToolProviderOutput,
} from '../../tools/types.js';
import { fetchProviderJson, type HttpFetchFn } from '../httpClient.js';

export const weatherToolInputSchema = z.object({
  location: z.string().trim().min(2, 'Location must be at least 2 characters').max(120),
  forecastDays: z.number().int().min(1).max(7).default(3),
  includeHourly: z.boolean().default(false),
});

export type WeatherToolInput = z.infer<typeof weatherToolInputSchema>;

export interface NormalizedWeatherData {
  location: {
    name: string;
    region?: string;
    country: string;
    latitude: number;
    longitude: number;
    timezone: string;
  };
  units: {
    temperature: '°C';
    windSpeed: 'km/h';
    humidity: '%';
    precipitationProbability: '%';
  };
  current: {
    observedAt: string;
    temperatureC: number;
    feelsLikeC: number;
    humidityPercent: number;
    windSpeedKmh: number;
    condition: string;
    weatherCode: number;
    rainProbabilityPercent: number | null;
  };
  dailyForecast: Array<{
    date: string;
    condition: string;
    tempMinC: number;
    tempMaxC: number;
    rainProbabilityMaxPercent: number | null;
  }>;
  hourlyForecast?: Array<{
    time: string;
    temperatureC: number;
    rainProbabilityPercent: number | null;
    condition: string;
  }>;
}

interface GeocodingApiResponse {
  results?: Array<{
    name: string;
    admin1?: string;
    country: string;
    latitude: number;
    longitude: number;
    timezone?: string;
  }>;
}

interface OpenMeteoForecastResponse {
  timezone?: string;
  current?: {
    time: string;
    temperature_2m: number;
    apparent_temperature: number;
    relative_humidity_2m: number;
    wind_speed_10m: number;
    weather_code: number;
  };
  hourly?: {
    time: string[];
    temperature_2m: number[];
    precipitation_probability?: Array<number | null>;
    weather_code?: number[];
  };
  daily?: {
    time: string[];
    weather_code: number[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_probability_max?: Array<number | null>;
  };
}

const WMO_WEATHER_DESCRIPTIONS: Record<number, string> = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  71: 'Slight snowfall',
  73: 'Moderate snowfall',
  75: 'Heavy snowfall',
  80: 'Slight rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with slight hail',
  99: 'Thunderstorm with heavy hail',
};

function describeWmoCode(code: number): string {
  return WMO_WEATHER_DESCRIPTIONS[code] ?? 'Variable weather';
}

export interface OpenMeteoConfig {
  baseUrl: string;
  geocodingUrl: string;
  currentCacheTtlSeconds: number;
  forecastCacheTtlSeconds: number;
  timeoutMs: number;
  fetchFn?: HttpFetchFn;
}

export function createOpenMeteoWeatherTool(
  config: OpenMeteoConfig,
): RegisteredTool<WeatherToolInput, NormalizedWeatherData> {
  const fetchFn = config.fetchFn ?? globalThis.fetch;

  return {
    toolId: 'weather.open_meteo',
    name: 'get_weather',
    description:
      'Retrieve current weather conditions, feels-like temperature, humidity, wind speed, rain probability, and daily/hourly forecasts for any city or location using Open-Meteo.',
    provider: 'open-meteo',
    inputSchema: weatherToolInputSchema,
    parametersJsonSchema: {
      type: 'object',
      properties: {
        location: {
          type: 'string',
          description: 'City or place name, e.g. "Chennai", "London", or "San Francisco".',
        },
        forecastDays: {
          type: 'integer',
          description: 'Number of forecast days (1 to 7). Defaults to 3.',
        },
        includeHourly: {
          type: 'boolean',
          description: 'Whether to include next 12 hours of hourly forecast data.',
        },
      },
      required: ['location'],
    },
    permissionLevel: 'PUBLIC_READ',
    riskLevel: 'LOW',
    idempotent: true,
    timeoutMs: config.timeoutMs,
    maxRetries: 1,
    cachePolicy: {
      enabled: true,
      ttlSeconds: config.currentCacheTtlSeconds,
      scope: 'GLOBAL',
    },
    rateLimit: { maxRequests: 30, windowSeconds: 60 },
    execute: async (
      args: WeatherToolInput,
      ctx: ToolExecutionContext,
    ): Promise<ToolProviderOutput<NormalizedWeatherData>> => {
      const geoUrl = `${config.geocodingUrl.replace(/\/$/, '')}/search?name=${encodeURIComponent(args.location)}&count=1&language=en&format=json`;
      const geo = await fetchProviderJson<GeocodingApiResponse>(fetchFn, geoUrl, {
        signal: ctx.signal,
        providerName: 'Open-Meteo Geocoding',
      });

      const place = geo.results?.[0];
      if (!place) {
        throw new ToolProviderError(
          'not_found',
          `Could not find weather location matching "${args.location}".`,
          { retryable: false, statusCode: 404 },
        );
      }

      const forecastUrl =
        `${config.baseUrl.replace(/\/$/, '')}/forecast` +
        `?latitude=${place.latitude}&longitude=${place.longitude}` +
        `&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code` +
        `&hourly=temperature_2m,precipitation_probability,weather_code` +
        `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
        `&forecast_days=${args.forecastDays}&timezone=auto`;

      const forecast = await fetchProviderJson<OpenMeteoForecastResponse>(fetchFn, forecastUrl, {
        signal: ctx.signal,
        providerName: 'Open-Meteo',
      });

      if (!forecast.current) {
        throw new ToolProviderError(
          'provider_unavailable',
          'Open-Meteo did not return current weather conditions.',
          { retryable: true },
        );
      }

      const rainProbNow = forecast.hourly?.precipitation_probability?.[0] ?? null;
      const currentCondition = describeWmoCode(forecast.current.weather_code);

      const dailyForecast = (forecast.daily?.time ?? []).map((date, idx) => ({
        date,
        condition: describeWmoCode(forecast.daily?.weather_code?.[idx] ?? 0),
        tempMinC: forecast.daily?.temperature_2m_min?.[idx] ?? 0,
        tempMaxC: forecast.daily?.temperature_2m_max?.[idx] ?? 0,
        rainProbabilityMaxPercent: forecast.daily?.precipitation_probability_max?.[idx] ?? null,
      }));

      const hourlyForecast = args.includeHourly
        ? (forecast.hourly?.time ?? []).slice(0, 12).map((time, idx) => ({
            time,
            temperatureC: forecast.hourly?.temperature_2m?.[idx] ?? 0,
            rainProbabilityPercent: forecast.hourly?.precipitation_probability?.[idx] ?? null,
            condition: describeWmoCode(forecast.hourly?.weather_code?.[idx] ?? 0),
          }))
        : undefined;

      const data: NormalizedWeatherData = {
        location: {
          name: place.name,
          ...(place.admin1 ? { region: place.admin1 } : {}),
          country: place.country,
          latitude: place.latitude,
          longitude: place.longitude,
          timezone: forecast.timezone ?? place.timezone ?? 'UTC',
        },
        units: {
          temperature: '°C',
          windSpeed: 'km/h',
          humidity: '%',
          precipitationProbability: '%',
        },
        current: {
          observedAt: forecast.current.time,
          temperatureC: forecast.current.temperature_2m,
          feelsLikeC: forecast.current.apparent_temperature,
          humidityPercent: forecast.current.relative_humidity_2m,
          windSpeedKmh: forecast.current.wind_speed_10m,
          condition: currentCondition,
          weatherCode: forecast.current.weather_code,
          rainProbabilityPercent: rainProbNow,
        },
        dailyForecast,
        ...(hourlyForecast ? { hourlyForecast } : {}),
      };

      const retrievedAt = new Date().toISOString();
      const rainClause =
        rainProbNow !== null ? ` with a ${rainProbNow} percent chance of rain` : '';
      const voiceSummary = `In ${place.name}, it is currently ${Math.round(data.current.temperatureC)} degrees Celsius and ${currentCondition.toLowerCase()}, feeling like ${Math.round(data.current.feelsLikeC)} degrees${rainClause}.`;

      return {
        data,
        voiceSummary,
        retrievedAt,
        // Current-only queries cache 5m; multi-day forecasts cache 30m
        cacheTtlSecondsOverride:
          args.forecastDays > 1 || args.includeHourly
            ? config.forecastCacheTtlSeconds
            : config.currentCacheTtlSeconds,
        sources: [
          {
            provider: 'Open-Meteo',
            url: 'https://open-meteo.com/',
            title: `Open-Meteo Weather for ${place.name}`,
            retrievedAt,
          },
        ],
        auditSummary: {
          location: place.name,
          country: place.country,
          temperatureC: data.current.temperatureC,
          forecastDays: args.forecastDays,
        },
      };
    },
  };
}
