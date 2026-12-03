export interface OptionContractInput {
  tradingSymbol: string;
  strikePrice: number;
  optionType: 'CE' | 'PE';
  expiryDate: string;
  daysToExpiry: number;
  spotPrice: number;
  ltp: number;
  bid: number;
  ask: number;
  volume: number;
  openInterest: number;
  changeInOi: number;
  lotSize: number;
  impliedVolatility?: number; // decimal e.g. 0.16 for 16%
  exchangeGreeks?: {
    delta: number;
    gamma: number;
    theta: number;
    vega: number;
    iv: number;
  };
}

export interface OptionEvaluationResult {
  action: 'BUY CE' | 'BUY PE' | 'EXIT CE' | 'EXIT PE' | 'WAIT';
  tradingSymbol: string;
  greeksSource: 'EXCHANGE' | 'ESTIMATED_BS';
  greeks: {
    delta: number;
    gamma: number;
    theta: number;
    vega: number;
    ivPct: number;
  };
  spreadPct: number;
  requiredCapital: number;
  liquidityPassed: boolean;
  reasons: string[];
}

function normCdf(x: number): number {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.sqrt(2);
  const t = 1 / (1 + p * absX);
  const y = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);
  return 0.5 * (1 + sign * y);
}

function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

export function estimateBlackScholesGreeks(params: {
  spot: number;
  strike: number;
  timeYears: number;
  rate?: number;
  volatility: number;
  optionType: 'CE' | 'PE';
}): { delta: number; gamma: number; theta: number; vega: number; theoreticalPrice: number } {
  const T = Math.max(params.timeYears, 1 / 365);
  const r = params.rate ?? 0.065;
  const sigma = Math.max(params.volatility, 0.05);
  const sqrtT = Math.sqrt(T);

  const d1 = (Math.log(params.spot / params.strike) + (r + 0.5 * sigma * sigma) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;

  const pdfD1 = normPdf(d1);
  const gamma = pdfD1 / (params.spot * sigma * sqrtT);
  const vega = (params.spot * pdfD1 * sqrtT) / 100;

  if (params.optionType === 'CE') {
    const delta = normCdf(d1);
    const theoreticalPrice =
      params.spot * normCdf(d1) - params.strike * Math.exp(-r * T) * normCdf(d2);
    const theta =
      (-(params.spot * pdfD1 * sigma) / (2 * sqrtT) -
        r * params.strike * Math.exp(-r * T) * normCdf(d2)) /
      365;
    return {
      delta: Number(delta.toFixed(4)),
      gamma: Number(gamma.toFixed(6)),
      theta: Number(theta.toFixed(4)),
      vega: Number(vega.toFixed(4)),
      theoreticalPrice: Number(theoreticalPrice.toFixed(2)),
    };
  }

  const delta = normCdf(d1) - 1;
  const theoreticalPrice =
    params.strike * Math.exp(-r * T) * normCdf(-d2) - params.spot * normCdf(-d1);
  const theta =
    (-(params.spot * pdfD1 * sigma) / (2 * sqrtT) +
      r * params.strike * Math.exp(-r * T) * normCdf(-d2)) /
    365;
  return {
    delta: Number(delta.toFixed(4)),
    gamma: Number(gamma.toFixed(6)),
    theta: Number(theta.toFixed(4)),
    vega: Number(vega.toFixed(4)),
    theoreticalPrice: Number(theoreticalPrice.toFixed(2)),
  };
}

/**
 * Evaluates a specific option contract on its own liquidity, spread, Greeks, and affordability.
 * Never blindly converts an index signal into an option BUY recommendation.
 */
export function evaluateOptionSetup(params: {
  underlyingBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  contract: OptionContractInput;
  availableCapital: number;
  maxSpreadPct?: number;
  minVolume?: number;
  minOpenInterest?: number;
}): OptionEvaluationResult {
  const { contract } = params;
  const reasons: string[] = [];
  const maxSpread = params.maxSpreadPct ?? 1.5;
  const minVol = params.minVolume ?? 500;
  const minOi = params.minOpenInterest ?? 5000;

  const mid = contract.bid > 0 && contract.ask > 0 ? (contract.bid + contract.ask) / 2 : contract.ltp;
  const spreadPct =
    mid > 0 && contract.ask >= contract.bid && contract.bid > 0
      ? Number((((contract.ask - contract.bid) / mid) * 100).toFixed(2))
      : 99;

  const requiredCapital = Number((contract.ltp * contract.lotSize).toFixed(2));
  const greeksSource = contract.exchangeGreeks ? 'EXCHANGE' : 'ESTIMATED_BS';

  const greeks = contract.exchangeGreeks
    ? {
        delta: contract.exchangeGreeks.delta,
        gamma: contract.exchangeGreeks.gamma,
        theta: contract.exchangeGreeks.theta,
        vega: contract.exchangeGreeks.vega,
        ivPct: contract.exchangeGreeks.iv,
      }
    : (() => {
        const iv = contract.impliedVolatility ?? 0.16;
        const bs = estimateBlackScholesGreeks({
          spot: contract.spotPrice,
          strike: contract.strikePrice,
          timeYears: Math.max(contract.daysToExpiry, 1) / 365,
          volatility: iv,
          optionType: contract.optionType,
        });
        return {
          delta: bs.delta,
          gamma: bs.gamma,
          theta: bs.theta,
          vega: bs.vega,
          ivPct: Number((iv * 100).toFixed(2)),
        };
      })();

  let liquidityPassed = true;
  if (spreadPct > maxSpread) {
    liquidityPassed = false;
    reasons.push(`Bid-ask spread too wide (${spreadPct}% > ${maxSpread}%).`);
  }
  if (contract.volume < minVol) {
    liquidityPassed = false;
    reasons.push(`Insufficient option volume (${contract.volume} < ${minVol}).`);
  }
  if (contract.openInterest < minOi) {
    liquidityPassed = false;
    reasons.push(`Insufficient open interest (${contract.openInterest} < ${minOi}).`);
  }
  if (requiredCapital > params.availableCapital) {
    liquidityPassed = false;
    reasons.push(`1-lot premium (₹${requiredCapital}) exceeds available capital.`);
  }
  if (Math.abs(greeks.delta) < 0.25) {
    reasons.push(`Low option delta (${greeks.delta}); contract is far OTM.`);
  }

  let action: OptionEvaluationResult['action'] = 'WAIT';
  if (liquidityPassed && Math.abs(greeks.delta) >= 0.25) {
    if (params.underlyingBias === 'BULLISH' && contract.optionType === 'CE') {
      action = 'BUY CE';
      reasons.push('Underlying bullish alignment with liquid ATM/ITM Call contract.');
    } else if (params.underlyingBias === 'BEARISH' && contract.optionType === 'PE') {
      action = 'BUY PE';
      reasons.push('Underlying bearish alignment with liquid ATM/ITM Put contract.');
    } else if (params.underlyingBias === 'BEARISH' && contract.optionType === 'CE') {
      action = 'EXIT CE';
      reasons.push('Underlying turned bearish; exit Call exposure.');
    } else if (params.underlyingBias === 'BULLISH' && contract.optionType === 'PE') {
      action = 'EXIT PE';
      reasons.push('Underlying turned bullish; exit Put exposure.');
    }
  }

  return {
    action,
    tradingSymbol: contract.tradingSymbol,
    greeksSource,
    greeks,
    spreadPct,
    requiredCapital,
    liquidityPassed,
    reasons,
  };
}
