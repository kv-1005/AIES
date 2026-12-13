import type { UserProfile } from '@aies/shared-types';
import {
  Activity,
  BarChart3,
  Brain,
  LogIn,
  LogOut,
  MessageSquare,
  Mic,
  Moon,
  Plug,
  Settings,
  Sun,
  Terminal,
  UserPlus,
} from 'lucide-react';
import type { ReactNode } from 'react';

export type ActivePage = 'overview' | 'register' | 'login';

interface ShellLayoutProps {
  darkMode: boolean;
  onToggleTheme: () => void;
  activePage: ActivePage;
  onNavigate: (page: ActivePage) => void;
  currentUser: UserProfile | null;
  onSignOut: () => void;
  children: ReactNode;
}

const ROADMAP_ITEMS = [
  { label: 'Voice Testing Lab', icon: Mic, phase: 'Phase 9' },
  { label: 'Conversations', icon: MessageSquare, phase: 'Phase 9' },
  { label: 'Memory Manager', icon: Brain, phase: 'Phase 9' },
  { label: 'AI & Fallback Config', icon: Settings, phase: 'Phase 9' },
  { label: 'Integrations & OAuth', icon: Plug, phase: 'Phase 9' },
  { label: 'Usage & Cost Analytics', icon: BarChart3, phase: 'Phase 9' },
  { label: 'System Logs', icon: Terminal, phase: 'Phase 9' },
];

export function ShellLayout({
  darkMode,
  onToggleTheme,
  activePage,
  onNavigate,
  currentUser,
  onSignOut,
  children,
}: ShellLayoutProps) {
  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <aside className="hidden md:flex w-64 flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-4">
        <div className="mb-6 px-2">
          <span className="text-xs font-semibold tracking-widest uppercase text-indigo-500">
            AIES Platform
          </span>
          <h1 className="text-lg font-bold tracking-tight">Alexa Intelligence</h1>
        </div>

        <nav className="space-y-1 flex-1" aria-label="Dashboard Navigation">
          <button
            type="button"
            onClick={() => onNavigate('overview')}
            className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm text-left ${
              activePage === 'overview'
                ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 font-medium'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
            }`}
          >
            <span className="inline-flex items-center gap-2.5">
              <Activity className="h-4 w-4" />
              Overview &amp; Health
            </span>
          </button>

          {!currentUser && (
            <>
              <button
                type="button"
                onClick={() => onNavigate('register')}
                className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm text-left ${
                  activePage === 'register'
                    ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 font-medium'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <UserPlus className="h-4 w-4" />
                  Register Account
                </span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('login')}
                className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm text-left ${
                  activePage === 'login'
                    ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 font-medium'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <LogIn className="h-4 w-4" />
                  Sign In
                </span>
              </button>
            </>
          )}

          {ROADMAP_ITEMS.map(({ label, icon: Icon, phase }) => (
            <div
              key={label}
              className="flex items-center justify-between rounded-lg px-3 py-2 text-sm text-slate-500 dark:text-slate-400"
            >
              <span className="inline-flex items-center gap-2.5">
                <Icon className="h-4 w-4" />
                {label}
              </span>
              <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">
                {phase}
              </span>
            </div>
          ))}
        </nav>

        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 px-2">
          AIES Auth &amp; Health Ready
        </div>
      </aside>

      <div className="flex-1 flex flex-col">
        <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 backdrop-blur px-6 flex items-center justify-between gap-3">
          <div className="text-sm font-medium text-slate-600 dark:text-slate-300 truncate">
            AIES – Alexa Intelligence &amp; Enhancement System
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {currentUser ? (
              <>
                <span className="hidden sm:inline text-xs text-slate-600 dark:text-slate-300">
                  Signed in as <strong>{currentUser.displayName}</strong>
                </span>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign Out
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate('login')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <LogIn className="h-3.5 w-3.5" />
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('register')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 text-xs font-medium"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Create Account
                </button>
              </>
            )}

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle theme"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {darkMode ? 'Light' : 'Dark'}
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-6xl w-full mx-auto space-y-6">{children}</main>
      </div>
    </div>
  );
}
