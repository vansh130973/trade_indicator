import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { createChart, ColorType, type UTCTimestamp } from 'lightweight-charts';
import { Card, ScorePill, SignalBadge, SkeletonCard } from '../components/SignalBadge';
import { apiFetch } from '../lib/api';
import { useAppStore } from '../store/useAppStore';

interface CandleApi {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface IndicatorApi {
  timestamp: number;
  ema9: number | null;
  ema21: number | null;
  ema50: number | null;
  supertrendValue: number | null;
}

interface SignalApi {
  signalType: string;
  displayLabel: string;
  candleTimestamp: number;
  entryPrice: number;
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  target3: number | null;
  selectedScore: number;
  scoreClassification: string;
  marketCondition: string;
  riskRewardRatio: number | null;
  explanation: string;
  confirmations: Array<{ component: string; weight: number; bullishPts: number; bearishPts: number; reason: string }>;
}

const TIMEFRAMES = ['M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1'];

export function ChartPage() {
  const { theme, selectedSymbol, setSelectedSymbol, selectedTimeframe, setSelectedTimeframe } = useAppStore();
  const [showEmas, setShowEmas] = useState(true);
  const [showSupertrend, setShowSupertrend] = useState(true);
  const chartContainerRef = useRef<HTMLDivElement | null>(null);

  const instrumentsQuery = useQuery({
    queryKey: ['instruments-list'],
    queryFn: () => apiFetch<{ instruments: Array<{ symbol: string; tradingSymbol: string }> }>('/market/instruments'),
  });

  const chartQuery = useQuery({
    queryKey: ['chart-candles', selectedSymbol, selectedTimeframe],
    queryFn: () =>
      apiFetch<{
        dataSource: string;
        higherTimeframe: string;
        candles: CandleApi[];
        indicators: IndicatorApi[];
        signals: SignalApi[];
        latestEvaluation: SignalApi | null;
        qualityReason?: string | null;
      }>(`/market/candles?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${selectedTimeframe}`),
  });

  useEffect(() => {
    const el = chartContainerRef.current;
    const data = chartQuery.data;
    if (!el || !data || data.candles.length === 0) return;

    const isDark = theme === 'dark';
    const chart = createChart(el, {
      width: el.clientWidth,
      height: 460,
      layout: {
        background: { type: ColorType.Solid, color: isDark ? '#0f172a' : '#ffffff' },
        textColor: isDark ? '#cbd5e1' : '#334155',
      },
      grid: {
        vertLines: { color: isDark ? '#1e293b' : '#f1f5f9' },
        horzLines: { color: isDark ? '#1e293b' : '#f1f5f9' },
      },
      timeScale: { timeVisible: true, secondsVisible: false },
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#10b981',
      downColor: '#ef4444',
      borderVisible: false,
      wickUpColor: '#10b981',
      wickDownColor: '#ef4444',
    });

    candleSeries.setData(
      data.candles.map((c) => ({
        time: Math.floor(c.timestamp / 1000) as UTCTimestamp,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      })),
    );

    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volumeSeries.setData(
      data.candles.map((c) => ({
        time: Math.floor(c.timestamp / 1000) as UTCTimestamp,
        value: c.volume,
        color: c.close >= c.open ? 'rgba(16,185,129,0.28)' : 'rgba(239,68,68,0.28)',
      })),
    );

    if (showEmas) {
      const ema9Series = chart.addLineSeries({ color: '#38bdf8', lineWidth: 1, title: 'EMA 9' });
      const ema21Series = chart.addLineSeries({ color: '#f59e0b', lineWidth: 1, title: 'EMA 21' });
      const ema50Series = chart.addLineSeries({ color: '#a855f7', lineWidth: 2, title: 'EMA 50' });
      ema9Series.setData(
        data.indicators
          .filter((d) => d.ema9 !== null)
          .map((d) => ({ time: Math.floor(d.timestamp / 1000) as UTCTimestamp, value: d.ema9! })),
      );
      ema21Series.setData(
        data.indicators
          .filter((d) => d.ema21 !== null)
          .map((d) => ({ time: Math.floor(d.timestamp / 1000) as UTCTimestamp, value: d.ema21! })),
      );
      ema50Series.setData(
        data.indicators
          .filter((d) => d.ema50 !== null)
          .map((d) => ({ time: Math.floor(d.timestamp / 1000) as UTCTimestamp, value: d.ema50! })),
      );
    }

    if (showSupertrend) {
      const stSeries = chart.addLineSeries({ color: '#ec4899', lineWidth: 1, title: 'Supertrend' });
      stSeries.setData(
        data.indicators
          .filter((d) => d.supertrendValue !== null)
          .map((d) => ({ time: Math.floor(d.timestamp / 1000) as UTCTimestamp, value: d.supertrendValue! })),
      );
    }

    // Signal markers
    candleSeries.setMarkers(
      data.signals.map((s) => ({
        time: Math.floor(s.candleTimestamp / 1000) as UTCTimestamp,
        position: s.displayLabel === 'BUY' ? 'belowBar' : 'aboveBar',
        color: s.displayLabel === 'BUY' ? '#10b981' : s.displayLabel === 'SELL' ? '#ef4444' : '#f59e0b',
        shape: s.displayLabel === 'BUY' ? 'arrowUp' : s.displayLabel === 'SELL' ? 'arrowDown' : 'circle',
        text: `${s.displayLabel} (${s.selectedScore})`,
      })),
    );

    const latest = data.latestEvaluation;
    if (latest && latest.stopLoss) {
      candleSeries.createPriceLine({ price: latest.entryPrice, color: '#94a3b8', lineWidth: 1, lineStyle: 2, title: 'Entry' });
      candleSeries.createPriceLine({ price: latest.stopLoss, color: '#ef4444', lineWidth: 1, lineStyle: 2, title: 'SL' });
      if (latest.target1) candleSeries.createPriceLine({ price: latest.target1, color: '#10b981', lineWidth: 1, lineStyle: 2, title: 'T1' });
      if (latest.target2) candleSeries.createPriceLine({ price: latest.target2, color: '#10b981', lineWidth: 1, lineStyle: 2, title: 'T2' });
      if (latest.target3) candleSeries.createPriceLine({ price: latest.target3, color: '#10b981', lineWidth: 1, lineStyle: 2, title: 'T3' });
    }

    chart.timeScale().fitContent();

    const handleResize = () => {
      if (chartContainerRef.current) chart.applyOptions({ width: chartContainerRef.current.clientWidth });
    };
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      chart.remove();
    };
  }, [chartQuery.data, theme, showEmas, showSupertrend]);

