import {
  Activity,
  BarChart3,
  Brain,
  MessageSquare,
  Mic,
  Moon,
  Plug,
  Settings,
  Sun,
  Terminal,
} from 'lucide-react';
import type { ReactNode } from 'react';

interface ShellLayoutProps {
  darkMode: boolean;
  onToggleTheme: () => void;
  children: ReactNode;
}

const NAV_ITEMS = [
  { label: 'Overview & Health', icon: Activity, active: true, phase: 'Phase 2' },
  { label: 'Voice Testing Lab', icon: Mic, active: false, phase: 'Phase 9' },
  { label: 'Conversations', icon: MessageSquare, active: false, phase: 'Phase 9' },
  { label: 'Memory Manager', icon: Brain, active: false, phase: 'Phase 9' },
  { label: 'AI & Fallback Config', icon: Settings, active: false, phase: 'Phase 9' },
  { label: 'Integrations & OAuth', icon: Plug, active: false, phase: 'Phase 9' },
  { label: 'Usage & Cost Analytics', icon: BarChart3, active: false, phase: 'Phase 9' },
  { label: 'System Logs', icon: Terminal, active: false, phase: 'Phase 9' },
];

export function ShellLayout({ darkMode, onToggleTheme, children }: ShellLayoutProps) {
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
          {NAV_ITEMS.map(({ label, icon: Icon, active, phase }) => (
            <div
              key={label}
              className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm ${
                active
                  ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 font-medium'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <span className="inline-flex items-center gap-2.5">
                <Icon className="h-4 w-4" />
                {label}
              </span>
              {!active && (
                <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500">
                  {phase}
                </span>
              )}
            </div>
          ))}
        </nav>

        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 px-2">
          Phase 2 Environment Ready
        </div>
      </aside>

      <div className="flex-1 flex flex-col">
        <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/60 backdrop-blur px-6 flex items-center justify-between">
          <div className="text-sm font-medium text-slate-600 dark:text-slate-300">
            AIES – Alexa Intelligence &amp; Enhancement System
          </div>
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle theme"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            {darkMode ? 'Light' : 'Dark'}
          </button>
        </header>

        <main className="flex-1 p-6 max-w-6xl w-full mx-auto space-y-6">{children}</main>
      </div>
    </div>
  );
}
