export interface StopAndTargetsInput {
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  method: 'ATR' | 'SWING' | 'PERCENTAGE';
  atr14: number | null;
  atrMultiplier: number;
  pctStopLoss: number;
  confirmedSupport: number | null;
  confirmedResistance: number | null;
  tickSize?: number;
}

export interface StopAndTargetsResult {
  stopLoss: number;
  target1: number;
  target2: number;
  target3: number;
  riskPerUnit: number;
  riskRewardAtT2: number;
}

export interface PositionSizingInput {
  availableCapital: number;
  maxRiskPerTradePct: number;
  maxPortfolioExposurePct: number;
  currentOpenExposure: number;
  entryPrice: number;
  stopLoss: number;
  lotSize: number;
  marginMultiplier?: number;
  estimatedCostPct?: number;
}

export interface PositionSizingResult {
  allowed: boolean;
  reason: string;
  quantity: number;
  lots: number;
  notionalValue: number;
  marginRequired: number;
  estimatedRiskAmount: number;
  estimatedCosts: number;
}

export interface PortfolioRiskState {
  dailyRealizedLossPct: number;
  maxDailyLossPct: number;
  openPositionsCount: number;
  maxConcurrentPositions: number;
  tradesToday: number;
  maxTradesPerSession: number;
  consecutiveLosses: number;
  consecutiveLossCooldown: number;
}

export function roundToTickStrict(price: number, tickSize = 0.05): number {
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`INVALID_PRICE: Price must be finite and positive (got ${price}).`);
  }
  if (!Number.isFinite(tickSize) || tickSize <= 0) {
    throw new Error(`INVALID_TICK_SIZE: Tick size must be finite and positive (got ${tickSize}).`);
  }
  const rounded = Number((Math.round(price / tickSize) * tickSize).toFixed(6));
  if (!Number.isFinite(rounded) || rounded <= 0) {
    throw new Error(
      `ZERO_PRICE_AFTER_ROUNDING: Price ${price} rounded to ${rounded} with tickSize ${tickSize}.`,
    );
  }
  return rounded;
}

export function isTickAligned(price: number, tickSize = 0.05): boolean {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(tickSize) || tickSize <= 0) {
    return false;
  }
  const steps = price / tickSize;
  return Math.abs(steps - Math.round(steps)) < 1e-4;
}

export function calculateStopAndTargets(input: StopAndTargetsInput): StopAndTargetsResult {
  const tick = input.tickSize ?? 0.05;
  if (!Number.isFinite(input.entryPrice) || input.entryPrice <= 0) {
    throw new Error(`INVALID_ENTRY_PRICE: ${input.entryPrice}`);
  }
  if (!Number.isFinite(tick) || tick <= 0 || tick >= input.entryPrice * 0.5) {
    throw new Error(`INCOMPATIBLE_TICK_SIZE: tickSize=${tick} incompatible with entryPrice=${input.entryPrice}.`);
  }

  const roundedEntry = roundToTickStrict(input.entryPrice, tick);
  const fallbackDist = Math.max(roundedEntry * (input.pctStopLoss / 100), tick * 5);

  let dist = fallbackDist;
  if (input.method === 'ATR' && input.atr14 !== null && Number.isFinite(input.atr14) && input.atr14 > 0) {
    dist = Math.max(input.atr14 * input.atrMultiplier, tick * 5);
  } else if (input.method === 'SWING') {
    if (input.side === 'LONG' && input.confirmedSupport !== null && input.confirmedSupport < roundedEntry) {
      const minFloor = input.atr14 ? input.atr14 * 0.5 : tick * 5;
      dist = Math.max(roundedEntry - input.confirmedSupport, minFloor);
    } else if (
      input.side === 'SHORT' &&
      input.confirmedResistance !== null &&
      input.confirmedResistance > roundedEntry
    ) {
      const minFloor = input.atr14 ? input.atr14 * 0.5 : tick * 5;
      dist = Math.max(input.confirmedResistance - roundedEntry, minFloor);
    }
  }

  // Clamp stop distance for LONG so SL stays strictly > tick
  if (input.side === 'LONG' && dist >= roundedEntry - tick) {
    dist = Math.max(tick, roundedEntry * 0.25);
  }

  const sign = input.side === 'LONG' ? 1 : -1;
  const stopLoss = roundToTickStrict(Math.max(tick, roundedEntry - sign * dist), tick);
  const actualRisk = Math.abs(roundedEntry - stopLoss);
  if (actualRisk <= 0) {
    throw new Error(`ZERO_RISK_DISTANCE: entry=${roundedEntry}, stopLoss=${stopLoss}`);
  }

  const clampPositiveTarget = (raw: number) =>
    roundToTickStrict(Math.max(tick, raw), tick);

  const target1 = clampPositiveTarget(roundedEntry + sign * actualRisk * 1.0);
  const target2 = clampPositiveTarget(roundedEntry + sign * actualRisk * 2.0);
  const target3 = clampPositiveTarget(roundedEntry + sign * actualRisk * 3.0);
  const rr = actualRisk > 0 ? Number((Math.abs(target2 - roundedEntry) / actualRisk).toFixed(2)) : 0;

  return {
    stopLoss,
    target1,
    target2,
    target3,
    riskPerUnit: actualRisk,
    riskRewardAtT2: rr,
  };
}

