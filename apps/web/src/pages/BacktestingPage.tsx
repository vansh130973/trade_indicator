import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createChart, ColorType, type UTCTimestamp } from 'lightweight-charts';
import { Play } from 'lucide-react';
import { Card, EmptyState } from '../components/SignalBadge';
import { apiFetch } from '../lib/api';
import { useAppStore } from '../store/useAppStore';

interface BacktestItem {
  id: string;
  name: string;
  symbol: string;
  timeframe: string;
  higherTimeframe: string;
  status?: string;
  dataSource: string;
  createdAt: string;
  coverage?: {
    total_candles?: number;
    warmup_candles?: number;
    evaluation_candles?: number;
    missing_candles_estimate?: number;
  };
  trades: Array<{
    side: string;
    quantity: number;
    entry_price: number;
    exit_price: number;
    net_pnl: number;
    costs: number;
    exit_reason: string;
  }>;
  metrics: {
    total_trades: number;
    win_rate_pct: number;
    net_profit: number;
    profit_factor: number | null;
    profit_factor_defined?: boolean;
    max_drawdown_pct: number;
    sharpe_ratio: number;
    trade_sharpe_ratio?: number;
    annualized_sharpe_ratio?: number;
    return_period_basis?: string | null;
    expectancy?: number;
    total_costs?: number;
    open_positions_at_end?: number;
    equity_curve?: Array<{ timestamp: number; equity: number }>;
    walk_forward_folds?: Array<{
      fold: number;
      in_sample_metrics: { net_profit: number; win_rate_pct: number; max_drawdown_pct: number };
      out_of_sample_metrics: { net_profit: number; win_rate_pct: number; max_drawdown_pct: number };
    }>;
  };
}

