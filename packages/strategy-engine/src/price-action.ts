import type { Candle } from '@tradepulse/shared';

export interface PriceActionAnalysis {
  patterns: string[];
  structureBias: 'HH_HL' | 'LH_LL' | 'MIXED';
  bosBullish: boolean;
  bosBearish: boolean;
  chochBullish: boolean;
  chochBearish: boolean;
  breakoutUp: boolean;
  breakdownDown: boolean;
  retestBullish: boolean;
  retestBearish: boolean;
  fvgBullish: { low: number; high: number } | null;
  fvgBearish: { low: number; high: number } | null;
  orderBlockCandidate: { side: 'BULLISH' | 'BEARISH'; low: number; high: number } | null;
  liquidityZone: { side: 'BUY_SIDE' | 'SELL_SIDE'; level: number } | null;
  note: string;
}

/**
 * Strictly non-repainting price action & heuristic market structure analysis.
 * Only inspects candles up to index `endIndex` (never reads future bars).
 */
export function analyzePriceActionAtBar(
  candles: readonly Candle[],
  endIndex: number,
  confirmedResistance: number | null,
  confirmedSupport: number | null,
): PriceActionAnalysis {
  const patterns: string[] = [];
  if (endIndex < 2 || endIndex >= candles.length) {
    return {
      patterns,
      structureBias: 'MIXED',
      bosBullish: false,
      bosBearish: false,
      chochBullish: false,
      chochBearish: false,
      breakoutUp: false,
      breakdownDown: false,
      retestBullish: false,
      retestBearish: false,
      fvgBullish: null,
      fvgBearish: null,
      orderBlockCandidate: null,
      liquidityZone: null,
      note: 'Insufficient bars for price action evaluation.',
    };
  }

  const c0 = candles[endIndex - 2];
  const c1 = candles[endIndex - 1];
  const c2 = candles[endIndex];

  const body = (c: Candle) => Math.abs(c.close - c.open);
  const range = (c: Candle) => Math.max(c.high - c.low, 1e-6);
  const isBull = (c: Candle) => c.close > c.open;
  const isBear = (c: Candle) => c.close < c.open;

  // Inside bar
  if (c2.high <= c1.high && c2.low >= c1.low) patterns.push('INSIDE_BAR');

  // Engulfing
  if (isBear(c1) && isBull(c2) && c2.open <= c1.close && c2.close >= c1.open) {
    patterns.push('BULLISH_ENGULFING');
  }
  if (isBull(c1) && isBear(c2) && c2.open >= c1.close && c2.close <= c1.open) {
    patterns.push('BEARISH_ENGULFING');
  }

  // Hammer / Shooting star / Doji
  const c2Body = body(c2);
  const c2Range = range(c2);
  const upperWick = c2.high - Math.max(c2.open, c2.close);
  const lowerWick = Math.min(c2.open, c2.close) - c2.low;

  if (c2Body / c2Range <= 0.12) {
    patterns.push('DOJI');
  } else {
    if (lowerWick >= c2Body * 2 && upperWick <= c2Body * 0.6) patterns.push('HAMMER');
    if (upperWick >= c2Body * 2 && lowerWick <= c2Body * 0.6) patterns.push('SHOOTING_STAR');
  }

  // Morning star / Evening star (3-bar confirmed patterns)
  if (
    isBear(c0) &&
    body(c0) > range(c0) * 0.45 &&
    body(c1) < range(c1) * 0.35 &&
    isBull(c2) &&
    c2.close > (c0.open + c0.close) / 2
  ) {
    patterns.push('MORNING_STAR');
  }
  if (
    isBull(c0) &&
    body(c0) > range(c0) * 0.45 &&
    body(c1) < range(c1) * 0.35 &&
    isBear(c2) &&
    c2.close < (c0.open + c0.close) / 2
  ) {
    patterns.push('EVENING_STAR');
  }

  // Swing sequence HH/HL vs LH/LL from trailing lookback (strictly <= endIndex)
  const lookbackStart = Math.max(0, endIndex - 20);
  const firstHalf = candles.slice(lookbackStart, Math.max(lookbackStart + 1, endIndex - 9));
  const secondHalf = candles.slice(Math.max(lookbackStart + 1, endIndex - 9), endIndex + 1);
  const max1 = firstHalf.length ? Math.max(...firstHalf.map((b) => b.high)) : c1.high;
  const min1 = firstHalf.length ? Math.min(...firstHalf.map((b) => b.low)) : c1.low;
  const max2 = secondHalf.length ? Math.max(...secondHalf.map((b) => b.high)) : c2.high;
  const min2 = secondHalf.length ? Math.min(...secondHalf.map((b) => b.low)) : c2.low;

  const structureBias: PriceActionAnalysis['structureBias'] =
    max2 > max1 && min2 >= min1 ? 'HH_HL' : max2 <= max1 && min2 < min1 ? 'LH_LL' : 'MIXED';

  const breakoutUp = confirmedResistance !== null && c1.close <= confirmedResistance && c2.close > confirmedResistance;
  const breakdownDown = confirmedSupport !== null && c1.close >= confirmedSupport && c2.close < confirmedSupport;

  const retestBullish =
    confirmedResistance !== null && c2.low <= confirmedResistance * 1.002 && c2.close > confirmedResistance;
  const retestBearish =
    confirmedSupport !== null && c2.high >= confirmedSupport * 0.998 && c2.close < confirmedSupport;

  // Heuristic BOS & CHoCH
  const bosBullish = structureBias === 'HH_HL' && c2.close > max1;
  const bosBearish = structureBias === 'LH_LL' && c2.close < min1;
  const chochBullish = structureBias === 'LH_LL' && confirmedResistance !== null && c2.close > confirmedResistance;
  const chochBearish = structureBias === 'HH_HL' && confirmedSupport !== null && c2.close < confirmedSupport;

  // 3-bar Fair Value Gap (FVG)
  const fvgBullish = c2.low > c0.high ? { low: c0.high, high: c2.low } : null;
  const fvgBearish = c2.high < c0.low ? { low: c2.high, high: c0.low } : null;

  let orderBlockCandidate: PriceActionAnalysis['orderBlockCandidate'] = null;
  if (bosBullish && isBear(c0)) {
    orderBlockCandidate = { side: 'BULLISH', low: c0.low, high: c0.high };
  } else if (bosBearish && isBull(c0)) {
    orderBlockCandidate = { side: 'BEARISH', low: c0.low, high: c0.high };
  }

  const liquidityZone: PriceActionAnalysis['liquidityZone'] =
    confirmedResistance !== null
      ? { side: 'BUY_SIDE', level: confirmedResistance }
      : confirmedSupport !== null
        ? { side: 'SELL_SIDE', level: confirmedSupport }
        : null;

  return {
    patterns,
    structureBias,
    bosBullish,
    bosBearish,
    chochBullish,
    chochBearish,
    breakoutUp,
    breakdownDown,
    retestBullish,
    retestBearish,
    fvgBullish,
    fvgBearish,
    orderBlockCandidate,
    liquidityZone,
    note: 'Advanced price-action concepts (BOS, CHoCH, FVG, Order Blocks) are rule-based heuristics.',
  };
}
