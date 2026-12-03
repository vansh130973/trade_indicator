import { TIMEFRAME_MS, type Candle, type Timeframe } from '@tradepulse/shared';
import { auditIntradayCandleCoverage, validatedCandleClose, type CandleCalendarOptions } from './candles.js';
import { checkExchangeSession } from './sessions.js';

export type LiveSignalWindow = CandleCalendarOptions & { fromUtcMs: number; toUtcMs: number; requireVolume: boolean };
export type LiveSignalSafety = { ready: boolean; reason: string; expected: number; valid: number };
const fail = (reason: string, expected = 0, valid = 0): LiveSignalSafety => ({ ready: false, reason, expected, valid });

/** Plan a fixed window of completed regular-session bars, independent of returned broker data. */
export function planLiveSignalWindow(timeframe: Timeframe, nowMs: number, calendar: CandleCalendarOptions,
  requireVolume: boolean, minBars = 200): LiveSignalWindow {
  if (!Number.isSafeInteger(minBars) || minBars < 1 || minBars > 1000 || !Number.isSafeInteger(nowMs)) throw Error('INVALID_WINDOW');
  const toUtcMs = Math.floor(nowMs / 60_000) * 60_000;
  const exchange = calendar.exchangeCode ?? 'NSE';
  if (!['NSE','BSE','NFO'].includes(exchange) || !['M1','M3','M5','M15','M30','H1'].includes(timeframe)) throw Error('UNSUPPORTED_LIVE_WINDOW');
  // A bounded lookback accommodates nights and weekends. Audit the exact planned bars, not a broker-derived start.
  const days = Math.min(31, Math.max(7, Math.ceil(minBars * TIMEFRAME_MS[timeframe] / (375 * 60_000) * 2) + 7));
  const opts = { ...calendar, fromUtcMs: toUtcMs - days * 86_400_000, toUtcMs, requireVolume, nowMs };
  const expected = auditIntradayCandleCoverage([], timeframe, opts).missingTimestamps;
  if (expected.length < minBars) throw Error('INSUFFICIENT_SCHEDULED_HISTORY');
  return { ...calendar, fromUtcMs: expected[expected.length - minBars], toUtcMs, requireVolume };
}

/** Fail closed on incomplete, invalid, stale or non-LIVE data. No broker calls or state mutation. */
export function assessLiveSignalSafety(candles: readonly Candle[], timeframe: Timeframe, window: LiveSignalWindow,
  nowMs: number, minBars = 200): LiveSignalSafety {
  try {
    const exchange = window.exchangeCode ?? 'NSE';
    if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(minBars) || minBars < 1 || window.toUtcMs > nowMs) return fail('INVALID_WINDOW');
    if (!checkExchangeSession(nowMs, exchange, window.holidays).isOpen) return fail('MARKET_CLOSED');
    const audit = auditIntradayCandleCoverage(candles, timeframe, { ...window, nowMs });
    const counts = [audit.expectedCount, audit.validCount] as const;
    if (!audit.complete) return fail('INCOMPLETE_CANDLES', ...counts);
    if (audit.validCount < minBars || candles.length !== audit.expectedCount) return fail('INSUFFICIENT_OR_EXTRA_CANDLES', ...counts);
    let previous = -1;
    let lastClose = 0;
    for (const candle of candles) {
      const close = validatedCandleClose(candle, timeframe, window);
      if (candle.dataSource !== 'LIVE' || candle.timestamp <= previous || candle.timestamp < window.fromUtcMs ||
          candle.timestamp >= window.toUtcMs || close === null || close > window.toUtcMs) return fail('INVALID_LIVE_SERIES', ...counts);
      previous = candle.timestamp;
      lastClose = close;
    }
    // A new completed bucket must not have appeared since the request window was fixed.
    const since = auditIntradayCandleCoverage([], timeframe, { ...window, fromUtcMs: lastClose, toUtcMs: Math.max(lastClose + 1, nowMs), nowMs });
    if (since.expectedCount > 0 || nowMs - lastClose >= TIMEFRAME_MS[timeframe]) return fail('STALE_CANDLES', ...counts);
    return { ready: true, reason: 'READY', expected: counts[0], valid: counts[1] };
  } catch { return fail('UNSUPPORTED_OR_INVALID_WINDOW'); }
}
