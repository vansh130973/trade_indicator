import type { StrategySpec, Timeframe, TradingMode } from './types.js';

export const DEFAULT_HTF_BY_MODE: Record<TradingMode, { chart: Timeframe; higher: Timeframe }> = {
  SCALPING: { chart: 'M1', higher: 'M5' },
  INTRADAY: { chart: 'M5', higher: 'M15' },
  SWING: { chart: 'H1', higher: 'H4' },
  POSITIONAL: { chart: 'D1', higher: 'W1' },
};

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  M1: 60_000,
  M3: 3 * 60_000,
  M5: 5 * 60_000,
  M15: 15 * 60_000,
  M30: 30 * 60_000,
  H1: 60 * 60_000,
  H4: 4 * 60 * 60_000,
  D1: 24 * 60 * 60_000,
  W1: 7 * 24 * 60 * 60_000,
};

export const ALLOWED_HTF_BY_CHART: Record<Timeframe, Timeframe[]> = {
  M1: ['M3', 'M5', 'M15', 'M30', 'H1'],
  M3: ['M15', 'M30', 'H1'],
  M5: ['M15', 'M30', 'H1', 'H4', 'D1'],
  M15: ['H1', 'H4', 'D1'],
  M30: ['H1', 'H4', 'D1'],
  H1: ['H4', 'D1', 'W1'],
  H4: ['D1', 'W1'],
  D1: ['W1'],
  W1: ['W1'],
};

export function isValidTimeframePair(chart: Timeframe, higher: Timeframe): boolean {
  if (chart === 'W1') return higher === 'W1';
  return ALLOWED_HTF_BY_CHART[chart].includes(higher) && TIMEFRAME_MS[higher] > TIMEFRAME_MS[chart];
}

export const RISK_DISCLAIMER =
  'Technical confirmation scores measure indicator alignment, not probability of profit. ' +
  'TradePulse X is for personal research and manual decision-making only; no profits are guaranteed.';

export const DEFAULT_STRATEGY_SPEC: StrategySpec = {
  version: 'v1.4.0',
  tradingMode: 'INTRADAY',
  chartTimeframe: 'M5',
  higherTimeframe: 'M15',
  weights: {
    emaTrend: 20,
    rsiMomentum: 10,
    macdConfirmation: 10,
    supertrend: 15,
    vwap: 10,
    volumeConfirmation: 10,
    supportResistance: 15,
    higherTimeframeTrend: 10,
  },
  indicators: {
    emaFast: 9,
    emaMid: 21,
    emaSlow: 50,
    emaTrend: 200,
    rsiLength: 14,
    rsiBullMin: 55,
    rsiBullMax: 70,
    rsiBearMin: 30,
    rsiBearMax: 45,
    macdFast: 12,
    macdSlow: 26,
    macdSignal: 9,
    supertrendAtrLength: 10,
    supertrendMultiplier: 3,
    adxLength: 14,
    adxMinTrend: 18,
    atrLength: 14,
    bbLength: 20,
    bbStdDev: 2,
    relVolLength: 20,
    relVolMin: 1.1,
    pivotLeft: 5,
    pivotRight: 5,
  },
  filters: {
    requireCandleConfirmed: true,
    requireHtfConfirmation: true,
    blockSidewaysMarket: true,
    blockLowLiquidity: true,
    blockOpeningMinutes: 10,
    maxAtrPctVolatility: 4.0,
    allowShort: true,
  },
  minScore: 70,
  minScoreGap: 20,
  minRiskReward: 1.5,
  slMethod: 'ATR',
  atrSlMultiplier: 1.5,
  pctStopLoss: 1.0,
};

export function floorTimestampToTimeframe(tsMs: number, tf: Timeframe): number {
  const interval = TIMEFRAME_MS[tf];
  return Math.floor(tsMs / interval) * interval;
}

export function classifyScore(score: number): 'WEAK' | 'NEUTRAL' | 'MODERATE' | 'STRONG' | 'VERY_STRONG' {
  if (score >= 90) return 'VERY_STRONG';
  if (score >= 80) return 'STRONG';
  if (score >= 60) return 'MODERATE';
  if (score >= 40) return 'NEUTRAL';
  return 'WEAK';
}
