import { DEFAULT_STRATEGY_SPEC, type Candle, type IndicatorParameters } from '@tradepulse/shared';
import {
  IncrementalBollingerBands,
  IncrementalEMA,
  IncrementalSMA,
} from './moving-averages.js';
import {
  IncrementalADX,
  IncrementalATR,
  IncrementalMACD,
  IncrementalRSI,
  IncrementalStochRSI,
  IncrementalSupertrend,
} from './momentum-trend.js';
import {
  IncrementalConfirmedSupportResistance,
  IncrementalFloorPivots,
  IncrementalRelativeVolume,
  IncrementalSessionVWAP,
} from './volume-levels.js';
import type { IndicatorEngineOptions, IndicatorSnapshotPoint } from './types.js';

export class IncrementalIndicatorEngine {
  private readonly params: IndicatorParameters;
  private readonly ema9: IncrementalEMA;
  private readonly ema21: IncrementalEMA;
  private readonly ema50: IncrementalEMA;
  private readonly ema200: IncrementalEMA;
  private readonly sma20: IncrementalSMA;
  private readonly sma50: IncrementalSMA;
  private readonly rsi14: IncrementalRSI;
  private readonly macd: IncrementalMACD;
  private readonly supertrend: IncrementalSupertrend;
  private readonly vwap: IncrementalSessionVWAP;
  private readonly atr14: IncrementalATR;
  private readonly adx14: IncrementalADX;
  private readonly bb: IncrementalBollingerBands;
  private readonly stochRsi: IncrementalStochRSI;
  private readonly relVol: IncrementalRelativeVolume;
  private readonly pivots: IncrementalFloorPivots;
  private readonly sr: IncrementalConfirmedSupportResistance;
  private prevOi: number | null = null;

  constructor(options: IndicatorEngineOptions = {}) {
    this.params = { ...DEFAULT_STRATEGY_SPEC.indicators, ...options.params };
    const tz = options.timezone ?? 'Asia/Kolkata';

    this.ema9 = new IncrementalEMA(this.params.emaFast);
    this.ema21 = new IncrementalEMA(this.params.emaMid);
    this.ema50 = new IncrementalEMA(this.params.emaSlow);
    this.ema200 = new IncrementalEMA(this.params.emaTrend);
    this.sma20 = new IncrementalSMA(20);
    this.sma50 = new IncrementalSMA(50);
    this.rsi14 = new IncrementalRSI(this.params.rsiLength);
    this.macd = new IncrementalMACD(
      this.params.macdFast,
      this.params.macdSlow,
      this.params.macdSignal,
    );
    this.supertrend = new IncrementalSupertrend(
      this.params.supertrendAtrLength,
      this.params.supertrendMultiplier,
    );
    this.vwap = new IncrementalSessionVWAP(tz);
    this.atr14 = new IncrementalATR(this.params.atrLength);
    this.adx14 = new IncrementalADX(this.params.adxLength);
    this.bb = new IncrementalBollingerBands(this.params.bbLength, this.params.bbStdDev);
    this.stochRsi = new IncrementalStochRSI(this.params.rsiLength, 14, 3, 3);
    this.relVol = new IncrementalRelativeVolume(this.params.relVolLength);
    this.pivots = new IncrementalFloorPivots(tz);
    this.sr = new IncrementalConfirmedSupportResistance(
      this.params.pivotLeft,
      this.params.pivotRight,
    );
  }

  update(candle: Candle): IndicatorSnapshotPoint {
    const ema9 = this.ema9.update(candle.close);
    const ema21 = this.ema21.update(candle.close);
    const ema50 = this.ema50.update(candle.close);
    const ema200 = this.ema200.update(candle.close);
    const sma20 = this.sma20.update(candle.close);
    const sma50 = this.sma50.update(candle.close);
    const rsi14 = this.rsi14.update(candle.close);
    const macd = this.macd.update(candle.close);
    const st = this.supertrend.update(candle);
    const vwap = this.vwap.update(candle);
    const atr14 = this.atr14.update(candle);
    const adx = this.adx14.update(candle);
    const bb = this.bb.update(candle.close);
    const stoch = this.stochRsi.update(candle.close);
    const vol = this.relVol.update(candle.volume);
    const piv = this.pivots.update(candle);
    const sr = this.sr.update(candle);

    let oiDelta: number | null = null;
    if (candle.openInterest !== undefined && Number.isFinite(candle.openInterest)) {
      oiDelta = this.prevOi !== null ? candle.openInterest - this.prevOi : 0;
      this.prevOi = candle.openInterest;
    }

    return {
      timestamp: candle.timestamp,
      ema9,
      ema21,
      ema50,
      ema200,
      sma20,
      sma50,
      rsi14,
      macdLine: macd.line,
      macdSignal: macd.signal,
      macdHistogram: macd.histogram,
      supertrendValue: st.value,
      supertrendDir: st.direction,
      vwap,
      atr14,
      adx14: adx.adx,
      plusDi: adx.plusDi,
      minusDi: adx.minusDi,
      bbUpper: bb.upper,
      bbMiddle: bb.middle,
      bbLower: bb.lower,
      stochRsiK: stoch.k,
      stochRsiD: stoch.d,
      volumeMa: vol.volumeMa,
      relVolume: vol.relVolume,
      pivotP: piv.p,
      pivotR1: piv.r1,
      pivotS1: piv.s1,
      pivotR2: piv.r2,
      pivotS2: piv.s2,
      confirmedSupport: sr.confirmedSupport,
      confirmedResistance: sr.confirmedResistance,
      oiDelta,
    };
  }
}

export function calculateIndicatorSeries(
  candles: Candle[],
  options: IndicatorEngineOptions = {},
): IndicatorSnapshotPoint[] {
  const engine = new IncrementalIndicatorEngine(options);
  return candles.map((c) => engine.update(c));
}
