import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, SkeletonCard } from '../components/SignalBadge';
import { apiFetch } from '../lib/api';

interface StrikeRow {
  strikePrice: number;
  lotSize: number;
  ce: { tradingSymbol: string; ltp: number; oi: number; changeInOi: number; delta: number; theta: number; greeksSource: string };
  pe: { tradingSymbol: string; ltp: number; oi: number; changeInOi: number; delta: number; theta: number; greeksSource: string };
}

export function OptionsPage() {
  const [underlying, setUnderlying] = useState<'NIFTY' | 'BANKNIFTY'>('NIFTY');
  const [bias, setBias] = useState<'BULLISH' | 'BEARISH' | 'NEUTRAL'>('BULLISH');

  const chainQuery = useQuery({
    queryKey: ['options-chain', underlying],
    queryFn: () =>
      apiFetch<{
        underlying: string;
        expiryDate: string;
        spotPrice: number;
        dataSource: string;
        greeksSource: string;
        pcr: { oiPcr: number | null; interpretation: string };
        strikes: StrikeRow[];
      }>(`/options/chain?underlying=${underlying}`),
  });

  const analyticsQuery = useQuery({
    queryKey: ['options-analytics', underlying, bias],
    queryFn: () =>
      apiFetch<{
        evaluations: Array<{
          action: string;
          tradingSymbol: string;
          greeksSource: string;
          spreadPct: number;
          requiredCapital: number;
          liquidityPassed: boolean;
          reasons: string[];
          greeks: { delta: number; gamma: number; theta: number; vega: number; ivPct: number };
        }>;
      }>(`/options/analytics?underlying=${underlying}&bias=${bias}`),
  });

  return (
    <div className="space-y-4">
      <div className="terminal-card flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-3">
          <select
            value={underlying}
            onChange={(e) => setUnderlying(e.target.value as 'NIFTY' | 'BANKNIFTY')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="NIFTY">NIFTY</option>
            <option value="BANKNIFTY">BANKNIFTY</option>
          </select>
          <select
            value={bias}
            onChange={(e) => setBias(e.target.value as 'BULLISH' | 'BEARISH' | 'NEUTRAL')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="BULLISH">Index Bias: Bullish</option>
            <option value="BEARISH">Index Bias: Bearish</option>
            <option value="NEUTRAL">Index Bias: Neutral</option>
          </select>
        </div>

        <div className="flex items-center gap-4">
          <span>Spot: ₹{chainQuery.data?.spotPrice.toLocaleString('en-IN') ?? '—'}</span>
          <span>PCR (OI): {chainQuery.data?.pcr.oiPcr ?? '—'}</span>
          <span className="rounded bg-amber-500/15 px-2 py-0.5 text-amber-300">
            Greeks: {chainQuery.data?.greeksSource ?? 'ESTIMATED_BS'} • Naked Selling Disabled
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {(analyticsQuery.data?.evaluations ?? []).map((ev) => (
          <Card key={ev.tradingSymbol} title={`${ev.tradingSymbol} — ${ev.action}`}>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Required 1-Lot Capital</span>
                <span className="font-mono font-semibold">₹{ev.requiredCapital.toLocaleString('en-IN')}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Bid-Ask Spread / Liquidity</span>
                <span className={ev.liquidityPassed ? 'text-emerald-400' : 'text-rose-400'}>
                  {ev.spreadPct}% ({ev.liquidityPassed ? 'Passed' : 'Blocked'})
                </span>
              </div>
              <div className="flex justify-between font-mono text-[11px] text-slate-400">
                <span>Δ {ev.greeks.delta}</span>
                <span>Γ {ev.greeks.gamma}</span>
                <span>Θ {ev.greeks.theta}</span>
                <span>Vega {ev.greeks.vega}</span>
                <span>IV {ev.greeks.ivPct}%</span>
              </div>
              <p className="text-slate-400">{ev.reasons.join(' ')}</p>
            </div>
          </Card>
        ))}
      </div>

      <Card title={`Option Chain (${underlying} • Expiry ${chainQuery.data?.expiryDate ?? '—'})`}>
        {chainQuery.isLoading ? (
          <SkeletonCard rows={6} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-center text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                  <th className="py-2">CE OI</th>
                  <th className="py-2">CE Δ</th>
                  <th className="py-2">CE LTP</th>
                  <th className="py-2 bg-slate-100 dark:bg-slate-800/60">STRIKE</th>
                  <th className="py-2">PE LTP</th>
                  <th className="py-2">PE Δ</th>
                  <th className="py-2">PE OI</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono">
                {(chainQuery.data?.strikes ?? []).map((row) => (
                  <tr key={row.strikePrice} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2 text-emerald-400">{row.ce.oi.toLocaleString('en-IN')}</td>
                    <td className="py-2 text-slate-400">{row.ce.delta}</td>
                    <td className="py-2 font-semibold">₹{row.ce.ltp.toFixed(2)}</td>
                    <td className="py-2 bg-slate-100 font-bold dark:bg-slate-800/60">{row.strikePrice}</td>
                    <td className="py-2 font-semibold">₹{row.pe.ltp.toFixed(2)}</td>
                    <td className="py-2 text-slate-400">{row.pe.delta}</td>
                    <td className="py-2 text-rose-400">{row.pe.oi.toLocaleString('en-IN')}</td>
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
