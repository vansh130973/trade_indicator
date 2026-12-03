import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, EmptyState } from '../components/SignalBadge';
import { apiFetch } from '../lib/api';

interface PaperAccount {
  initialCapital: number;
  cashBalance: number;
  reservedCapital: number;
  usedMargin: number;
  openExposure: number;
  positionMarketValue: number;
  totalCosts: number;
  realizedPnl: number;
  unrealizedPnl: number;
  dailyRealizedPnl: number;
  tradesToday: number;
  consecutiveLosses: number;
  equity: number;
}

export function PaperTradingPage() {
  const qc = useQueryClient();
  const [symbol, setSymbol] = useState('RELIANCE-EQ');
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const [quantity, setQuantity] = useState(10);
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [limitPrice, setLimitPrice] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [targetPrice, setTargetPrice] = useState('');

  const instrumentsQuery = useQuery({
    queryKey: ['instruments-paper'],
    queryFn: () =>
      apiFetch<{ instruments: Array<{ symbol: string; tradingSymbol: string; lotSize: number; tickSize?: number }> }>(
        '/market/instruments',
      ),
  });

  const accountQuery = useQuery({
    queryKey: ['paper-account'],
    queryFn: () => apiFetch<{ account: PaperAccount }>('/paper/account'),
  });

  const positionsQuery = useQuery({
    queryKey: ['paper-positions'],
    queryFn: () =>
      apiFetch<{
        positions: Array<{
          id: string;
          symbol: string;
          tradingSymbol: string;
          side: 'BUY' | 'SELL';
          quantity: number;
          avgEntryPrice: number;
          reservedCapital: number;
          unrealizedPnl: number;
          stopLoss: number | null;
          targetPrice: number | null;
        }>;
      }>('/paper/positions'),
  });

  const tradesQuery = useQuery({
    queryKey: ['paper-trades'],
    queryFn: () =>
      apiFetch<{
        trades: Array<{
          id: string;
          symbol: string;
          side: string;
          quantity: number;
          entryPrice: number;
          exitPrice: number;
          costs: number;
          netPnl: number;
          exitReason: string;
        }>;
      }>('/paper/trades'),
  });

  const orderMutation = useMutation({
    mutationFn: (payload: {
      symbol: string;
      side: 'BUY' | 'SELL';
      quantity: number;
      orderType: 'MARKET' | 'LIMIT';
      limitPrice?: number;
      stopLoss?: number;
      targetPrice?: number;
      idempotencyKey?: string;
      notes?: string;
    }) => apiFetch('/paper/orders', { method: 'POST', body: JSON.stringify(payload) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['paper-account'] });
      void qc.invalidateQueries({ queryKey: ['paper-positions'] });
      void qc.invalidateQueries({ queryKey: ['paper-trades'] });
    },
  });

  const submitOrder = (e: FormEvent) => {
    e.preventDefault();
    orderMutation.mutate({
      symbol,
      side,
      quantity,
      orderType,
      limitPrice: orderType === 'LIMIT' && limitPrice ? Number(limitPrice) : undefined,
      stopLoss: stopLoss ? Number(stopLoss) : undefined,
      targetPrice: targetPrice ? Number(targetPrice) : undefined,
      idempotencyKey: `ui_${symbol}_${side}_${quantity}_${Date.now()}`,
    });
  };

  const acc = accountQuery.data?.account;
  const selectedInst = instrumentsQuery.data?.instruments.find((i) => i.tradingSymbol === symbol);
  const tickStep = String(selectedInst?.tickSize ?? 0.05);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        <Card title="Available Cash">
          <div className="font-mono text-base font-bold">₹{(acc?.cashBalance ?? 1_000_000).toLocaleString('en-IN')}</div>
        </Card>
        <Card title="Reserved / Margin">
          <div className="font-mono text-base font-bold text-amber-400">
            ₹{(acc?.reservedCapital ?? 0).toLocaleString('en-IN')}
          </div>
          <div className="mt-1 text-[10px] text-slate-500">Exposure ₹{(acc?.openExposure ?? 0).toLocaleString('en-IN')}</div>
        </Card>
        <Card title="Unrealized P&L">
          <div className={`font-mono text-base font-bold ${(acc?.unrealizedPnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            ₹{(acc?.unrealizedPnl ?? 0).toLocaleString('en-IN')}
          </div>
        </Card>
        <Card title="Realized P&L">
          <div className={`font-mono text-base font-bold ${(acc?.realizedPnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            ₹{(acc?.realizedPnl ?? 0).toLocaleString('en-IN')}
          </div>
          <div className="mt-1 text-[10px] text-slate-500">Daily: ₹{(acc?.dailyRealizedPnl ?? 0).toLocaleString('en-IN')}</div>
        </Card>
        <Card title="Simulated Equity">
          <div className="font-mono text-base font-bold">₹{(acc?.equity ?? 1_000_000).toLocaleString('en-IN')}</div>
          <div className="mt-1 text-[10px] text-slate-500">Costs: ₹{(acc?.totalCosts ?? 0).toLocaleString('en-IN')}</div>
        </Card>
        <Card title="Session Guard">
          <div className="font-mono text-sm font-bold">{acc?.tradesToday ?? 0} Trades</div>
          <div className="mt-1 text-[10px] text-slate-500">Consec Loss: {acc?.consecutiveLosses ?? 0}</div>
        </Card>
      </div>

      <Card title="Simulate Paper Order (Server-Validated Market Fill)">
        <form onSubmit={submitOrder} className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4 lg:grid-cols-7">
          <select
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
          >
            {(instrumentsQuery.data?.instruments ?? [{ symbol: 'RELIANCE', tradingSymbol: 'RELIANCE-EQ', lotSize: 1 }]).map((i) => (
              <option key={i.tradingSymbol} value={i.tradingSymbol}>
                {i.symbol} (Lot {i.lotSize})
              </option>
            ))}
          </select>
          <select
            value={side}
            onChange={(e) => setSide(e.target.value as 'BUY' | 'SELL')}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="BUY">BUY</option>
            <option value="SELL">SELL</option>
          </select>
          <input
            type="number"
            min={1}
            required
            value={quantity}
            onChange={(e) => setQuantity(Number(e.target.value) || 1)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            placeholder="Quantity"
          />
          <select
            value={orderType}
            onChange={(e) => setOrderType(e.target.value as 'MARKET' | 'LIMIT')}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="MARKET">MARKET (Auto Quote)</option>
            <option value="LIMIT">LIMIT</option>
          </select>
          {orderType === 'LIMIT' ? (
            <input
              type="number"
              step={tickStep}
              required
              value={limitPrice}
              onChange={(e) => setLimitPrice(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
              placeholder="Limit Price"
            />
          ) : (
            <input
              type="number"
              step={tickStep}
              value={stopLoss}
              onChange={(e) => setStopLoss(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
              placeholder="Stop Loss (opt)"
            />
          )}
          <input
            type="number"
            step={tickStep}
            value={targetPrice}
            onChange={(e) => setTargetPrice(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            placeholder="Target (opt)"
          />
          <button
            type="submit"
            disabled={orderMutation.isPending}
            className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {orderMutation.isPending ? 'Submitting...' : 'Submit Paper Order'}
          </button>
        </form>
        <p className="mt-2 text-[11px] text-slate-500">
          Prices must align to instrument tick size ({tickStep}). Simulated fill includes 0.05% adverse slippage before limit validation.
        </p>
        {orderMutation.isError && (
          <p className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-xs text-rose-300">
            {(orderMutation.error as Error).message}
          </p>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Open Paper Positions">
          {(positionsQuery.data?.positions ?? []).length === 0 ? (
            <EmptyState title="No open positions" subtitle="Place a simulated paper order above to track virtual positions." />
          ) : (
            <div className="space-y-2 text-xs">
              {positionsQuery.data!.positions.map((pos) => (
                <div key={pos.id} className="flex items-center justify-between rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <div>
                    <div className="font-semibold">
                      {pos.symbol} ({pos.side} × {pos.quantity})
                    </div>
                    <div className="font-mono text-slate-400">
                      Entry ₹{pos.avgEntryPrice} • Reserved ₹{pos.reservedCapital} •{' '}
                      <span className={pos.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        U-PnL ₹{pos.unrealizedPnl}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      orderMutation.mutate({
                        symbol: pos.tradingSymbol,
                        side: pos.side === 'BUY' ? 'SELL' : 'BUY',
                        quantity: pos.quantity,
                        orderType: 'MARKET',
                        notes: 'MANUAL_PAPER_CLOSE',
                      })
                    }
                    className="rounded-lg border border-amber-500/40 px-2.5 py-1 text-amber-400 hover:bg-amber-500/10"
                  >
                    Close Position
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title="Closed Paper Trades & Journal">
          {(tradesQuery.data?.trades ?? []).length === 0 ? (
            <EmptyState title="No closed paper trades" subtitle="Closed simulated positions appear here with net P&L after costs." />
          ) : (
            <div className="space-y-2 text-xs font-mono">
              {tradesQuery.data!.trades.map((t) => (
                <div key={t.id} className="flex items-center justify-between rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <div>
                    <div className="font-sans font-semibold">{t.symbol} ({t.side} × {t.quantity})</div>
                    <div className="text-slate-400">
                      ₹{t.entryPrice} → ₹{t.exitPrice} (Costs ₹{t.costs})
                    </div>
                  </div>
                  <div className={t.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>₹{t.netPnl}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
