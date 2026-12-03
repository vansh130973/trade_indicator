import { describe, expect, it } from 'vitest';
import {
  analyzeOiAndPcr,
  calculateIndicatorSeries,
  IncrementalIndicatorEngine,
} from '@tradepulse/indicators';
import {
  checkExchangeSession,
  detectMissingCandleGaps,
  resampleCandles,
  sanitizeAndDeduplicateCandles,
} from '@tradepulse/market-data';
import { getReferenceCandles } from '../fixtures/reference-candles.js';

describe('Technical Indicator Engine & Market Data Sanitization', () => {
  it('maintains exact parity between batch and incremental calculations', () => {
    const candles = getReferenceCandles(220);
    const batch = calculateIndicatorSeries(candles);

    const inc = new IncrementalIndicatorEngine();
    const streamed = candles.map((c) => inc.update(c));

    expect(streamed.length).toBe(batch.length);
    for (let i = 0; i < batch.length; i++) {
      expect(streamed[i].ema9).toBe(batch[i].ema9);
      expect(streamed[i].ema21).toBe(batch[i].ema21);
      expect(streamed[i].ema50).toBe(batch[i].ema50);
      expect(streamed[i].rsi14).toBe(batch[i].rsi14);
      expect(streamed[i].macdLine).toBe(batch[i].macdLine);
      expect(streamed[i].supertrendDir).toBe(batch[i].supertrendDir);
      expect(streamed[i].supertrendValue).toBe(batch[i].supertrendValue);
      expect(streamed[i].vwap).toBe(batch[i].vwap);
      expect(streamed[i].atr14).toBe(batch[i].atr14);
      expect(streamed[i].adx14).toBe(batch[i].adx14);
      expect(streamed[i].bbUpper).toBe(batch[i].bbUpper);
      expect(streamed[i].stochRsiK).toBe(batch[i].stochRsiK);
      expect(streamed[i].confirmedSupport).toBe(batch[i].confirmedSupport);
      expect(streamed[i].confirmedResistance).toBe(batch[i].confirmedResistance);
    }
  });

  it('handles invalid candles, duplicates, out-of-order timestamps, and missing gaps safely', () => {
    const base = getReferenceCandles(10);
    const corrupted = [
      base[3],
      { ...base[1], isConfirmed: false },
      { ...base[1], isConfirmed: true }, // confirmed should override unconfirmed duplicate
      { ...base[2], high: 1, low: 5000 }, // invalid high < low -> dropped
      { ...base[4], close: Number.NaN }, // NaN -> dropped
      base[0],
      base[6], // gap at index 5
    ];

    const sanitized = sanitizeAndDeduplicateCandles(corrupted);
    expect(sanitized.droppedCount).toBe(2);
    expect(sanitized.duplicateCount).toBe(1);
    expect(sanitized.candles[0].timestamp).toBe(base[0].timestamp);
    expect(sanitized.candles[1].isConfirmed).toBe(true);

    const gaps = detectMissingCandleGaps(sanitized.candles, 'M5');
    expect(gaps.length).toBeGreaterThanOrEqual(2);
    expect(gaps.map((g) => g.expectedTimestamp)).toContain(base[2].timestamp);
    expect(gaps.map((g) => g.expectedTimestamp)).toContain(base[5].timestamp);
  });

  it('handles missing volume (indices) gracefully without producing NaN VWAP or RelVol', () => {
    const indexCandles = getReferenceCandles(80).map((c) => ({ ...c, volume: 0 }));
    const out = calculateIndicatorSeries(indexCandles);
    const last = out[out.length - 1];
    expect(last.vwap).toBeNull();
    expect(last.relVolume).toBeNull();
    expect(last.ema21).not.toBeNull();
    expect(last.supertrendDir).not.toBeNull();
  });

  it('resamples M5 candles into confirmed M15 candles and checks NSE session hours', () => {
    const m5 = getReferenceCandles(30);
    const m15 = resampleCandles(m5, 'M15');
    expect(m15.length).toBeGreaterThanOrEqual(9);
    // m5 starts at 07:20 UTC, so bucket 0 (07:15 UTC) is genuinely missing its first component bar -> unconfirmed
    expect(m15[0].isConfirmed).toBe(false);
    // bucket 1 (07:30 UTC) has all 3 M5 component bars -> confirmed
    expect(m15[1].isConfirmed).toBe(true);

    // 2026-11-30 10:00 IST = 04:30 UTC (Monday -> NSE Open)
    const openCheck = checkExchangeSession(Date.UTC(2026, 10, 30, 4, 30, 0), 'NSE');
    expect(openCheck.isOpen).toBe(true);

    // 2026-11-29 10:00 IST (Sunday -> Closed)
    const sunCheck = checkExchangeSession(Date.UTC(2026, 10, 29, 4, 30, 0), 'NSE');
    expect(sunCheck.isOpen).toBe(false);
    expect(sunCheck.reason).toBe('WEEKEND');
  });

  it('computes OI delta and Put-Call Ratio accurately', () => {
    const pcr = analyzeOiAndPcr({
      totalCallOi: 1_000_000,
      totalPutOi: 1_350_000,
      prevTotalCallOi: 950_000,
      prevTotalPutOi: 1_200_000,
    });
    expect(pcr.oiPcr).toBe(1.35);
    expect(pcr.interpretation).toBe('BULLISH_WRITING');
    expect(pcr.putOiChange).toBe(150_000);
  });
});