export function calculatePositionSize(input: PositionSizingInput): PositionSizingResult {
  if (!Number.isFinite(input.availableCapital) || input.availableCapital <= 0 || !Number.isFinite(input.entryPrice) || input.entryPrice <= 0) {
    return {
      allowed: false,
      reason: 'NO TRADE: Non-positive capital or entry price.',
      quantity: 0,
      lots: 0,
      notionalValue: 0,
      marginRequired: 0,
      estimatedRiskAmount: 0,
      estimatedCosts: 0,
    };
  }

  const riskPerUnit = Math.abs(input.entryPrice - input.stopLoss);
  if (!Number.isFinite(riskPerUnit) || riskPerUnit <= 0) {
    return {
      allowed: false,
      reason: 'NO TRADE: Invalid stop-loss distance (zero).',
      quantity: 0,
      lots: 0,
      notionalValue: 0,
      marginRequired: 0,
      estimatedRiskAmount: 0,
      estimatedCosts: 0,
    };
  }

  const lotSize = Math.max(1, Math.floor(input.lotSize));
  const costPct = (input.estimatedCostPct ?? 0.08) / 100;
  const marginMult = input.marginMultiplier ?? 1.0;

  const maxRiskAmount = input.availableCapital * (input.maxRiskPerTradePct / 100);
  const effectiveRiskPerUnit = riskPerUnit + input.entryPrice * costPct;
  const rawRiskQty = Math.floor(maxRiskAmount / effectiveRiskPerUnit);

  const maxTotalExposure = input.availableCapital * (input.maxPortfolioExposurePct / 100);
  const remainingExposure = Math.max(0, maxTotalExposure - input.currentOpenExposure);
  const maxQtyByExposure = Math.floor(remainingExposure / (input.entryPrice * marginMult));
  const maxQtyByCash = Math.floor(input.availableCapital / (input.entryPrice * marginMult * (1 + costPct)));

  const cappedRawQty = Math.min(rawRiskQty, maxQtyByExposure, maxQtyByCash);
  const lots = Math.floor(cappedRawQty / lotSize);
  const quantity = lots * lotSize;

  if (quantity < lotSize) {
    return {
      allowed: false,
      reason: `NO TRADE: Affordable quantity (${cappedRawQty}) is below minimum tradable lot size (${lotSize}).`,
      quantity: 0,
      lots: 0,
      notionalValue: 0,
      marginRequired: 0,
      estimatedRiskAmount: 0,
      estimatedCosts: 0,
    };
  }

  const notionalValue = Number((quantity * input.entryPrice).toFixed(2));
  const marginRequired = Number((notionalValue * marginMult).toFixed(2));
  const estimatedCosts = Number((notionalValue * costPct).toFixed(2));
  const estimatedRiskAmount = Number((quantity * riskPerUnit + estimatedCosts).toFixed(2));

  return {
    allowed: true,
    reason: 'Position sizing within capital and risk limits.',
    quantity,
    lots,
    notionalValue,
    marginRequired,
    estimatedRiskAmount,
    estimatedCosts,
  };
}

