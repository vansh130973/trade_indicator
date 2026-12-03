import { generateDemoCandles } from '@tradepulse/market-data';
import type { Candle, InstrumentSpec } from '@tradepulse/shared';
import type {
  BrokerAdapter,
  BrokerCapabilities,
  BrokerCredentials,
  BrokerHealth,
  BrokerSessionTokens,
  HistoricalCandleRequest,
  LiveQuote,
} from '../interface.js';

/**
 * Explicit DEMO adapter used ONLY when MARKET_DATA_MODE=DEMO.
 * Never substitutes silently for LIVE market data.
 */
export class DemoFeedBrokerAdapter implements BrokerAdapter {
  readonly provider = 'DEMO_FEED';
  private connected = false;

  getCapabilities(): BrokerCapabilities {
    return {
      provider: this.provider,
      readOnly: true,
      historicalCandles: true,
      websocketStreaming: false,
      optionChain: true,
      optionGreeks: false,
      maxSubscriptionsPerSession: 100,
      rateLimits: { quotesPerSec: 100, historicalPerSec: 100 },
    };
  }

  async authenticate(_credentials: BrokerCredentials): Promise<BrokerSessionTokens> {
    this.connected = true;
    return {
      jwtToken: 'demo-jwt',
      refreshToken: 'demo-refresh',
      feedToken: 'demo-feed',
      expiresAt: Date.now() + 86_400_000,
    };
  }

  async refreshSession(): Promise<BrokerSessionTokens> {
    return this.authenticate({ apiKey: 'demo', clientCode: 'DEMO' });
  }

  async discoverInstruments(query: string): Promise<InstrumentSpec[]> {
    const q = query.trim().toUpperCase();
    const list: InstrumentSpec[] = [
      {
        id: 'NSE:NIFTY',
        exchangeCode: 'NSE',
        symbol: 'NIFTY 50',
        tradingSymbol: 'NIFTY',
        name: 'NIFTY 50 Index',
        segment: 'INDEX',
        instrumentToken: '99926000',
        tickSize: 0.05,
        lotSize: 75,
        shortable: false,
        hasVolume: false,
        hasVwap: false,
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      },
      {
        id: 'NSE:RELIANCE-EQ',
        exchangeCode: 'NSE',
        symbol: 'RELIANCE',
        tradingSymbol: 'RELIANCE-EQ',
        name: 'Reliance Industries Ltd',
        segment: 'EQUITY',
        instrumentToken: '2885',
        tickSize: 0.05,
        lotSize: 1,
        shortable: true,
        hasVolume: true,
        hasVwap: true,
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      },
    ];
    return q ? list.filter((i) => i.symbol.includes(q) || i.tradingSymbol.includes(q)) : list;
  }

  async getHistoricalCandles(req: HistoricalCandleRequest): Promise<Candle[]> {
    return generateDemoCandles({
      symbol: req.tradingSymbol,
      timeframe: req.timeframe,
      count: 200,
      endTimeMs: req.toUtcMs,
      exchangeCode: req.exchange,
      trendBias: 'BULLISH',
    });
  }

  async getLiveQuotes(
    instruments: Array<{ exchange: string; symbolToken: string; tradingSymbol: string }>,
  ): Promise<LiveQuote[]> {
    return instruments.map((inst) => {
      const bars = generateDemoCandles({ symbol: inst.tradingSymbol, timeframe: 'M5', count: 5 });
      const last = bars[bars.length - 1];
      return {
        symbol: inst.tradingSymbol,
        tradingSymbol: inst.tradingSymbol,
        exchange: inst.exchange,
        ltp: last.close,
        open: last.open,
        high: last.high,
        low: last.low,
        close: last.close,
        volume: last.volume,
        timestamp: last.timestamp,
        dataSource: 'DEMO',
      };
    });
  }

  async connectWebSocket(): Promise<void> {
    this.connected = true;
  }
  async subscribe(): Promise<void> {}
  async unsubscribe(): Promise<void> {}
  async disconnect(): Promise<void> {
    this.connected = false;
  }
  getHealth(): BrokerHealth {
    return {
      connected: this.connected,
      wsConnected: false,
      lastHeartbeatAt: this.connected ? Date.now() : null,
      lastError: null,
      subscribedTokensCount: 0,
    };
  }
}
