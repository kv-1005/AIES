import { ToolProviderError } from '../tools/types.js';

export type HttpFetchFn = typeof globalThis.fetch;

export async function fetchProviderJson<T>(
  fetchFn: HttpFetchFn,
  url: string,
  options: {
    signal: AbortSignal;
    headers?: Record<string, string>;
    providerName: string;
  },
): Promise<T> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'GET',
      signal: options.signal,
      headers: {
        Accept: 'application/json',
        ...options.headers,
      },
    });
  } catch (err) {
    if (options.signal.aborted) {
      throw new ToolProviderError('timeout', `${options.providerName} request timed out.`, {
        retryable: true,
        statusCode: 504,
        cause: err,
      });
    }
    throw new ToolProviderError(
      'provider_unavailable',
      `Unable to reach ${options.providerName} right now.`,
      { retryable: true, cause: err },
    );
  }

  if (response.status === 429) {
    throw new ToolProviderError(
      'rate_limited',
      `${options.providerName} rate limit reached. Please try again shortly.`,
      { retryable: false, statusCode: 429 },
    );
  }

  if (response.status === 404) {
    throw new ToolProviderError(
      'not_found',
      `Requested resource was not found on ${options.providerName}.`,
      { retryable: false, statusCode: 404 },
    );
  }

  if (!response.ok) {
    throw new ToolProviderError(
      'provider_unavailable',
      `${options.providerName} returned HTTP ${response.status}.`,
      { retryable: response.status >= 500, statusCode: response.status },
    );
  }

  try {
    return (await response.json()) as T;
  } catch (err) {
    throw new ToolProviderError(
      'provider_unavailable',
      `${options.providerName} returned malformed JSON.`,
      { retryable: false, cause: err },
    );
  }
}