  const latest = chartQuery.data?.latestEvaluation;

  return (
    <div className="space-y-4">
      <div className="terminal-card flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedSymbol}
            onChange={(e) => setSelectedSymbol(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950"
          >
            {(instrumentsQuery.data?.instruments ?? []).map((inst) => (
              <option key={inst.tradingSymbol} value={inst.tradingSymbol}>
                {inst.symbol} ({inst.tradingSymbol})
              </option>
            ))}
          </select>

          <div className="flex flex-wrap gap-1">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setSelectedTimeframe(tf)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                  selectedTimeframe === tf
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={showEmas} onChange={(e) => setShowEmas(e.target.checked)} />
            EMAs
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={showSupertrend} onChange={(e) => setShowSupertrend(e.target.checked)} />
            Supertrend
          </label>
          <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
            HTF: {chartQuery.data?.higherTimeframe ?? 'M15'}
          </span>
        </div>
      </div>

      {chartQuery.isLoading ? (
        <SkeletonCard rows={8} />
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-4">
          <div className="terminal-card xl:col-span-3">
            <div ref={chartContainerRef} className="w-full" />
          </div>

          <Card title="Signal & MTF Explanation">
            {chartQuery.data?.dataSource === 'LIVE' && <p className="mb-2 text-xs text-amber-500">Read-only snapshot. Not an active trade alert.</p>}
            {latest ? (
              <div className="space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <SignalBadge label={latest.displayLabel} signalType={latest.signalType} />
                  <ScorePill score={latest.selectedScore} />
                </div>
                <p className="text-slate-500 dark:text-slate-400">{latest.explanation}</p>
                <div className="space-y-1 border-t border-slate-200 pt-2 dark:border-slate-800">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Condition</span>
                    <span>{latest.marketCondition}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Entry</span>
                    <span className="font-mono">₹{latest.entryPrice.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Stop-Loss</span>
                    <span className="font-mono text-rose-400">{latest.stopLoss ? `₹${latest.stopLoss.toFixed(2)}` : '—'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Targets (1/2/3)</span>
                    <span className="font-mono text-emerald-400">
                      {latest.target1 ? `${latest.target1.toFixed(0)} / ${latest.target2?.toFixed(0)} / ${latest.target3?.toFixed(0)}` : '—'}
                    </span>
                  </div>
                </div>
                <div className="space-y-1.5 border-t border-slate-200 pt-2 dark:border-slate-800">
                  <div className="font-semibold">Confirmations</div>
                  {latest.confirmations.map((c) => (
                    <div key={c.component} className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400">{c.component}</span>
                      <span className="font-mono">
                        +{Math.max(c.bullishPts, c.bearishPts)}/{c.weight}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">{chartQuery.data?.qualityReason ? `WAIT: ${chartQuery.data.qualityReason.replace(/_/g, ' ')}` : 'No signal evaluation available.'}</p>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
