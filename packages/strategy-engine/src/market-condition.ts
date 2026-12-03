import type { IndicatorSnapshotPoint } from '@tradepulse/indicators';
import type { Candle, MarketConditionType, StrategySpec } from '@tradepulse/shared';

export interface MarketConditionResult {
  condition: MarketConditionType;
  tradable: boolean;
  reasons: string[];
}

export function detectMarketCondition(params: {
  candle: Candle;
  snapshot: IndicatorSnapshotPoint;
  barIndex: number;
  spec: StrategySpec;
  isMarketOpen: boolean;
  isDataFresh: boolean;
  hasVolume: boolean;
}): MarketConditionResult {
  const reasons: string[] = [];

  if (!params.isMarketOpen) {
    return { condition: 'MARKET_CLOSED', tradable: false, reasons: ['Exchange session is closed.'] };
  }
  if (!params.isDataFresh) {
    return { condition: 'INSUFFICIENT_DATA', tradable: false, reasons: ['Market data is stale.'] };
  }

  const minBarsRequired = Math.max(params.spec.indicators.emaSlow, 50);
  if (
    params.barIndex + 1 < minBarsRequired ||
    params.snapshot.atr14 === null ||
    params.snapshot.adx14 === null
  ) {
    return {
      condition: 'INSUFFICIENT_DATA',
      tradable: false,
      reasons: [`Waiting for minimum warmup bars (${params.barIndex + 1}/${minBarsRequired}).`],
    };
  }

  if (params.spec.filters.blockLowLiquidity && params.hasVolume) {
    if (params.candle.volume <= 0) {
      return {
        condition: 'INSUFFICIENT_LIQUIDITY',
        tradable: false,
        reasons: ['Zero bar volume on volume-enabled instrument.'],
      };
    }
    if (params.snapshot.relVolume !== null && params.snapshot.relVolume < 0.35) {
      return {
        condition: 'INSUFFICIENT_LIQUIDITY',
        tradable: false,
        reasons: [`Relative volume too low (${params.snapshot.relVolume.toFixed(2)} < 0.35).`],
      };
    }
  }

  const atrPct = (params.snapshot.atr14 / params.candle.close) * 100;
  if (atrPct > params.spec.filters.maxAtrPctVolatility) {
    return {
      condition: 'HIGH_VOLATILITY',
      tradable: false,
      reasons: [`Excessive volatility (ATR% ${atrPct.toFixed(2)}% > ${params.spec.filters.maxAtrPctVolatility}%).`],
    };
  }
  if (atrPct < 0.05) {
    return {
      condition: 'LOW_VOLATILITY',
      tradable: false,
      reasons: [`Ultra-low volatility (ATR% ${atrPct.toFixed(3)}% < 0.05%).`],
    };
  }

  if (params.snapshot.adx14 < params.spec.indicators.adxMinTrend) {
    const blocked = params.spec.filters.blockSidewaysMarket;
    if (blocked) {
      reasons.push(
        `Weak/sideways trend (ADX ${params.snapshot.adx14.toFixed(1)} < ${params.spec.indicators.adxMinTrend}).`,
      );
    }
    return {
      condition: 'SIDEWAYS_MARKET',
      tradable: !blocked,
      reasons,
    };
  }

  const bbWidth =
    params.snapshot.bbUpper !== null &&
    params.snapshot.bbLower !== null &&
    params.snapshot.bbMiddle !== null &&
    params.snapshot.bbMiddle > 0
      ? (params.snapshot.bbUpper - params.snapshot.bbLower) / params.snapshot.bbMiddle
      : null;

  if (
    params.snapshot.bbUpper !== null &&
    params.candle.close > params.snapshot.bbUpper &&
    (params.snapshot.relVolume === null || params.snapshot.relVolume >= 1.2)
  ) {
    return { condition: 'BREAKOUT', tradable: true, reasons: [] };
  }

  if (bbWidth !== null && bbWidth < 0.012 && params.snapshot.adx14 < 22) {
    return {
      condition: 'CONSOLIDATION',
      tradable: !params.spec.filters.blockSidewaysMarket,
      reasons: ['Tight Bollinger squeeze consolidation.'],
    };
  }

  if (
    params.snapshot.ema9 !== null &&
    params.snapshot.ema21 !== null &&
    params.snapshot.ema9 > params.snapshot.ema21 &&
    params.snapshot.supertrendDir === -1
  ) {
    return { condition: 'BULLISH_TREND', tradable: true, reasons: [] };
  }

  if (
    params.snapshot.ema9 !== null &&
    params.snapshot.ema21 !== null &&
    params.snapshot.ema9 < params.snapshot.ema21 &&
    params.snapshot.supertrendDir === 1
  ) {
    return { condition: 'BEARISH_TREND', tradable: true, reasons: [] };
  }

  return { condition: 'CONSOLIDATION', tradable: true, reasons: [] };
}
