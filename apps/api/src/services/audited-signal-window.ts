import type { AngelOneSmartApiAdapter } from '@tradepulse/broker-adapters';
import { HistoricalCandleCache, assessLiveSignalSafety, planLiveSignalWindow, recoverIntradayCandleCoverage } from '@tradepulse/market-data';
import type { Candle, InstrumentSpec, Timeframe } from '@tradepulse/shared';

const caches = new WeakMap<AngelOneSmartApiAdapter, HistoricalCandleCache>();

/** Read-only preview. Cache belongs to the authenticated adapter instance; no account secret in a key. */
export async function loadAuditedSignalWindow(adapter: AngelOneSmartApiAdapter | null, instrument: InstrumentSpec,
  timeframe: Timeframe, holidays: string[], count: number): Promise<{ candles: Candle[]; reason: string | null }> {
  if (!adapter?.getHealth().connected || !instrument.instrumentToken) return { candles: [], reason: 'BROKER_UNAVAILABLE' };
  const token = instrument.instrumentToken;
  try {
    const window = planLiveSignalWindow(timeframe, Date.now(), { exchangeCode: instrument.exchangeCode, timezone: instrument.timezone, holidays }, instrument.hasVolume, count);
    if (process.env.DEBUG_HISTORICAL_WINDOW === '1') {
      console.log('Historical window request:', {
        symbol: instrument.tradingSymbol,
        exchange: instrument.exchangeCode,
        timeframe,
        requiredCandles: count,
        from: new Date(window.fromUtcMs).toISOString(),
        to: new Date(window.toUtcMs).toISOString()
      });
    }
    let cache = caches.get(adapter);
    if (!cache) { cache = new HistoricalCandleCache(); caches.set(adapter, cache); }
    const fetchWindow = ({ fromUtcMs, toUtcMs }: { fromUtcMs: number; toUtcMs: number }) => adapter.getHistoricalCandles({
      exchange: instrument.exchangeCode, symbolToken: token, tradingSymbol: instrument.tradingSymbol, timeframe, fromUtcMs, toUtcMs,
    });
    const result = await cache.get({ feedScope: 'ANGEL_ONE', instrumentToken: token, timeframe, coverage: window }, async () => {
      const initial = await fetchWindow(window);
      const recovered = await recoverIntradayCandleCoverage(initial, timeframe, window, fetchWindow, 1);
      return recovered.candles;
    });
    const safety = assessLiveSignalSafety(result.candles, timeframe, window, Date.now(), count);
    return { candles: result.candles, reason: result.audit.complete && safety.ready ? null : safety.reason === 'READY' ? 'INCOMPLETE_CANDLES' : safety.reason };
  } catch (error) {
    if (process.env.DEBUG_HISTORICAL_WINDOW === '1') {
      const e = error as {
        name?: string;
        code?: string;
        httpStatus?: number;
        retryable?: boolean;
      } | null;

      console.error('Historical window diagnostic:', {
        name: error instanceof Error ? error.name : 'UnknownError',
        code: e?.code,
        httpStatus: e?.httpStatus,
        retryable: e?.retryable
      });
    }
    return {
      candles: [],
      reason: 'HISTORICAL_WINDOW_UNAVAILABLE'
    };
  }
}
