import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, EmptyState, ScorePill, SignalBadge, SkeletonCard } from '../components/SignalBadge';
import { apiFetch } from '../lib/api';

interface SignalRecord {
  id: string;
  symbol: string;
  tradingSymbol: string;
  signalType: string;
  displayLabel: string;
  timeframe: string;
  higherTimeframe: string;
  selectedScore: number;
  bullishScore: number;
  bearishScore: number;
  scoreClassification: string;
  marketCondition: string;
  entryPrice: number;
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  target3: number | null;
  riskRewardRatio: number | null;
  strategyVersion: string;
  dataSource: string;
  detectedAt: number;
  explanation: string;
  confirmations: Array<{ component: string; weight: number; bullishPts: number; bearishPts: number; reason: string }>;
}

export function SignalDetailsPage() {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const signalsQuery = useQuery({
    queryKey: ['signals-history'],
    queryFn: () => apiFetch<{ signals: SignalRecord[] }>('/signals'),
  });

  const list = signalsQuery.data?.signals ?? [];
  const active = list.find((s) => s.id === selectedId) ?? list[0] ?? null;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <Card title="Confirmed Signal Log">
        {signalsQuery.isLoading ? (
          <SkeletonCard rows={5} />
        ) : list.length === 0 ? (
          <EmptyState title="No recorded signals yet" subtitle="Run the Market Scanner or ingest a TradingView webhook." />
        ) : (
          <div className="space-y-2 max-h-[560px] overflow-y-auto pr-1">
            {list.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelectedId(s.id)}
                className={`w-full rounded-lg border p-3 text-left text-xs transition ${
                  active?.id === s.id
                    ? 'border-emerald-500/60 bg-emerald-500/10'
                    : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{s.symbol}</span>
                  <SignalBadge label={s.displayLabel} signalType={s.signalType} />
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400">
                  <span>
                    {s.timeframe} • {s.strategyVersion}
                  </span>
                  <ScorePill score={s.selectedScore} />
                </div>
              </button>
            ))}
          </div>
        )}
      </Card>

      <div className="lg:col-span-2">
        {active ? (
          <Card title={`${active.symbol} – ${active.displayLabel} (${active.signalType})`}>
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg bg-slate-100 p-3 dark:bg-slate-950">
                  <div className="text-slate-500">Entry</div>
                  <div className="mt-1 font-mono text-sm font-bold">₹{active.entryPrice.toFixed(2)}</div>
                </div>
                <div className="rounded-lg bg-slate-100 p-3 dark:bg-slate-950">
                  <div className="text-slate-500">Stop-Loss</div>
                  <div className="mt-1 font-mono text-sm font-bold text-rose-400">
                    {active.stopLoss ? `₹${active.stopLoss.toFixed(2)}` : '—'}
                  </div>
                </div>
                <div className="rounded-lg bg-slate-100 p-3 dark:bg-slate-950">
                  <div className="text-slate-500">Target 2 (2R)</div>
                  <div className="mt-1 font-mono text-sm font-bold text-emerald-400">
                    {active.target2 ? `₹${active.target2.toFixed(2)}` : '—'}
                  </div>
                </div>
                <div className="rounded-lg bg-slate-100 p-3 dark:bg-slate-950">
                  <div className="text-slate-500">Confirmation Score</div>
                  <div className="mt-1 font-mono text-sm font-bold">{active.selectedScore}/100</div>
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                <div className="font-semibold">Trigger Explanation</div>
                <p className="mt-1 text-slate-500 dark:text-slate-400">{active.explanation}</p>
                <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-slate-400">
                  <span>Strategy: {active.strategyVersion}</span>
                  <span>Source: {active.dataSource}</span>
                  <span>Detected UTC: {new Date(active.detectedAt).toISOString()}</span>
                </div>
              </div>

              <div>
                <h3 className="mb-2 font-semibold">Technical Confirmation Breakdown</h3>
                <div className="space-y-2">
                  {active.confirmations.map((c) => {
                    const pts = Math.max(c.bullishPts, c.bearishPts);
                    const pct = Math.min(100, Math.round((pts / Math.max(1, c.weight)) * 100));
                    return (
                      <div key={c.component} className="rounded-lg border border-slate-200 p-2.5 dark:border-slate-800">
                        <div className="flex justify-between">
                          <span className="font-medium">{c.component}</span>
                          <span className="font-mono">
                            {pts}/{c.weight} pts
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800">
                          <div className="h-1.5 rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="mt-1 text-[11px] text-slate-400">{c.reason}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </Card>
        ) : (
          <EmptyState title="Select a signal" subtitle="Choose a signal on the left to inspect its full risk & confirmation breakdown." />
        )}
      </div>
    </div>
  );
}
