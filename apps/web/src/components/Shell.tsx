import {
  Activity,
  BarChart3,
  CandlestickChart,
  FlaskConical,
  Layers,
  LayoutDashboard,
  LogOut,
  Moon,
  Radar,
  Settings,
  ShieldAlert,
  Sun,
  Wallet,
} from 'lucide-react';
import { NavLink, Outlet } from 'react-router-dom';
import { apiFetch } from '../lib/api';
import { useAppStore } from '../store/useAppStore';

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/chart', label: 'Live Chart', icon: CandlestickChart },
  { to: '/scanner', label: 'Market Scanner', icon: Radar },
  { to: '/signals', label: 'Signal Details', icon: Activity },
  { to: '/options', label: 'Options Analytics', icon: Layers },
  { to: '/backtesting', label: 'Backtesting', icon: FlaskConical },
  { to: '/paper', label: 'Paper Trading', icon: Wallet },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function Shell() {
  const { theme, toggleTheme, mode, wsConnected, user, setUser } = useAppStore();

  const handleLogout = async () => {
    await apiFetch('/auth/logout', { method: 'POST' });
    setUser(null);
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <div className="flex min-h-screen flex-col lg:flex-row">
        <aside className="w-full border-b border-slate-200 bg-white px-4 py-4 dark:border-slate-800 dark:bg-slate-900/95 lg:w-64 lg:border-b-0 lg:border-r">
          <div className="flex items-center justify-between lg:mb-6">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
                <BarChart3 className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-bold tracking-tight">TradePulse X</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Smart Signal Terminal</div>
              </div>
            </div>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle color theme"
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800 lg:hidden"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>

          <nav className="mt-3 flex gap-1 overflow-x-auto pb-1 lg:mt-0 lg:flex-col lg:gap-1">
            {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                className={({ isActive }) =>
                  `flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                    isActive
                      ? 'bg-emerald-500/15 text-emerald-500 dark:text-emerald-400'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/70'
                  }`
                }
              >
                <Icon className="h-4 w-4" />
                <span>{label}</span>
              </NavLink>
            ))}
          </nav>

          <div className="mt-6 hidden rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-[11px] text-amber-600 dark:text-amber-300/90 lg:block">
            <div className="mb-1 flex items-center gap-1.5 font-semibold">
              <ShieldAlert className="h-3.5 w-3.5" />
              Manual Research Only
            </div>
            No automatic broker order execution. Confirmation scores are not probabilities of profit.
          </div>
        </aside>

        <div className="flex flex-1 flex-col">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white/80 px-4 py-3 backdrop-blur dark:border-slate-800 dark:bg-slate-900/75 lg:px-6">
            <div className="flex items-center gap-2.5">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  mode === 'LIVE'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                }`}
              >
                <span className={`h-2 w-2 rounded-full ${mode === 'LIVE' ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                {mode === 'LIVE' ? 'LIVE DATA' : 'DEMO MODE (Synthetic Fixtures)'}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs ${
                  wsConnected
                    ? 'border-sky-500/30 bg-sky-500/10 text-sky-400'
                    : 'border-slate-300 bg-slate-100 text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400'
                }`}
              >
                {wsConnected ? 'WS Connected' : 'WS Polling/Standby'}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleTheme}
                aria-label="Toggle color theme"
                className="hidden rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800 lg:inline-flex"
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
              <span className="text-xs text-slate-500 dark:text-slate-400">{user?.email}</span>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </button>
            </div>
          </header>

          <main className="flex-1 p-4 lg:p-6">
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  );
}
