import type { SystemHealthResponse } from '@aies/shared-types';
import { Activity, Cpu, Database, RefreshCw, Server } from 'lucide-react';

interface HealthStatusCardProps {
  health: SystemHealthResponse | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

function badgeClass(status: string): string {
  switch (status) {
    case 'healthy':
    case 'up':
      return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30';
    case 'degraded':
    case 'unconfigured':
      return 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30';
    default:
      return 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30';
  }
}

export function HealthStatusCard({ health, loading, error, onRefresh }: HealthStatusCardProps) {
  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm">
      <div className="flex items-center justify-between gap-4 mb-5">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-indigo-500/10 text-indigo-500">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold">Live System Health</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Backend API, PostgreSQL + pgvector, Redis &amp; Gemini readiness
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error ? (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-600 dark:text-rose-300">
          Unable to reach backend health endpoint: {error}
        </div>
      ) : !health ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">Checking backend services...</p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className={`px-2.5 py-1 rounded-full border font-medium ${badgeClass(health.status)}`}>
              Overall: {health.status.toUpperCase()}
            </span>
            <span className="text-slate-500 dark:text-slate-400">
              Alexa Deadline Budget: <strong>{health.alexaDeadlineMs}ms</strong>
            </span>
            <span className="text-slate-500 dark:text-slate-400">
              Environment: <strong>{health.environment}</strong>
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4">
              <div className="flex items-center justify-between mb-2">
                <span className="inline-flex items-center gap-2 text-sm font-medium">
                  <Database className="h-4 w-4 text-sky-500" />
                  PostgreSQL
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full border text-xs ${badgeClass(health.components.postgres.status)}`}
                >
                  {health.components.postgres.status}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                pgvector: {health.components.postgres.pgvectorEnabled ? 'enabled' : 'not detected'}
                {health.components.postgres.latencyMs !== undefined
                  ? ` · ${health.components.postgres.latencyMs}ms`
                  : ''}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4">
              <div className="flex items-center justify-between mb-2">
                <span className="inline-flex items-center gap-2 text-sm font-medium">
                  <Server className="h-4 w-4 text-rose-500" />
                  Redis Cache
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full border text-xs ${badgeClass(health.components.redis.status)}`}
                >
                  {health.components.redis.status}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {health.components.redis.latencyMs !== undefined
                  ? `Ping latency: ${health.components.redis.latencyMs}ms`
                  : 'Not connected'}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4">
              <div className="flex items-center justify-between mb-2">
                <span className="inline-flex items-center gap-2 text-sm font-medium">
                  <Cpu className="h-4 w-4 text-violet-500" />
                  Gemini Engine
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full border text-xs ${badgeClass(health.components.gemini.status)}`}
                >
                  {health.components.gemini.status}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Default: {health.components.gemini.defaultModel ?? 'n/a'} · Fallback:{' '}
                {health.components.gemini.fallbackModel ?? 'n/a'}
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
