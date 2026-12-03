import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Search } from 'lucide-react';
import { Card, EmptyState, ScorePill, SignalBadge, SkeletonCard } from '../components/SignalBadge';
import { apiFetch } from '../lib/api';
import { ScannerQualityLabel, ScannerQualitySummary, useScannerClock } from '../components/ScannerQuality';
import { scannerDisplayRows } from '../lib/scanner-quality';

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
  detectedAt: number;
  isDataFresh: boolean;
  dataAgeMs: number;
  dataSource: string;
  strategyVersion: string;
  explanation?: string;
  previewExpiresAt?: number;
}

export function ScannerPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [signalFilter, setSignalFilter] = useState('ALL');
  const [minScore, setMinScore] = useState(0);
  const [timeframe, setTimeframe] = useState('M5');

  const scannerQuery = useQuery({
    queryKey: ['scanner-list'],
    queryFn: () => apiFetch<{ results: ScannerRow[]; mode: string }>('/scanner'),
    refetchInterval: 15_000,
  });

  const runMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ results: ScannerRow[] }>('/scanner/run', {
        method: 'POST',
        body: JSON.stringify({ timeframe }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['scanner-list'] });
    },
  });

  const now = useScannerClock();
  const displayRows = scannerDisplayRows(scannerQuery.data?.results ?? [], scannerQuery.data?.mode,
    now, scannerQuery.dataUpdatedAt, scannerQuery.isError || runMutation.isError || runMutation.isPending);
  const rows = displayRows.filter((r) => {
    if (search && !r.symbol.toLowerCase().includes(search.toLowerCase())) return false;
    if (signalFilter !== 'ALL' && r.displayLabel !== signalFilter) return false;
    if (r.score < minScore) return false;
    return true;
  });

  return (
    <div className="space-y-4">
      <Card
        title="Real-Time Market Scanner"
        action={
          <button
            type="button"
            onClick={() => runMutation.mutate()}
            disabled={runMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${runMutation.isPending ? 'animate-spin' : ''}`} />
            Run Scan ({timeframe})
          </button>
        }
      >
        <ScannerQualitySummary rows={displayRows} mode={scannerQuery.data?.mode}
          unavailable={scannerQuery.isError || runMutation.isError || runMutation.isPending} />
        <div className="mb-4 flex flex-wrap items-center gap-3 text-xs">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              placeholder="Search instrument..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <select
            value={timeframe}
            onChange={(e) => setTimeframe(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
          >
            {['M1', 'M5', 'M15', 'H1', 'D1'].map((tf) => (
              <option key={tf} value={tf}>
                TF: {tf}
              </option>
            ))}
          </select>
          <select
            value={signalFilter}
            onChange={(e) => setSignalFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="ALL">All Signals</option>
            <option value="BUY">BUY</option>
            <option value="SELL">SELL</option>
            <option value="EXIT">EXIT</option>
            <option value="WAIT">WAIT</option>
          </select>
          <label className="flex items-center gap-1.5">
            Min Score:
            <input
              type="number"
              min={0}
              max={100}
              value={minScore}
              onChange={(e) => setMinScore(Number(e.target.value) || 0)}
              className="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
            />
          </label>
        </div>

        {(scannerQuery.isError || runMutation.isError) && (
          <div className="mb-3 flex items-center justify-between rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">
            <span>{((scannerQuery.error ?? runMutation.error) as Error).message}</span>
            <button
              type="button"
              onClick={() => void scannerQuery.refetch()}
              className="rounded border border-rose-400/40 px-2 py-0.5 hover:bg-rose-500/20"
            >
              Retry
            </button>
          </div>
        )}

        {scannerQuery.isLoading || runMutation.isPending ? (
          <SkeletonCard rows={6} />
        ) : rows.length === 0 ? (
          <EmptyState title="No matching scanner setups" subtitle="Adjust filters or trigger a fresh scan." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                  <th className="py-2 pr-3">Instrument</th>
                  <th className="py-2 pr-3">Price</th>
                  <th className="py-2 pr-3">Change</th>
                  <th className="py-2 pr-3">Signal</th>
                  <th className="py-2 pr-3">Score</th>
                  <th className="py-2 pr-3">Condition</th>
                  <th className="py-2 pr-3">Entry / SL</th>
                  <th className="py-2 pr-3">T1 / T2 / T3</th>
                  <th className="py-2 pr-3">Freshness</th>
                  <th className="py-2">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 pr-3 font-semibold">{r.symbol}</td>
                    <td className="py-2.5 pr-3 font-mono">{r.price === null ? 'N/A' : `₹${r.price.toFixed(2)}`}</td>
                    <td className={`py-2.5 pr-3 font-mono ${(r.changePct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {r.changePct === null ? 'N/A' : `${r.changePct >= 0 ? '+' : ''}${r.changePct}%`}
                    </td>
                    <td className="py-2.5 pr-3">
                      <SignalBadge label={r.displayLabel} signalType={r.signalType} />
                    </td>
                    <td className="py-2.5 pr-3">
                      <ScorePill score={r.score} />
                    </td>
                    <td className="py-2.5 pr-3" title={r.explanation}>{r.displayLabel === 'WAIT' && !r.isDataFresh ? r.explanation?.replace(/_/g, ' ') : r.marketCondition.replace(/_/g, ' ')}</td>
                    <td className="py-2.5 pr-3 font-mono">
                      {r.entryPrice === null ? 'N/A' : `₹${r.entryPrice.toFixed(1)}`} / {r.stopLoss ? `₹${r.stopLoss.toFixed(1)}` : '—'}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-emerald-400">
                      {r.target1 ? `${r.target1.toFixed(0)} / ${r.target2?.toFixed(0)} / ${r.target3?.toFixed(0)}` : '—'}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          r.isDataFresh ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'
                        }`}
                      >
                        {r.isDataFresh ? (r.dataSource === 'LIVE' ? 'AUDITED' : 'DEMO') : 'BLOCKED'}
                      </span>
                      <div className="mt-1"><ScannerQualityLabel row={r} /></div>
                    </td>
                    <td className="py-2.5 font-mono text-[11px] text-slate-400">{r.dataSource}</td>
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
