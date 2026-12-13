import type { AuthResponse, SystemHealthResponse } from '@aies/shared-types';
import { CheckCircle2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { HealthStatusCard } from './components/HealthStatusCard';
import { type ActivePage, ShellLayout } from './layouts/ShellLayout';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { fetchSystemHealth, logoutUser } from './services/api';

function resolvePageFromPath(pathname: string): ActivePage {
  if (pathname === '/register') return 'register';
  if (pathname === '/login') return 'login';
  return 'overview';
}

function pathForPage(page: ActivePage): string {
  if (page === 'register') return '/register';
  if (page === 'login') return '/login';
  return '/';
}

export function App() {
  const [darkMode, setDarkMode] = useState(true);
  const [activePage, setActivePage] = useState<ActivePage>(() =>
    resolvePageFromPath(window.location.pathname),
  );
  const [authSession, setAuthSession] = useState<AuthResponse | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [health, setHealth] = useState<SystemHealthResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    const onPopState = () => {
      setActivePage(resolvePageFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((page: ActivePage) => {
    setActivePage(page);
    const targetPath = pathForPage(page);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
  }, []);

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

  const handleRegisterSuccess = useCallback(
    (auth: AuthResponse) => {
      setAuthSession(auth);
      setAuthNotice(
        `Account created for ${auth.user.email}. You can now use these exact credentials in the Amazon Alexa app for OAuth 2.0 Account Linking.`,
      );
      navigate('overview');
    },
    [navigate],
  );

  const handleLoginSuccess = useCallback(
    (auth: AuthResponse) => {
      setAuthSession(auth);
      setAuthNotice(`Signed in as ${auth.user.displayName} (${auth.user.email}).`);
      navigate('overview');
    },
    [navigate],
  );

  const handleSignOut = useCallback(async () => {
    const session = authSession;
    setAuthSession(null);
    setAuthNotice('You have been signed out.');
    if (session) {
      try {
        await logoutUser(session.tokens.accessToken, session.tokens.refreshToken);
      } catch {
        // Local session state is already cleared even if backend logout fails
      }
    }
  }, [authSession]);

  return (
    <ShellLayout
      darkMode={darkMode}
      onToggleTheme={() => setDarkMode((prev) => !prev)}
      activePage={activePage}
      onNavigate={navigate}
      currentUser={authSession?.user ?? null}
      onSignOut={() => {
        void handleSignOut();
      }}
    >
      {activePage === 'register' && (
        <RegisterPage
          onSuccess={handleRegisterSuccess}
          onSwitchToLogin={() => navigate('login')}
        />
      )}

      {activePage === 'login' && (
        <LoginPage
          onSuccess={handleLoginSuccess}
          onSwitchToRegister={() => navigate('register')}
        />
      )}

      {activePage === 'overview' && (
        <>
          <div className="space-y-1">
            <h2 className="text-2xl font-bold tracking-tight">System Environment &amp; Readiness</h2>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              AIES operational console for account registration, Railway backend health, PostgreSQL
              pgvector, Redis, and Gemini configuration. Full dashboard modules and the Voice Testing
              Lab arrive in Phase 9.
            </p>
          </div>

          {authNotice && (
            <div
              role="status"
              className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-800 dark:text-emerald-200 flex items-start gap-2.5"
            >
              <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
              <div className="space-y-1">
                <p>{authNotice}</p>
                {authSession && (
                  <p className="text-xs opacity-85">
                    Account ID: {authSession.user.id} · Role: {authSession.user.role} · Alexa OAuth
                    Ready
                  </p>
                )}
              </div>
            </div>
          )}

          <HealthStatusCard
            health={health}
            loading={loading}
            error={error}
            onRefresh={() => {
              void loadHealth();
            }}
          />
        </>
      )}
    </ShellLayout>
  );
}

export default App;
