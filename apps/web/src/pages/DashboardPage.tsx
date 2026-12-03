import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Card, EmptyState, ScorePill, SignalBadge, SkeletonCard } from '../components/SignalBadge';
import { apiFetch } from '../lib/api';
import { ScannerQualityLabel, ScannerQualitySummary, useScannerClock } from '../components/ScannerQuality';
import { scannerDisplayRows } from '../lib/scanner-quality';
import { useAppStore } from '../store/useAppStore';

interface QuoteItem {
  symbol: string;
  tradingSymbol: string;
  ltp: number;
  change: number;
  changePct: number;
  dataSource: string;
}

interface ScannerRow {
  id: string;
  symbol: string;
  tradingSymbol: string;
  price: number | null;
  changePct: number | null;
  signalType: string;
  displayLabel: string;
  score: number;
  marketCondition: string;
  entryPrice: number | null;
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  target3: number | null;
  riskRewardRatio: number | null;
  timeframe: string;
  dataSource: string;
  isDataFresh: boolean;
  dataAgeMs: number;
  previewExpiresAt?: number;
  explanation?: string;
}

export function DashboardPage() {
  const { setSelectedSymbol } = useAppStore();

  const quotesQuery = useQuery({
    queryKey: ['quotes-overview'],
    queryFn: () =>
      apiFetch<{ quotes: QuoteItem[]; dataSource: string }>(
        '/market/quotes?symbols=NIFTY,BANKNIFTY,FINNIFTY,SENSEX',
      ),
    refetchInterval: 15_000,
  });

  const scannerQuery = useQuery({
    queryKey: ['scanner-overview'],
    queryFn: () => apiFetch<{ results: ScannerRow[]; mode: string }>('/scanner'),
    refetchInterval: 20_000,
  });

  const notificationsQuery = useQuery({
    queryKey: ['notifications-overview'],
    queryFn: () =>
      apiFetch<{ notifications: Array<{ id: string; title: string; body: string; createdAt: string }> }>(
        '/notifications',
      ),
  });

  const brokerQuery = useQuery({
    queryKey: ['broker-status-overview'],
    queryFn: () =>
      apiFetch<{ mode: string; angelOneHealth: { connected: boolean; wsConnected: boolean } }>('/brokers/status'),
    refetchInterval: 15_000,
  });

  const now = useScannerClock();
  const scanRows = scannerDisplayRows(scannerQuery.data?.results ?? [], scannerQuery.data?.mode,
    now, scannerQuery.dataUpdatedAt, scannerQuery.isError);
  const bullishCount = scanRows.filter((r) => r.displayLabel === 'BUY' || r.marketCondition === 'BULLISH_TREND').length;
  const bearishCount = scanRows.filter((r) => r.displayLabel === 'SELL' || r.marketCondition === 'BEARISH_TREND').length;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {quotesQuery.isLoading ? (
          Array.from({ length: 4 }).map((_, i) => <SkeletonCard key={i} rows={2} />)
        ) : (
          (quotesQuery.data?.quotes ?? []).map((q) => (
            <div key={q.tradingSymbol} className="terminal-card">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">{q.symbol}</span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-mono text-slate-500 dark:bg-slate-800">
                  {q.dataSource}
                </span>
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <span className="font-mono text-xl font-bold">₹{q.ltp.toLocaleString('en-IN')}</span>
                <span
                  className={`font-mono text-xs font-semibold ${
                    q.changePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {q.changePct >= 0 ? '+' : ''}
                  {q.changePct}%
                </span>
              </div>
            </div>
          ))
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card title="Signal Bias Summary">
          <div className="flex items-center justify-around py-2">
            <div className="text-center">
              <div className="font-mono text-2xl font-bold text-emerald-400">{bullishCount}</div>
              <div className="text-xs text-slate-500">Bullish Setups</div>
            </div>
            <div className="h-10 w-px bg-slate-200 dark:bg-slate-800" />
            <div className="text-center">
              <div className="font-mono text-2xl font-bold text-rose-400">{bearishCount}</div>
              <div className="text-xs text-slate-500">Bearish Setups</div>
            </div>
            <div className="h-10 w-px bg-slate-200 dark:bg-slate-800" />
            <div className="text-center">
              <div className="font-mono text-2xl font-bold text-slate-300">{scanRows.length}</div>
              <div className="text-xs text-slate-500">Scanned</div>
            </div>
          </div>
        </Card>

        <Card title="Connection Health">
          <div className="space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-500">Feed Mode</span>
              <span className="font-semibold">{brokerQuery.isError ? 'Unavailable' : brokerQuery.data?.mode ?? 'Unknown'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Angel One SmartAPI</span>
              <span className={!brokerQuery.isError && brokerQuery.data?.angelOneHealth.connected ? 'text-emerald-400' : 'text-amber-400'}>
                {!brokerQuery.isError && brokerQuery.data?.angelOneHealth.connected ? 'Connected (Read-Only)' : 'Standby / Not Connected'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Auto Order Execution</span>
              <span className="font-semibold text-emerald-400">Disabled (Manual Only)</span>
            </div>
          </div>
        </Card>

        <Card title="Recent Notifications">
          {(notificationsQuery.data?.notifications ?? []).length === 0 ? (
            <p className="text-xs text-slate-500">No signal notifications dispatched yet.</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {notificationsQuery.data!.notifications.slice(0, 3).map((n) => (
                <li key={n.id} className="rounded-lg border border-slate-200 p-2 dark:border-slate-800">
                  <div className="font-semibold">{n.title}</div>
                  <div className="mt-0.5 truncate text-slate-500">{n.body}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card
        title="Watchlist & Latest Technical Signals"
        action={
          <Link to="/scanner" className="text-xs font-medium text-emerald-400 hover:underline">
            Open Full Scanner →
          </Link>
        }
      >
        <ScannerQualitySummary rows={scanRows} mode={scannerQuery.data?.mode} unavailable={scannerQuery.isError} />
        {scannerQuery.isLoading ? (
          <SkeletonCard rows={5} />
        ) : scanRows.length === 0 ? (
          <EmptyState title="No scan results" subtitle="Run a market scan to evaluate watchlist instruments." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                  <th className="py-2 pr-3">Instrument</th>
                  <th className="py-2 pr-3">Price</th>
                  <th className="py-2 pr-3">Signal</th>
                  <th className="py-2 pr-3">Score</th>
                  <th className="py-2 pr-3">Condition</th>
                  <th className="py-2 pr-3">Stop-Loss</th>
                  <th className="py-2 pr-3">Target 2</th>
                  <th className="py-2">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {scanRows.slice(0, 8).map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 pr-3 font-semibold">{row.symbol}</td>
                    <td className="py-2.5 pr-3 font-mono">{row.price === null ? 'N/A' : `₹${row.price.toFixed(2)}`}</td>
                    <td className="py-2.5 pr-3">
                      <SignalBadge label={row.displayLabel} signalType={row.signalType} />
                    </td>
                    <td className="py-2.5 pr-3">
                      <ScorePill score={row.score} />
                    </td>
                    <td className="py-2.5 pr-3 text-slate-400">{row.marketCondition.replace(/_/g, ' ')}<div className="mt-1"><ScannerQualityLabel row={row} /></div></td>
                    <td className="py-2.5 pr-3 font-mono">{row.stopLoss ? `₹${row.stopLoss.toFixed(2)}` : '—'}</td>
                    <td className="py-2.5 pr-3 font-mono">{row.target2 ? `₹${row.target2.toFixed(2)}` : '—'}</td>
                    <td className="py-2.5">
                      <Link
                        to="/chart"
                        onClick={() => setSelectedSymbol(row.tradingSymbol)}
                        className="text-emerald-400 hover:underline"
                      >
                        Chart
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