export function BacktestingPage() {
  const qc = useQueryClient();
  const { theme } = useAppStore();
  const [symbol, setSymbol] = useState('RELIANCE-EQ');
  const [timeframe, setTimeframe] = useState('M5');
  const [higherTimeframe, setHigherTimeframe] = useState('M15');
  const [startDate, setStartDate] = useState('2026-10-01');
  const [endDate, setEndDate] = useState('2026-11-30');
  const [initialCapital, setInitialCapital] = useState(1_000_000);
  const [commissionPct, setCommissionPct] = useState(0.03);
  const [slippagePct, setSlippagePct] = useState(0.05);
  const [minScore, setMinScore] = useState(65);
  const [strategyId, setStrategyId] = useState('');
  const [useWalkForward, setUseWalkForward] = useState(false);
  const [runAsync, setRunAsync] = useState(false);
  const eqChartRef = useRef<HTMLDivElement | null>(null);

  const strategiesQuery = useQuery({
    queryKey: ['strategies-list'],
    queryFn: () => apiFetch<{ strategies: Array<{ id: string; name: string }> }>('/strategies'),
  });

  const instrumentsQuery = useQuery({
    queryKey: ['instruments-bt'],
    queryFn: () => apiFetch<{ instruments: Array<{ symbol: string; tradingSymbol: string }> }>('/market/instruments'),
  });

  const listQuery = useQuery({
    queryKey: ['backtests-list'],
    queryFn: () => apiFetch<{ backtests: BacktestItem[] }>('/backtests'),
    refetchInterval: (query) =>
      query.state.data?.backtests?.some((b) => b.status === 'RUNNING') ? 2000 : false,
  });

  const runMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ backtest: BacktestItem }>('/backtests', {
        method: 'POST',
        body: JSON.stringify({
          name: `${symbol} ${timeframe}+${higherTimeframe}`,
          symbol,
          strategyId: strategyId || undefined,
          timeframe,
          higherTimeframe,
          startDate: new Date(`${startDate}T00:00:00.000Z`).toISOString(),
          endDate: new Date(`${endDate}T23:59:59.000Z`).toISOString(),
          initialCapital,
          commissionPct,
          slippagePct,
          minScore,
          useWalkForward,
          async: runAsync,
        }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['backtests-list'] });
    },
  });

  const latest = listQuery.data?.backtests[0] ?? null;

  useEffect(() => {
    const el = eqChartRef.current;
    const curve = latest?.metrics.equity_curve;
    if (!el || !curve || curve.length === 0) return;

    const isDark = theme === 'dark';
    const chart = createChart(el, {
      width: el.clientWidth,
      height: 240,
      layout: {
        background: { type: ColorType.Solid, color: isDark ? '#0f172a' : '#ffffff' },
        textColor: isDark ? '#cbd5e1' : '#334155',
      },
      grid: {
        vertLines: { color: isDark ? '#1e293b' : '#f1f5f9' },
        horzLines: { color: isDark ? '#1e293b' : '#f1f5f9' },
      },
    });
    const area = chart.addAreaSeries({
      lineColor: '#10b981',
      topColor: 'rgba(16,185,129,0.3)',
      bottomColor: 'rgba(16,185,129,0.02)',
    });
    area.setData(
      curve.map((pt) => ({
        time: Math.floor(pt.timestamp / 1000) as UTCTimestamp,
        value: pt.equity,
      })),
    );
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [latest, theme]);

  return (
    <div className="space-y-4">
      <Card title="Authoritative Python Event-Driven Backtest & Walk-Forward Validation">
        <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4 lg:grid-cols-5">
          <div>
            <label className="mb-1 block text-slate-500">Instrument</label>
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            >
              {(instrumentsQuery.data?.instruments ?? [{ symbol: 'RELIANCE', tradingSymbol: 'RELIANCE-EQ' }]).map((i) => (
                <option key={i.tradingSymbol} value={i.tradingSymbol}>
                  {i.symbol} ({i.tradingSymbol})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-slate-500">Strategy</label>
            <select
              value={strategyId}
              onChange={(e) => setStrategyId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">Default Universal v1.3</option>
              {(strategiesQuery.data?.strategies ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-slate-500">Chart TF</label>
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            >
              {['M1', 'M5', 'M15', 'M30', 'H1', 'D1'].map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-slate-500">Higher TF</label>
            <select
              value={higherTimeframe}
              onChange={(e) => setHigherTimeframe(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            >
              {['M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1'].map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-slate-500">Min Score (40-95)</label>
            <input
              type="number"
              min={40}
              max={95}
              value={minScore}
              onChange={(e) => setMinScore(Number(e.target.value) || 65)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-500">Start Date</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-500">End Date</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-500">Capital (₹)</label>
            <input
              type="number"
              min={10000}
              value={initialCapital}
              onChange={(e) => setInitialCapital(Number(e.target.value) || 1_000_000)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-500">Comm % / Slip %</label>
            <div className="flex gap-1.5">
              <input
                type="number"
                step="0.01"
                value={commissionPct}
                onChange={(e) => setCommissionPct(Number(e.target.value) || 0)}
                className="w-1/2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="number"
                step="0.01"
                value={slippagePct}
                onChange={(e) => setSlippagePct(Number(e.target.value) || 0)}
                className="w-1/2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>
          <div className="flex flex-col justify-end gap-2">
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={useWalkForward}
                  onChange={(e) => setUseWalkForward(e.target.checked)}
                />
                Walk-Forward
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={runAsync}
                  onChange={(e) => setRunAsync(e.target.checked)}
                />
                Async Job
              </label>
            </div>
            <button
              type="button"
              onClick={() => runMutation.mutate()}
              disabled={runMutation.isPending}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {runMutation.isPending ? 'Running...' : useWalkForward ? 'Run Walk-Forward' : 'Execute Backtest'}
            </button>
          </div>
        </div>
        {runMutation.isError && (
          <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-300">
            {(runMutation.error as Error).message}
          </div>
        )}
      </Card>

      {latest ? (
        <>
          {latest.status === 'RUNNING' && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
              Backtest job {latest.name} is running in the background worker...
            </div>
          )}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-6">
            <Card title="Net Profit">
              <div className={`font-mono text-lg font-bold ${(latest.metrics.net_profit ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                ₹{(latest.metrics.net_profit ?? 0).toLocaleString('en-IN')}
              </div>
              <div className="mt-1 text-[10px] text-slate-500">
                {latest.dataSource}
                {latest.coverage?.evaluation_candles ? ` • ${latest.coverage.evaluation_candles} bars` : ''}
              </div>
            </Card>
            <Card title="Total Trades">
              <div className="font-mono text-lg font-bold">{latest.metrics.total_trades ?? 0}</div>
            </Card>
            <Card title="Win Rate">
              <div className="font-mono text-lg font-bold">{latest.metrics.win_rate_pct ?? 0}%</div>
            </Card>
            <Card title="Profit Factor">
              <div className="font-mono text-lg font-bold">
                {latest.metrics.profit_factor === null || latest.metrics.profit_factor_defined === false
                  ? 'N/A (No Losses)'
                  : latest.metrics.profit_factor}
              </div>
            </Card>
            <Card title="Max Drawdown">
              <div className="font-mono text-lg font-bold text-rose-400">{latest.metrics.max_drawdown_pct ?? 0}%</div>
            </Card>
            <Card title="Sharpe / Costs">
              <div className="font-mono text-sm font-bold">
                {latest.metrics.trade_sharpe_ratio ?? latest.metrics.sharpe_ratio ?? 0}
                {latest.metrics.annualized_sharpe_ratio !== undefined
                  ? ` (Ann ${latest.metrics.annualized_sharpe_ratio})`
                  : ''}
              </div>
              <div className="mt-1 font-mono text-[10px] text-slate-400">
                Costs ₹{(latest.metrics.total_costs ?? 0).toLocaleString('en-IN')}
              </div>
            </Card>
          </div>

          {latest.metrics.walk_forward_folds && latest.metrics.walk_forward_folds.length > 0 && (
            <Card title="Walk-Forward Validation Folds (In-Sample vs Out-of-Sample)">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                      <th className="py-2">Fold</th>
                      <th className="py-2">IS Net Profit</th>
                      <th className="py-2">IS Win Rate</th>
                      <th className="py-2">OOS Net Profit</th>
                      <th className="py-2">OOS Win Rate</th>
                      <th className="py-2">OOS Max DD</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 font-mono dark:divide-slate-800">
                    {latest.metrics.walk_forward_folds.map((f) => (
                      <tr key={f.fold}>
                        <td className="py-2">Fold {f.fold}</td>
                        <td className="py-2">₹{f.in_sample_metrics.net_profit}</td>
                        <td className="py-2">{f.in_sample_metrics.win_rate_pct}%</td>
                        <td className="py-2">₹{f.out_of_sample_metrics.net_profit}</td>
                        <td className="py-2">{f.out_of_sample_metrics.win_rate_pct}%</td>
                        <td className="py-2 text-rose-400">{f.out_of_sample_metrics.max_drawdown_pct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          <Card title="Mark-to-Market Equity Curve">
            <div ref={eqChartRef} className="w-full" />
          </Card>

          <Card title="Simulated Trade History">
            {latest.trades.length === 0 ? (
              <p className="text-xs text-slate-500">No trades qualified under current thresholds.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                      <th className="py-2">Side</th>
                      <th className="py-2">Qty</th>
                      <th className="py-2">Entry</th>
                      <th className="py-2">Exit</th>
                      <th className="py-2">Costs</th>
                      <th className="py-2">Net P&amp;L</th>
                      <th className="py-2">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 font-mono dark:divide-slate-800">
                    {latest.trades.map((t, idx) => (
                      <tr key={idx}>
                        <td className="py-2">{t.side}</td>
                        <td className="py-2">{t.quantity}</td>
                        <td className="py-2">₹{t.entry_price}</td>
                        <td className="py-2">₹{t.exit_price}</td>
                        <td className="py-2">₹{t.costs}</td>
                        <td className={`py-2 ${t.net_pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>₹{t.net_pnl}</td>
                        <td className="py-2 font-sans text-slate-400">{t.exit_reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      ) : (
        <EmptyState title="No backtest runs yet" subtitle="Configure instrument, dates, and fees above to run an authoritative Python backtest." />
      )}
    </div>
  );
}