export function checkPortfolioRiskLimits(state: PortfolioRiskState): {
  allowed: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  if (state.dailyRealizedLossPct >= state.maxDailyLossPct) {
    reasons.push(`Daily loss limit reached (${state.dailyRealizedLossPct.toFixed(2)}% >= ${state.maxDailyLossPct}%).`);
  }
  if (state.openPositionsCount >= state.maxConcurrentPositions) {
    reasons.push(`Max concurrent positions reached (${state.openPositionsCount}/${state.maxConcurrentPositions}).`);
  }
  if (state.tradesToday >= state.maxTradesPerSession) {
    reasons.push(`Max trades per session reached (${state.tradesToday}/${state.maxTradesPerSession}).`);
  }
  if (state.consecutiveLosses >= state.consecutiveLossCooldown) {
    reasons.push(`Consecutive-loss cooldown active (${state.consecutiveLosses} losses).`);
  }
  return { allowed: reasons.length === 0, reasons };
}

export function updateTrailingAndBreakEvenStop(params: {
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  currentStopLoss: number;
  initialRisk: number;
  candleHigh: number;
  candleLow: number;
  atr14: number | null;
  atrMultiplier: number;
  breakEvenAt1R: boolean;
  trailingStopEnabled: boolean;
}): number {
  let nextStop = params.currentStopLoss;
  if (params.side === 'LONG') {
    if (params.breakEvenAt1R && params.candleHigh >= params.entryPrice + params.initialRisk) {
      nextStop = Math.max(nextStop, params.entryPrice);
    }
    if (params.trailingStopEnabled && params.atr14 !== null) {
      nextStop = Math.max(nextStop, params.candleHigh - params.atr14 * params.atrMultiplier);
    }
  } else {
    if (params.breakEvenAt1R && params.candleLow <= params.entryPrice - params.initialRisk) {
      nextStop = Math.min(nextStop, params.entryPrice);
    }
    if (params.trailingStopEnabled && params.atr14 !== null) {
      nextStop = Math.min(nextStop, params.candleLow + params.atr14 * params.atrMultiplier);
    }
  }
  return Number(nextStop.toFixed(4));
}

export function simulateStopExecutionWithGap(params: {
  side: 'LONG' | 'SHORT';
  stopLoss: number;
  barOpen: number;
  barHigh: number;
  barLow: number;
}): { triggered: boolean; fillPrice: number | null; gapped: boolean } {
  if (params.side === 'LONG') {
    if (params.barOpen <= params.stopLoss) {
      return { triggered: true, fillPrice: params.barOpen, gapped: true };
    }
    if (params.barLow <= params.stopLoss) {
      return { triggered: true, fillPrice: params.stopLoss, gapped: false };
    }
    return { triggered: false, fillPrice: null, gapped: false };
  }
  if (params.barOpen >= params.stopLoss) {
    return { triggered: true, fillPrice: params.barOpen, gapped: true };
  }
  if (params.barHigh >= params.stopLoss) {
    return { triggered: true, fillPrice: params.stopLoss, gapped: false };
  }
  return { triggered: false, fillPrice: null, gapped: false };
}

export function calculateTransactionCosts(params: {
  turnover: number;
  commissionPct?: number;
  slippagePct?: number;
}): number {
  const comm = (params.commissionPct ?? 0.03) / 100;
  const slip = (params.slippagePct ?? 0.05) / 100;
  return Number((params.turnover * (comm + slip)).toFixed(2));
}
