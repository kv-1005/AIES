import type { ApiSuccessResponse, SystemHealthResponse } from '@aies/shared-types';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:3001';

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
