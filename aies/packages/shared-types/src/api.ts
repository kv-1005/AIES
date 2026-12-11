export type ServiceStatus = 'up' | 'down' | 'degraded' | 'unconfigured';

export interface ComponentHealth {
  status: ServiceStatus;
  latencyMs?: number;
  details?: string;
}

export interface SystemHealthResponse {
  status: 'healthy' | 'degraded' | 'unhealthy';
  service: string;
  version: string;
  environment: string;
  timestamp: string;
  uptimeSeconds: number;
  alexaDeadlineMs: number;
  components: {
    postgres: ComponentHealth & { pgvectorEnabled?: boolean };
    redis: ComponentHealth;
    gemini: ComponentHealth & { defaultModel?: string; fallbackModel?: string };
  };
}

export interface ApiMeta {
  page?: number;
  limit?: number;
  total?: number;
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  meta?: ApiMeta;
}

export interface ApiErrorDetail {
  code: string;
  message: string;
  correlationId?: string;
  details?: unknown;
}

export interface ApiErrorResponse {
  success: false;
  error: ApiErrorDetail;
}

export type ApiResponse<T> = ApiSuccessResponse<T> | ApiErrorResponse;
