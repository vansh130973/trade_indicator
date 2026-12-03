import type { Candle, DataSourceMode, InstrumentSpec, Timeframe } from '@tradepulse/shared';

export interface BrokerCredentials {
  apiKey: string;
  clientCode: string;
  mpin?: string;
  totpSecret?: string;
  apiSecret?: string;
  accessToken?: string;
}

export interface BrokerSessionTokens {
  jwtToken: string;
  refreshToken: string;
  feedToken: string;
  expiresAt: number;
}

export interface LiveQuote {
  symbol: string;
  tradingSymbol: string;
  exchange: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  openInterest?: number;
  timestamp: number;
  dataSource: DataSourceMode;
}

export interface BrokerCapabilities {
  provider: string;
  readOnly: true; // Order execution intentionally not supported
  historicalCandles: boolean;
  websocketStreaming: boolean;
  optionChain: boolean;
  optionGreeks: boolean;
  maxSubscriptionsPerSession: number;
  rateLimits: {
    quotesPerSec: number;
    historicalPerSec: number;
  };
}

export interface BrokerHealth {
  connected: boolean;
  wsConnected: boolean;
  lastHeartbeatAt: number | null;
  lastError: string | null;
  subscribedTokensCount: number;
}

export interface HistoricalCandleRequest {
  exchange: string;
  symbolToken: string;
  tradingSymbol: string;
  timeframe: Timeframe;
  fromUtcMs: number;
  toUtcMs: number;
}

export interface BrokerAdapter {
  readonly provider: string;
  getCapabilities(): BrokerCapabilities;
  authenticate(credentials: BrokerCredentials): Promise<BrokerSessionTokens>;
  refreshSession(): Promise<BrokerSessionTokens>;
  discoverInstruments(query: string, exchange?: string): Promise<InstrumentSpec[]>;
  getHistoricalCandles(req: HistoricalCandleRequest): Promise<Candle[]>;
  getLiveQuotes(instruments: Array<{ exchange: string; symbolToken: string; tradingSymbol: string }>): Promise<LiveQuote[]>;
  connectWebSocket(
    onTick: (quote: LiveQuote) => void,
    onStatusChange: (status: { connected: boolean; error?: string }) => void,
  ): Promise<void>;
  subscribe(tokens: Array<{ exchangeType: number; token: string }>): Promise<void>;
  unsubscribe(tokens: Array<{ exchangeType: number; token: string }>): Promise<void>;
  disconnect(): Promise<void>;
  getHealth(): BrokerHealth;
}
