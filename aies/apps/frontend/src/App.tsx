import type { SystemHealthResponse } from '@aies/shared-types';
import { useCallback, useEffect, useState } from 'react';
import { HealthStatusCard } from './components/HealthStatusCard';
import { ShellLayout } from './layouts/ShellLayout';
import { fetchSystemHealth } from './services/api';

export function App() {
  const [darkMode, setDarkMode] = useState(true);
  const [health, setHealth] = useState<SystemHealthResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchSystemHealth();
      setHealth(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load system health');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  return (
    <ShellLayout darkMode={darkMode} onToggleTheme={() => setDarkMode((prev) => !prev)}>
      <div className="space-y-1">
        <h2 className="text-2xl font-bold tracking-tight">System Environment &amp; Readiness</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Phase 2 baseline console verifying Railway-ready backend health, PostgreSQL pgvector, Redis,
          and Gemini configuration. Full dashboard modules and the Voice Testing Lab arrive in Phase 9.
        </p>
      </div>

      <HealthStatusCard
        health={health}
        loading={loading}
        error={error}
        onRefresh={() => {
          void loadHealth();
        }}
      />
    </ShellLayout>
  );
}

export default App;
