import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { calculateIndicatorSeries } from '@tradepulse/indicators';
import { resampleCandles } from '@tradepulse/market-data';
import { calculateStopAndTargets, roundToTickStrict } from '@tradepulse/risk-engine';
import { DEFAULT_STRATEGY_SPEC, TIMEFRAME_MS } from '@tradepulse/shared';
import { evaluateStrategySeries, IncrementalSignalEngine } from '@tradepulse/strategy-engine';
import { LiveCandleAggregator, checkCandleDataFreshness } from '../../apps/api/src/services/live-market.js';
import { getReferenceCandles } from '../fixtures/reference-candles.js';

describe('Non-Repainting Regression & Cross-Platform Strategy Parity', () => {
  const instrument = {
    symbol: 'RELIANCE',
    tickSize: 0.05,
    shortable: true,
    hasVolume: true,
    hasVwap: true,
    timezone: 'Asia/Kolkata',
  };

  it('never alters confirmed historical signals or indicators when future candles arrive (prefix replay invariant)', () => {
    const fullCandles = getReferenceCandles(200);
    const fullHtf = resampleCandles(fullCandles, 'M15', fullCandles[fullCandles.length - 1].timestamp + TIMEFRAME_MS.M5, {
      sourceIntervalMs: TIMEFRAME_MS.M5,
    });

    const fullSignals = evaluateStrategySeries({
      instrument,
      candles: fullCandles,
      htfCandles: fullHtf,
      spec: DEFAULT_STRATEGY_SPEC,
    });

    for (const cutoff of [100, 140, 175]) {
      const prefixCandles = fullCandles.slice(0, cutoff);
      const prefixHtf = resampleCandles(
        prefixCandles,
        'M15',
        prefixCandles[prefixCandles.length - 1].timestamp + TIMEFRAME_MS.M5,
        { sourceIntervalMs: TIMEFRAME_MS.M5 },
      );
      const prefixSignals = evaluateStrategySeries({
        instrument,
        candles: prefixCandles,
        htfCandles: prefixHtf,
        spec: DEFAULT_STRATEGY_SPEC,
      });

      const idx = cutoff - 1;
      expect(prefixSignals[idx].signalType).toBe(fullSignals[idx].signalType);
      expect(prefixSignals[idx].bullishScore).toBe(fullSignals[idx].bullishScore);
      expect(prefixSignals[idx].bearishScore).toBe(fullSignals[idx].bearishScore);
      expect(prefixSignals[idx].stopLoss).toBe(fullSignals[idx].stopLoss);
      expect(prefixSignals[idx].target2).toBe(fullSignals[idx].target2);
    }
  });

  it('matches historical batch and incremental IncrementalSignalEngine outputs identically (Defect 17)', () => {
    const candles = getReferenceCandles(180);
    const htfCandles = resampleCandles(candles, 'M15', candles[candles.length - 1].timestamp + TIMEFRAME_MS.M5, {
      sourceIntervalMs: TIMEFRAME_MS.M5,
    });

    const batch = evaluateStrategySeries({ instrument, candles, htfCandles, spec: DEFAULT_STRATEGY_SPEC });
    const incEngine = new IncrementalSignalEngine(instrument, DEFAULT_STRATEGY_SPEC);
    const streamed = candles.map((c) => incEngine.update(c, { htfCandles }));

    expect(streamed.length).toBe(batch.length);
    for (let i = 0; i < batch.length; i++) {
      expect(streamed[i].signalType).toBe(batch[i].signalType);
      expect(streamed[i].bullishScore).toBe(batch[i].bullishScore);
      expect(streamed[i].bearishScore).toBe(batch[i].bearishScore);
      expect(streamed[i].stopLoss).toBe(batch[i].stopLoss);
      expect(streamed[i].target1).toBe(batch[i].target1);
      expect(streamed[i].target2).toBe(batch[i].target2);
      expect(streamed[i].lifecycleEvents).toEqual(batch[i].lifecycleEvents);
    }
  });

  it('marks incomplete higher-timeframe buckets unconfirmed and ignores them for signals (Defect 14)', () => {
    // Take 4 M5 bars starting cleanly on an M15 boundary -> 1 complete M15 bucket + 1 incomplete M15 bucket (only 1 M5 bar)
    const start = Date.UTC(2026, 10, 30, 4, 0, 0);
    const m5 = getReferenceCandles(4).map((c, idx) => ({ ...c, timestamp: start + idx * TIMEFRAME_MS.M5 }));
    const htf = resampleCandles(m5, 'M15', undefined, { sourceIntervalMs: TIMEFRAME_MS.M5 });

    expect(htf.length).toBe(2);
    expect(htf[0].isConfirmed).toBe(true);
    expect(htf[1].isConfirmed).toBe(false);
  });

  it('blocks signals on unconfirmed intra-bar candles and stale live data (Defect 13)', () => {
    const candles = getReferenceCandles(120);
    candles[candles.length - 1] = { ...candles[candles.length - 1], isConfirmed: false };
    const unconfirmedEval = evaluateStrategySeries({ instrument, candles });
    expect(unconfirmedEval[unconfirmedEval.length - 1].signalType).toBe('WAIT');

    // Stale live data check: candles from 2 hours ago on M5 must fail freshness and block signals
    const oldCandles = getReferenceCandles(120);
    const fresh = checkCandleDataFreshness(oldCandles, 'M5', oldCandles[oldCandles.length - 1].timestamp + 2 * 3600_000);
    expect(fresh).toBe(false);

    const staleEval = evaluateStrategySeries({
      instrument,
      candles: oldCandles,
      isDataFresh: fresh,
      dataSource: 'LIVE',
    });
    expect(staleEval[staleEval.length - 1].signalType).toBe('WAIT');
    expect(staleEval[staleEval.length - 1].marketCondition).toBe('INSUFFICIENT_DATA');

    // LiveCandleAggregator only emits confirmed candle once a newer bucket tick arrives
    const agg = new LiveCandleAggregator();
    const r1 = agg.ingestTick('RELIANCE-EQ', 'M5', {
      symbol: 'RELIANCE',
      tradingSymbol: 'RELIANCE-EQ',
      exchange: 'NSE',
      ltp: 1850,
      open: 1850,
      high: 1850,
      low: 1850,
      close: 1850,
      volume: 1000,
      timestamp: startOfBucket(Date.UTC(2026, 10, 30, 4, 0, 0)),
      dataSource: 'LIVE',
    });
    expect(r1.confirmedCandle).toBeNull();
    expect(r1.buildingCandle).not.toBeNull();
    expect(r1.buildingCandle!.isConfirmed).toBe(false);

    const r2 = agg.ingestTick('RELIANCE-EQ', 'M5', {
      symbol: 'RELIANCE',
      tradingSymbol: 'RELIANCE-EQ',
      exchange: 'NSE',
      ltp: 1855,
      open: 1855,
      high: 1855,
      low: 1855,
      close: 1855,
      volume: 1200,
      timestamp: startOfBucket(Date.UTC(2026, 10, 30, 4, 5, 0)),
      dataSource: 'LIVE',
    });
    expect(r2.confirmedCandle).not.toBeNull();
    expect(r2.confirmedCandle!.isConfirmed).toBe(true);
    expect(r2.confirmedCandle!.close).toBe(1850);
  });

  it('tracks explicit TARGET_1_HIT / STOP_LOSS_HIT lifecycle events and respects non-shortable instruments (Defects 18 & 19)', () => {
    const candles = getReferenceCandles(160);
    const evaluated = evaluateStrategySeries({ instrument, candles });
    const allEvents = evaluated.flatMap((e) => e.lifecycleEvents.map((ev) => ev.eventType));
    expect(allEvents.length).toBeGreaterThan(0);

    const bearCandles = getReferenceCandles(150).map((c, i) => ({
      ...c,
      open: 24500 - i * 10,
      high: 24520 - i * 10,
      low: 24480 - i * 10,
      close: 24490 - i * 10,
    }));
    const indexEval = evaluateStrategySeries({
      instrument: {
        symbol: 'NIFTY 50',
        tickSize: 0.05,
        shortable: false,
        hasVolume: false,
        hasVwap: false,
        timezone: 'Asia/Kolkata',
      },
      candles: bearCandles,
    });
    expect(indexEval.some((s) => s.signalType === 'SHORT_ENTRY')).toBe(false);
  });

  it('matches Python backtesting indicators within machine precision on shared reference candles', () => {
    const candles = getReferenceCandles(150);
    const tsInd = calculateIndicatorSeries(candles);

    const pyBin = path.resolve(process.cwd(), 'apps/backtesting/.venv/bin/python');
    const pyScript = `
import json, sys, pandas as pd
from app.indicators import compute_indicators
candles = json.loads(sys.stdin.read())
df = compute_indicators(pd.DataFrame(candles))
last = df.iloc[-1]
print(json.dumps({
  "ema9": float(last["ema9"]),
  "ema21": float(last["ema21"]),
  "ema50": float(last["ema50"]),
  "rsi14": float(last["rsi14"]),
  "macd_line": float(last["macd_line"]),
  "supertrend_val": float(last["supertrend_val"]),
  "supertrend_dir": int(last["supertrend_dir"]),
  "atr14": float(last["atr14"]),
  "adx14": float(last["adx14"]),
  "vwap": float(last["vwap"])
}))
`;
    const pyOut = execFileSync(pyBin, ['-c', pyScript], {
      cwd: path.resolve(process.cwd(), 'apps/backtesting'),
      input: JSON.stringify(candles),
      encoding: 'utf8',
    });
    const pyLast = JSON.parse(pyOut);
    const tsLast = tsInd[tsInd.length - 1];

    expect(Math.abs(tsLast.ema9! - pyLast.ema9)).toBeLessThan(1e-6);
    expect(Math.abs(tsLast.ema21! - pyLast.ema21)).toBeLessThan(1e-6);
    expect(Math.abs(tsLast.ema50! - pyLast.ema50)).toBeLessThan(1e-6);
    expect(Math.abs(tsLast.rsi14! - pyLast.rsi14)).toBeLessThan(1e-6);
    expect(Math.abs(tsLast.macdLine! - pyLast.macd_line)).toBeLessThan(1e-6);
    expect(Math.abs(tsLast.supertrendValue! - pyLast.supertrend_val)).toBeLessThan(1e-6);
    expect(tsLast.supertrendDir).toBe(pyLast.supertrend_dir);
    expect(Math.abs(tsLast.atr14! - pyLast.atr14)).toBeLessThan(1e-6);
    expect(Math.abs(tsLast.adx14! - pyLast.adx14)).toBeLessThan(1e-6);
    expect(Math.abs(tsLast.vwap! - pyLast.vwap)).toBeLessThan(1e-6);
  });

  it('matches Python and TypeScript session-aware HTF aggregation across missing components, D1/W1 sessions & holidays', () => {
    // 2026-11-30 09:15 IST (03:45 UTC Monday)
    const openUtc = Date.UTC(2026, 10, 30, 3, 45, 0);
    const m5Ms = TIMEFRAME_MS.M5;
    // Complete 03:45, missing first in 04:00, missing middle in 04:15, missing last in 04:30, complete in 04:45
    const indices = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14];
    const m5Bars = indices.map((i) => ({
      timestamp: openUtc + i * m5Ms,
      open: 100 + i,
      high: 102 + i,
      low: 99 + i,
      close: 101 + i,
      volume: 5000,
      isConfirmed: true,
    }));

    const tsHtf = resampleCandles(m5Bars, 'M15', openUtc + 20 * m5Ms, {
      exchangeCode: 'NSE',
      timezone: 'Asia/Kolkata',
      sourceIntervalMs: m5Ms,
    });
    const tsConfirmed = tsHtf.filter((c) => c.isConfirmed).map((c) => c.timestamp);

    const pyBin = path.resolve(process.cwd(), 'apps/backtesting/.venv/bin/python');
    const pyScript = `
import json, sys, pandas as pd
from app.engine import resample_confirmed_htf
bars = json.loads(sys.stdin.read())
htf = resample_confirmed_htf(pd.DataFrame(bars), "M15", 300000, exchange_code="NSE")
print(json.dumps([int(x) for x in htf[htf["isConfirmed"]]["timestamp"].tolist()]))
`;
    const pyConfirmed = JSON.parse(
      execFileSync(pyBin, ['-c', pyScript], {
        cwd: path.resolve(process.cwd(), 'apps/backtesting'),
        input: JSON.stringify(m5Bars),
        encoding: 'utf8',
      }),
    ) as number[];

    expect(tsConfirmed).toEqual([openUtc, openUtc + 12 * m5Ms]);
    expect(pyConfirmed).toEqual(tsConfirmed);

    // Full NSE single-day M5 session (75 bars from 09:15 to 15:25 IST) -> 1 confirmed session-aligned D1 bar
    const fullDayM5 = Array.from({ length: 75 }, (_, i) => ({
      timestamp: openUtc + i * m5Ms,
      open: 1000 + i * 0.5,
      high: 1002 + i * 0.5,
      low: 999 + i * 0.5,
      close: 1001 + i * 0.5,
      volume: 10_000,
      isConfirmed: true,
    }));
    const d1FromDay = resampleCandles(fullDayM5, 'D1', openUtc + 80 * m5Ms, {
      exchangeCode: 'NSE',
      timezone: 'Asia/Kolkata',
      sourceIntervalMs: m5Ms,
    });
    expect(d1FromDay.length).toBe(1);
    expect(d1FromDay[0].isConfirmed).toBe(true);

    // Partial day (missing final bars) must NOT confirm D1 unless shortenedCloseByDate explicitly ends earlier
    const shortenedD1 = resampleCandles(fullDayM5.slice(0, 12), 'D1', openUtc + 20 * m5Ms, {
      exchangeCode: 'NSE',
      timezone: 'Asia/Kolkata',
      sourceIntervalMs: m5Ms,
      shortenedCloseByDate: { '2026-11-30': '10:15' },
    });
    expect(shortenedD1[0].isConfirmed).toBe(true);
    const incompleteD1 = resampleCandles(fullDayM5.slice(0, 12), 'D1', openUtc + 20 * m5Ms, {
      exchangeCode: 'NSE',
      timezone: 'Asia/Kolkata',
      sourceIntervalMs: m5Ms,
    });
    expect(incompleteD1[0].isConfirmed).toBe(false);

    // Friday holiday W1 parity between TypeScript & Python: Mon..Thu 2026-11-16..19 with Friday 2026-11-20 holiday
    const holWeekM5: Array<{ timestamp: number; open: number; high: number; low: number; close: number; volume: number; isConfirmed: boolean }> = [];
    for (let d = 0; d < 4; d++) {
      const dayOpen = Date.UTC(2026, 10, 16 + d, 3, 45, 0);
      for (let s = 0; s < 75; s++) {
        holWeekM5.push({
          timestamp: dayOpen + s * m5Ms,
          open: 1500,
          high: 1505,
          low: 1495,
          close: 1502,
          volume: 8000,
          isConfirmed: true,
        });
      }
    }
    const tsW1Hol = resampleCandles(holWeekM5, 'W1', Date.UTC(2026, 10, 19, 10, 5, 0), {
      exchangeCode: 'NSE',
      timezone: 'Asia/Kolkata',
      sourceIntervalMs: m5Ms,
      holidays: ['2026-11-20'],
    });
    expect(tsW1Hol.length).toBe(1);
    expect(tsW1Hol[0].isConfirmed).toBe(true);
    expect(tsW1Hol[0].actualCloseTimestamp).toBe(Date.UTC(2026, 10, 19, 10, 0, 0));
  });

  it('converts cumulative exchange volume to delta volume and rejects future or out-of-order ticks', () => {
    const agg = new LiveCandleAggregator();
    const t0 = startOfBucket(Date.UTC(2026, 10, 30, 4, 0, 0));
    const now = t0 + 10 * 60_000;

    // Tick 1: cumVol=1000 -> bucket 0 vol = 1000
    const a1 = agg.ingestTick('TCS-EQ', 'M5', {
      symbol: 'TCS',
      tradingSymbol: 'TCS-EQ',
      exchange: 'NSE',
      ltp: 4000,
      open: 4000,
      high: 4000,
      low: 4000,
      close: 4000,
      volume: 1000,
      timestamp: t0 + 10_000,
      dataSource: 'LIVE',
    }, now);
    expect(a1.buildingCandle?.volume).toBe(1000);

    // Tick 2 in same bucket: cumVol=1250 -> delta=250 -> total bucket 0 vol = 1250
    const a2 = agg.ingestTick('TCS-EQ', 'M5', {
      symbol: 'TCS',
      tradingSymbol: 'TCS-EQ',
      exchange: 'NSE',
      ltp: 4005,
      open: 4005,
      high: 4005,
      low: 4005,
      close: 4005,
      volume: 1250,
      timestamp: t0 + 30_000,
      dataSource: 'LIVE',
    }, now);
    expect(a2.buildingCandle?.volume).toBe(1250);

    // Future tick rejected
    const aFuture = agg.ingestTick('TCS-EQ', 'M5', {
      symbol: 'TCS',
      tradingSymbol: 'TCS-EQ',
      exchange: 'NSE',
      ltp: 4020,
      open: 4020,
      high: 4020,
      low: 4020,
      close: 4020,
      volume: 1300,
      timestamp: now + 180_000,
      dataSource: 'LIVE',
    }, now);
    expect(aFuture.rejectedReason).toBe('INVALID_OR_FUTURE_TIMESTAMP');
    expect(aFuture.buildingCandle).toBeNull();

    // Tick 3 in next bucket: cumVol=1600 -> confirmed bucket 0 has 1250, new bucket 1 has 350 (NOT 1600!)
    const a3 = agg.ingestTick('TCS-EQ', 'M5', {
      symbol: 'TCS',
      tradingSymbol: 'TCS-EQ',
      exchange: 'NSE',
      ltp: 4010,
      open: 4010,
      high: 4010,
      low: 4010,
      close: 4010,
      volume: 1600,
      timestamp: t0 + TIMEFRAME_MS.M5 + 5_000,
      dataSource: 'LIVE',
    }, now);
    expect(a3.confirmedCandle?.volume).toBe(1250);
    expect(a3.buildingCandle?.volume).toBe(350);

    // Older-bucket tick rejected without mutating newer active bucket
    const aOld = agg.ingestTick('TCS-EQ', 'M5', {
      symbol: 'TCS',
      tradingSymbol: 'TCS-EQ',
      exchange: 'NSE',
      ltp: 3900,
      open: 3900,
      high: 3900,
      low: 3900,
      close: 3900,
      volume: 900,
      timestamp: t0 + 40_000,
      dataSource: 'LIVE',
    }, now);
    expect(aOld.rejectedReason).toBe('STALE_OUT_OF_ORDER_TICK');

    // Future candle timestamp must NEVER be considered fresh
    expect(
      checkCandleDataFreshness(
        [{ timestamp: now + 5 * 60_000, open: 100, high: 101, low: 99, close: 100, volume: 10, isConfirmed: true }],
        'M5',
        now,
      ),
    ).toBe(false);

    // Strict price / tick validation
    expect(() => roundToTickStrict(0.001, 0.05)).toThrow(/ZERO_PRICE_AFTER_ROUNDING/);
    expect(() =>
      calculateStopAndTargets({
        side: 'LONG',
        entryPrice: 0.001,
        method: 'ATR',
        atr14: 0.0005,
        atrMultiplier: 1.5,
        pctStopLoss: 1,
        confirmedSupport: null,
        confirmedResistance: null,
        tickSize: 0.05,
      }),
    ).toThrow();
  });
});

function startOfBucket(ts: number): number {
  return Math.floor(ts / TIMEFRAME_MS.M5) * TIMEFRAME_MS.M5;
}
