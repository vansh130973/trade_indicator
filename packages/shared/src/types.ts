export type Timeframe = 'M1' | 'M3' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1' | 'W1';

export type TradingMode = 'SCALPING' | 'INTRADAY' | 'SWING' | 'POSITIONAL';

export type MarketSegment =
  | 'EQUITY'
  | 'INDEX'
  | 'EQUITY_FUTURES'
  | 'INDEX_FUTURES'
  | 'STOCK_OPTIONS'
  | 'INDEX_OPTIONS'
  | 'CRYPTO'
  | 'FOREX'
  | 'COMMODITY';

export type SignalType =
  | 'LONG_ENTRY'
  | 'SHORT_ENTRY'
  | 'LONG_EXIT'
  | 'SHORT_EXIT'
  | 'HOLD'
  | 'WAIT';

export type SignalLabel = 'BUY' | 'SELL' | 'EXIT' | 'HOLD' | 'WAIT';

export type ScoreClassification =
  | 'WEAK'
  | 'NEUTRAL'
  | 'MODERATE'
  | 'STRONG'
  | 'VERY_STRONG';

export type MarketConditionType =
  | 'BULLISH_TREND'
  | 'BEARISH_TREND'
  | 'SIDEWAYS_MARKET'
  | 'HIGH_VOLATILITY'
  | 'LOW_VOLATILITY'
  | 'BREAKOUT'
  | 'CONSOLIDATION'
  | 'INSUFFICIENT_LIQUIDITY'
  | 'INSUFFICIENT_DATA'
  | 'MARKET_CLOSED';

export type DataSourceMode = 'DEMO' | 'LIVE' | 'VERIFIED_HISTORICAL' | 'SYNTHETIC_FIXTURE';

export interface Candle {
  timestamp: number; // UTC epoch milliseconds (candle open time)
  actualCloseTimestamp?: number; // UTC epoch milliseconds (actual session-aware candle close time)
  expectedComponentCount?: number;
  actualComponentCount?: number;
  missingComponentCount?: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  openInterest?: number;
  isConfirmed: boolean;
  dataSource?: DataSourceMode;
}

export interface InstrumentSpec {
  id: string;
  exchangeCode: string;
  symbol: string;
  tradingSymbol: string;
  name: string;
  segment: MarketSegment;
  instrumentToken?: string;
  tickSize: number;
  lotSize: number;
  expiryDate?: string;
  strikePrice?: number;
  optionType?: 'CE' | 'PE';
  underlying?: string;
  shortable: boolean;
  hasVolume: boolean;
  hasVwap: boolean;
  timezone: string;
  currency: string;
}

export interface StrategyWeights {
  emaTrend: number;
  rsiMomentum: number;
  macdConfirmation: number;
  supertrend: number;
  vwap: number;
  volumeConfirmation: number;
  supportResistance: number;
  higherTimeframeTrend: number;
}

export interface IndicatorParameters {
  emaFast: number;
  emaMid: number;
  emaSlow: number;
  emaTrend: number;
  rsiLength: number;
  rsiBullMin: number;
  rsiBullMax: number;
  rsiBearMin: number;
  rsiBearMax: number;
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  supertrendAtrLength: number;
  supertrendMultiplier: number;
  adxLength: number;
  adxMinTrend: number;
  atrLength: number;
  bbLength: number;
  bbStdDev: number;
  relVolLength: number;
  relVolMin: number;
  pivotLeft: number;
  pivotRight: number;
}

export interface StrategyFilterConfig {
  requireCandleConfirmed: boolean;
  requireHtfConfirmation: boolean;
  blockSidewaysMarket: boolean;
  blockLowLiquidity: boolean;
  blockOpeningMinutes: number;
  maxAtrPctVolatility: number;
  allowShort: boolean;
}

export interface StrategySpec {
  version: string;
  tradingMode: TradingMode;
  chartTimeframe: Timeframe;
  higherTimeframe: Timeframe;
  weights: StrategyWeights;
  indicators: IndicatorParameters;
  filters: StrategyFilterConfig;
  minScore: number;
  minScoreGap: number;
  minRiskReward: number;
  slMethod: 'ATR' | 'SWING' | 'PERCENTAGE';
  atrSlMultiplier: number;
  pctStopLoss: number;
}

export interface ComponentScore {
  component: string;
  weight: number;
  bullishPts: number;
  bearishPts: number;
  passed: boolean;
  reason: string;
  values?: Record<string, number | string | boolean | null>;
}

export interface EvaluatedSignal {
  signalType: SignalType;
  displayLabel: SignalLabel;
  candleTimestamp: number;
  detectedAt: number;
  bullishScore: number;
  bearishScore: number;
  selectedScore: number;
  scoreClassification: ScoreClassification;
  marketCondition: MarketConditionType;
  entryPrice: number;
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  target3: number | null;
  riskRewardRatio: number | null;
  confirmations: ComponentScore[];
  explanation: string;
  strategyVersion: string;
  timeframe: Timeframe;
  higherTimeframe: Timeframe;
  dataSource: DataSourceMode;
  disclaimer: string;
}
