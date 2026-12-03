import type { IndicatorParameters } from '@tradepulse/shared';

export interface IndicatorSnapshotPoint {
  timestamp: number;
  ema9: number | null;
  ema21: number | null;
  ema50: number | null;
  ema200: number | null;
  sma20: number | null;
  sma50: number | null;
  rsi14: number | null;
  macdLine: number | null;
  macdSignal: number | null;
  macdHistogram: number | null;
  supertrendValue: number | null;
  supertrendDir: -1 | 1 | null; // -1 = Bullish, 1 = Bearish (TradingView convention)
  vwap: number | null;
  atr14: number | null;
  adx14: number | null;
  plusDi: number | null;
  minusDi: number | null;
  bbUpper: number | null;
  bbMiddle: number | null;
  bbLower: number | null;
  stochRsiK: number | null;
  stochRsiD: number | null;
  volumeMa: number | null;
  relVolume: number | null;
  pivotP: number | null;
  pivotR1: number | null;
  pivotS1: number | null;
  pivotR2: number | null;
  pivotS2: number | null;
  confirmedSupport: number | null;
  confirmedResistance: number | null;
  oiDelta: number | null;
}

export interface IndicatorEngineOptions {
  params?: Partial<IndicatorParameters>;
  timezone?: string;
}
