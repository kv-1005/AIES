import type {
  ApiErrorResponse,
  ApiSuccessResponse,
  AuthResponse,
  SystemHealthResponse,
  UserProfile,
} from '@aies/shared-types';

export function resolveApiBaseUrl(
  env: { VITE_API_BASE_URL?: string; DEV?: boolean } = import.meta.env,
): string {
  if (env.VITE_API_BASE_URL !== undefined) {
    return env.VITE_API_BASE_URL.trim().replace(/\/$/, '');
  }
  return env.DEV ? '' : 'http://localhost:3001';
}

const API_BASE_URL = resolveApiBaseUrl();

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function parseApiResponse<T>(response: Response, fallbackMessage: string): Promise<T> {
  let payload: ApiSuccessResponse<T> | ApiErrorResponse | null = null;
  try {
    payload = (await response.json()) as ApiSuccessResponse<T> | ApiErrorResponse;
  } catch {
    throw new ApiClientError(response.status, 'INVALID_RESPONSE', fallbackMessage);
  }

  if (!response.ok || !payload || !payload.success) {
    const errPayload = payload && !payload.success ? payload.error : undefined;
    throw new ApiClientError(
      response.status,
      errPayload?.code ?? 'REQUEST_FAILED',
      errPayload?.message ?? fallbackMessage,
      errPayload?.details,
    );
  }

  return payload.data;
}

export async function fetchSystemHealth(): Promise<SystemHealthResponse> {
  const response = await fetch(`${API_BASE_URL}/api/v1/system/health`, {
    headers: { Accept: 'application/json' },
  });

  const payload = (await response.json()) as ApiSuccessResponse<SystemHealthResponse>;
  if (!payload.success || !payload.data) {
    throw new Error('Unexpected health check response payload');
  }
  return payload.data;
}

export async function registerUser(input: {
  displayName: string;
  email: string;
  password: string;
}): Promise<AuthResponse> {
  const response = await fetch(`${API_BASE_URL}/api/v1/auth/register`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      displayName: input.displayName.trim(),
      email: input.email.trim().toLowerCase(),
      password: input.password,
    }),
  });

  return parseApiResponse<AuthResponse>(response, 'Unable to complete registration.');
}

export async function loginUser(input: { email: string; password: string }): Promise<AuthResponse> {
  const response = await fetch(`${API_BASE_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: input.email.trim().toLowerCase(),
      password: input.password,
    }),
  });

  return parseApiResponse<AuthResponse>(response, 'Unable to sign in.');
}

export async function logoutUser(accessToken: string, refreshToken?: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/v1/auth/logout`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(refreshToken ? { refreshToken } : {}),
  });

  await parseApiResponse<{ loggedOut: boolean }>(response, 'Unable to sign out.');
}

export async function fetchCurrentUser(accessToken: string): Promise<UserProfile> {
  const response = await fetch(`${API_BASE_URL}/api/v1/auth/me`, {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
  });

  return parseApiResponse<UserProfile>(response, 'Unable to load account profile.');
}
