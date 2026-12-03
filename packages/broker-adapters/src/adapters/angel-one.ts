import WebSocket from 'ws';
import {
  createLogger,
  TIMEFRAME_MS,
  type Candle,
  type InstrumentSpec,
  type Timeframe,
} from '@tradepulse/shared';
import {
  resampleCandles,
  sanitizeAndDeduplicateCandles,
} from '@tradepulse/market-data';
import { AngelOneCandleResponseSchema, AngelOneLoginResponseSchema } from '@tradepulse/validation';
import type {
  BrokerAdapter,
  BrokerCapabilities,
  BrokerCredentials,
  BrokerHealth,
  BrokerSessionTokens,
  HistoricalCandleRequest,
  LiveQuote,
} from '../interface.js';
import { TokenBucketRateLimiter } from '../rate-limiter.js';
import { generateTotp } from '../totp.js';
import { HistoricalRequestError, HistoricalRequestGate, fetchHistoricalJson } from './historical-http.js';

const ANGEL_REST_BASE = 'https://apiconnect.angelone.in';
const ANGEL_WS_URL = 'wss://smartapisocket.angelone.in/smart-stream';
const ANGEL_SCRIP_MASTER_URL = 'https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json';

const TIMEFRAME_TO_ANGEL_INTERVAL: Record<Timeframe, string> = {
  M1: 'ONE_MINUTE',
  M3: 'THREE_MINUTE',
  M5: 'FIVE_MINUTE',
  M15: 'FIFTEEN_MINUTE',
  M30: 'THIRTY_MINUTE',
  H1: 'ONE_HOUR',
  H4: 'ONE_HOUR', // Angel One natively supports up to ONE_HOUR intraday; aggregate H4 from H1
  D1: 'ONE_DAY',
  W1: 'ONE_DAY',
};

function formatAngelDate(utcMs: number): string {
  const ist = new Date(utcMs + 5.5 * 3600_000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

export interface SmartStreamParsedTick {
  mode: number;
  exchangeType: number;
  token: string;
  ltp: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
  openInterest?: number;
  timestamp: number;
}

/**
 * Parses Angel One SmartAPI WebSocket v2 Little-Endian binary packets.
 * Prices in SmartAPI binary packets are scaled in paise (divided by 100).
 */
export function parseSmartStreamBinaryPacket(buf: Buffer): SmartStreamParsedTick | null {
  if (buf.length < 51) return null;
  const mode = buf.readInt8(0);
  const exchangeType = buf.readInt8(1);
  const rawToken = buf.subarray(2, 27).toString('utf8').replace(/\0/g, '').trim();
  const exchangeTimestamp = Number(buf.readBigInt64LE(35));
  const ltp = buf.readInt32LE(43) / 100;

  if (!rawToken || !Number.isFinite(ltp) || ltp <= 0) return null;

  if (mode === 1 || buf.length < 123) {
    return {
      mode,
      exchangeType,
      token: rawToken,
      ltp,
      timestamp: exchangeTimestamp > 0 ? exchangeTimestamp : Date.now(),
    };
  }

  // Mode 2 (Quote) / Mode 3 (Snap Quote) standard offsets
  const volume = Number(buf.readBigInt64LE(67));
  const open = buf.readInt32LE(91) / 100;
  const high = buf.readInt32LE(99) / 100;
  const low = buf.readInt32LE(107) / 100;
  const close = buf.readInt32LE(115) / 100;
  const openInterest = buf.length >= 139 ? Number(buf.readBigInt64LE(131)) : undefined;

  return {
    mode,
    exchangeType,
    token: rawToken,
    ltp,
    open,
    high,
    low,
    close,
    volume,
    openInterest,
    timestamp: exchangeTimestamp > 0 ? exchangeTimestamp : Date.now(),
  };
}

export class AngelOneSmartApiAdapter implements BrokerAdapter {
  readonly provider = 'ANGEL_ONE';
  private readonly logger = createLogger('angel-one-adapter');
  private readonly quoteLimiter = new TokenBucketRateLimiter(8);
  private readonly historicalGate = new HistoricalRequestGate();

  private credentials: BrokerCredentials | null = null;
  private tokens: BrokerSessionTokens | null = null;
  private ws: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private isClosing = false;
  private subscribed = new Map<string, { exchangeType: number; token: string }>();
  private lastTickKey = new Map<string, number>();
  private health: BrokerHealth = {
    connected: false,
    wsConnected: false,
    lastHeartbeatAt: null,
    lastError: null,
    subscribedTokensCount: 0,
  };

  getCapabilities(): BrokerCapabilities {
    return {
      provider: this.provider,
      readOnly: true,
      historicalCandles: true,
      websocketStreaming: true,
      optionChain: true,
      optionGreeks: true,
      maxSubscriptionsPerSession: 1000,
      rateLimits: {
        quotesPerSec: 10,
        historicalPerSec: 3,
      },
    };
  }

  private buildHeaders(withAuth = true): Record<string, string> {
    if (!this.credentials) throw new Error('Angel One credentials not initialized');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': '127.0.0.1',
      'X-ClientPublicIP': '127.0.0.1',
      'X-MACAddress': '00:00:00:00:00:00',
      'X-PrivateKey': this.credentials.apiKey,
    };
    if (withAuth && this.tokens?.jwtToken) {
      headers['Authorization'] = `Bearer ${this.tokens.jwtToken}`;
    }
    return headers;
  }

  async authenticate(credentials: BrokerCredentials): Promise<BrokerSessionTokens> {
    if (!credentials.mpin || !credentials.totpSecret) {
      throw new Error('Angel One SmartAPI requires clientCode, apiKey, mpin, and totpSecret.');
    }
    this.credentials = credentials;
    const totp = generateTotp(credentials.totpSecret);

    const res = await fetch(`${ANGEL_REST_BASE}/rest/auth/angelbroking/user/v1/loginByPassword`, {
      method: 'POST',
      headers: this.buildHeaders(false),
      body: JSON.stringify({
        clientcode: credentials.clientCode,
        password: credentials.mpin,
        totp,
      }),
    });

    const json = await res.json();
    const parsed = AngelOneLoginResponseSchema.parse(json);
    if (!parsed.status || !parsed.data) {
      this.health.lastError = parsed.message;
      throw new Error(`Angel One login failed: ${parsed.message}`);
    }

    this.tokens = {
      jwtToken: parsed.data.jwtToken,
      refreshToken: parsed.data.refreshToken,
      feedToken: parsed.data.feedToken,
      expiresAt: Date.now() + 20 * 3600_000,
    };
    this.health.connected = true;
    this.health.lastError = null;
    this.logger.info({ clientCode: credentials.clientCode }, 'Authenticated Angel One SmartAPI session');
    return this.tokens;
  }

  async refreshSession(): Promise<BrokerSessionTokens> {
    if (!this.tokens?.refreshToken) {
      if (this.credentials) return this.authenticate(this.credentials);
      throw new Error('No Angel One refresh token or credentials available.');
    }
    const res = await fetch(`${ANGEL_REST_BASE}/rest/auth/angelbroking/jwt/v1/generateTokens`, {
      method: 'POST',
      headers: this.buildHeaders(true),
      body: JSON.stringify({ refreshToken: this.tokens.refreshToken }),
    });
    const parsed = AngelOneLoginResponseSchema.parse(await res.json());
    if (!parsed.status || !parsed.data) {
      throw new Error(`Angel One token refresh failed: ${parsed.message}`);
    }
    this.tokens = {
      jwtToken: parsed.data.jwtToken,
      refreshToken: parsed.data.refreshToken,
      feedToken: parsed.data.feedToken,
      expiresAt: Date.now() + 20 * 3600_000,
    };
    return this.tokens;
  }

  async discoverInstruments(query: string, exchange?: string): Promise<InstrumentSpec[]> {
    const res = await fetch(ANGEL_SCRIP_MASTER_URL);
    if (!res.ok) {
      throw new Error(`Failed to fetch Angel One scrip master: HTTP ${res.status}`);
    }
    const rows = (await res.json()) as Array<{
      token: string;
      symbol: string;
      name: string;
      expiry: string;
      strike: string;
      lotsize: string;
      instrumenttype: string;
      exch_seg: string;
      tick_size: string;
    }>;

    const q = query.trim().toUpperCase();
    const matches = rows
      .filter((r) => {
        if (exchange && r.exch_seg !== exchange) return false;
        return r.symbol.toUpperCase().includes(q) || r.name.toUpperCase().includes(q);
      })
      .slice(0, 50);

    return matches.map((r) => ({
      id: `${r.exch_seg}:${r.token}`,
      exchangeCode: r.exch_seg,
      symbol: r.name,
      tradingSymbol: r.symbol,
      name: r.name,
      segment: r.instrumenttype === 'OPTIDX' ? 'INDEX_OPTIONS' : r.instrumenttype === 'OPTSTK' ? 'STOCK_OPTIONS' : 'EQUITY',
      instrumentToken: r.token,
      tickSize: Number(r.tick_size) > 0 ? Number(r.tick_size) / 100 : 0.05,
      lotSize: Math.max(1, Number(r.lotsize) || 1),
      expiryDate: r.expiry || undefined,
      strikePrice: Number(r.strike) > 0 ? Number(r.strike) / 100 : undefined,
      shortable: r.exch_seg === 'NSE' || r.exch_seg === 'NFO',
      hasVolume: r.instrumenttype !== 'AMXIDX',
      hasVwap: r.instrumenttype !== 'AMXIDX',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    }));
  }

  async getHistoricalCandles(req: HistoricalCandleRequest): Promise<Candle[]> {
    if (req.fromUtcMs >= req.toUtcMs) {
      throw new Error('Historical candle request requires fromUtcMs < toUtcMs.');
    }
    if (this.tokens && Date.now() >= this.tokens.expiresAt - 60_000) {
      await this.refreshSession();
    }

    const maxDaysByTf: Record<Timeframe, number> = {
      M1: 30,
      M3: 60,
      M5: 90,
      M15: 150,
      M30: 180,
      H1: 250,
      H4: 250,
      D1: 1500,
      W1: 1500,
    };
    const chunkMs = maxDaysByTf[req.timeframe] * 24 * 3600_000;
    const allCandles: Candle[] = [];

    for (let cursor = req.fromUtcMs; cursor < req.toUtcMs; cursor += chunkMs) {
      const chunkEnd = Math.min(req.toUtcMs, cursor + chunkMs);
      const json = await fetchHistoricalJson(
        () => fetch(`${ANGEL_REST_BASE}/rest/secure/angelbroking/historical/v1/getCandleData`, {
          method: 'POST',
          headers: this.buildHeaders(true),
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({
            exchange: req.exchange,
            symboltoken: req.symbolToken,
            interval: TIMEFRAME_TO_ANGEL_INTERVAL[req.timeframe],
            fromdate: formatAngelDate(cursor),
            todate: formatAngelDate(chunkEnd),
          }),
        }),
        () => this.historicalGate.acquire(),
      );
      const result = AngelOneCandleResponseSchema.safeParse(json);
      if (!result.success) throw new HistoricalRequestError('INVALID_SCHEMA');
      const parsed = result.data;
      if (!parsed.status || !parsed.data) {
        throw new HistoricalRequestError('BROKER_REJECTED');
      }

      const sourceTf: Timeframe =
        req.timeframe === 'H4' ? 'H1' : req.timeframe === 'W1' ? 'D1' : req.timeframe;
      const sourceIntervalMs = TIMEFRAME_MS[sourceTf];
      const nowMs = Date.now();

      for (const [tsIso, open, high, low, close, volume] of parsed.data) {
        const candleTs = Date.parse(tsIso);
        if (!Number.isFinite(candleTs) || candleTs <= 0 || candleTs > nowMs + 60_000) {
          this.logger.warn({ tsIso }, 'Skipping invalid or future Angel One candle timestamp');
          continue;
        }
        // Derive confirmation from actual close time and exchange session boundaries, never unconditionally true
        const istDate = new Date(candleTs + 5.5 * 3600_000);
        const isIndianEq = req.exchange === 'NSE' || req.exchange === 'BSE' || req.exchange === 'NFO';
        const sessionCloseMs = isIndianEq
          ? Date.UTC(istDate.getUTCFullYear(), istDate.getUTCMonth(), istDate.getUTCDate(), 10, 0, 0, 0)
          : candleTs + sourceIntervalMs;
        let bucketCloseMs = candleTs + sourceIntervalMs;
        if (sourceIntervalMs >= TIMEFRAME_MS.D1) {
          bucketCloseMs = sessionCloseMs;
        } else if (isIndianEq && candleTs < sessionCloseMs) {
          bucketCloseMs = Math.min(bucketCloseMs, sessionCloseMs);
        }
        allCandles.push({
          timestamp: candleTs,
          open,
          high,
          low,
          close,
          volume,
          isConfirmed: nowMs >= bucketCloseMs,
          dataSource: 'LIVE',
        });
      }
    }

    const clean = sanitizeAndDeduplicateCandles(allCandles).candles;
    if (req.timeframe === 'H4' || req.timeframe === 'W1') {
      return resampleCandles(clean, req.timeframe, Date.now(), {
        exchangeCode: req.exchange,
        sourceIntervalMs: TIMEFRAME_MS[req.timeframe === 'H4' ? 'H1' : 'D1'],
      });
    }
    return clean;
  }

  async getLiveQuotes(
    instruments: Array<{ exchange: string; symbolToken: string; tradingSymbol: string }>,
  ): Promise<LiveQuote[]> {
    await this.quoteLimiter.acquire();
    const exchangeTokens: Record<string, string[]> = {};
    for (const inst of instruments) {
      exchangeTokens[inst.exchange] ??= [];
      exchangeTokens[inst.exchange].push(inst.symbolToken);
    }

    const res = await fetch(`${ANGEL_REST_BASE}/rest/secure/angelbroking/market/v1/quote/`, {
      method: 'POST',
      headers: this.buildHeaders(true),
      body: JSON.stringify({ mode: 'FULL', exchangeTokens }),
    });

    const json = (await res.json()) as {
      status: boolean;
      message: string;
      data?: {
        fetched?: Array<{
          exchange: string;
          tradingSymbol: string;
          symbolToken: string;
          ltp: number;
          open: number;
          high: number;
          low: number;
          close: number;
          tradeVolume: number;
          opnInterest?: number;
        }>;
      };
    };

    if (!json.status || !json.data?.fetched) {
      throw new Error(`Angel One quote fetch failed: ${json.message}`);
    }

    const now = Date.now();
    return json.data.fetched.map((q) => ({
      symbol: q.tradingSymbol,
      tradingSymbol: q.tradingSymbol,
      exchange: q.exchange,
      ltp: q.ltp,
      open: q.open,
      high: q.high,
      low: q.low,
      close: q.close,
      volume: q.tradeVolume,
      openInterest: q.opnInterest,
      timestamp: now,
      dataSource: 'LIVE',
    }));
  }

  async getOptionGreeks(underlying: string, expiryDate: string) {
    await this.quoteLimiter.acquire();
    const res = await fetch(`${ANGEL_REST_BASE}/rest/secure/angelbroking/marketData/v1/optionGreek`, {
      method: 'POST',
      headers: this.buildHeaders(true),
      body: JSON.stringify({ name: underlying, expirydate: expiryDate }),
    });
    return res.json();
  }

  async connectWebSocket(
    onTick: (quote: LiveQuote) => void,
    onStatusChange: (status: { connected: boolean; error?: string }) => void,
  ): Promise<void> {
    if (!this.credentials || !this.tokens) {
      throw new Error('Authenticate Angel One session before connecting WebSocket.');
    }
    this.isClosing = false;

    const openSocket = () => {
      const ws = new WebSocket(ANGEL_WS_URL, {
        headers: {
          Authorization: this.tokens!.jwtToken,
          'x-api-key': this.credentials!.apiKey,
          'x-client-code': this.credentials!.clientCode,
          'x-feed-token': this.tokens!.feedToken,
        },
      });
      this.ws = ws;

      ws.on('open', () => {
        this.reconnectAttempts = 0;
        this.health.wsConnected = true;
        this.health.lastHeartbeatAt = Date.now();
        this.health.lastError = null;
        onStatusChange({ connected: true });

        // Re-subscribe existing tokens on reconnect
        if (this.subscribed.size > 0) {
          void this.subscribe(Array.from(this.subscribed.values()));
        }

        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send('ping');
            this.health.lastHeartbeatAt = Date.now();
          }
        }, 25_000);
      });

      ws.on('message', (data: WebSocket.RawData) => {
        if (typeof data === 'string' || data.toString() === 'pong') {
          this.health.lastHeartbeatAt = Date.now();
          return;
        }
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        const tick = parseSmartStreamBinaryPacket(buf);
        if (!tick) return;

        const nowMs = Date.now();
        if (
          !Number.isFinite(tick.timestamp) ||
          tick.timestamp <= 0 ||
          tick.timestamp > nowMs + 60_000 ||
          !Number.isFinite(tick.ltp) ||
          tick.ltp <= 0
        ) {
          this.logger.warn({ token: tick.token, ts: tick.timestamp, ltp: tick.ltp }, 'Rejected invalid/future WS tick');
          return;
        }

        // Reject duplicate AND stale out-of-order ticks
        const prevTs = this.lastTickKey.get(tick.token);
        if (prevTs !== undefined && tick.timestamp <= prevTs) return;
        this.lastTickKey.set(tick.token, tick.timestamp);

        onTick({
          symbol: tick.token,
          tradingSymbol: tick.token,
          exchange: tick.exchangeType === 2 ? 'NFO' : 'NSE',
          ltp: tick.ltp,
          open: tick.open ?? tick.ltp,
          high: tick.high ?? tick.ltp,
          low: tick.low ?? tick.ltp,
          close: tick.close ?? tick.ltp,
          volume: tick.volume ?? 0,
          openInterest: tick.openInterest,
          timestamp: tick.timestamp,
          dataSource: 'LIVE',
        });
      });

      ws.on('close', () => {
        this.health.wsConnected = false;
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        onStatusChange({ connected: false });
        if (!this.isClosing) {
          const delayMs = Math.min(30_000, 1000 * 2 ** this.reconnectAttempts);
          this.reconnectAttempts++;
          setTimeout(openSocket, delayMs);
        }
      });

      ws.on('error', (err) => {
        this.health.lastError = err.message;
        onStatusChange({ connected: false, error: err.message });
      });
    };

    openSocket();
  }

  async subscribe(tokens: Array<{ exchangeType: number; token: string }>): Promise<void> {
    if (this.subscribed.size + tokens.length > 1000) {
      throw new Error('Angel One WebSocket limit exceeded (max 1000 token subscriptions per session).');
    }
    for (const t of tokens) {
      this.subscribed.set(`${t.exchangeType}:${t.token}`, t);
    }
    this.health.subscribedTokensCount = this.subscribed.size;

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const grouped = new Map<number, string[]>();
      for (const t of tokens) {
        grouped.set(t.exchangeType, [...(grouped.get(t.exchangeType) ?? []), t.token]);
      }
      this.ws.send(
        JSON.stringify({
          correlationID: `tp-${Date.now()}`,
          action: 1,
          params: {
            mode: 2,
            tokenList: Array.from(grouped.entries()).map(([exchangeType, tokenList]) => ({
              exchangeType,
              tokens: tokenList,
            })),
          },
        }),
      );
    }
  }

  async unsubscribe(tokens: Array<{ exchangeType: number; token: string }>): Promise<void> {
    for (const t of tokens) {
      this.subscribed.delete(`${t.exchangeType}:${t.token}`);
    }
    this.health.subscribedTokensCount = this.subscribed.size;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const grouped = new Map<number, string[]>();
      for (const t of tokens) {
        grouped.set(t.exchangeType, [...(grouped.get(t.exchangeType) ?? []), t.token]);
      }
      this.ws.send(
        JSON.stringify({
          correlationID: `tp-unsub-${Date.now()}`,
          action: 0,
          params: {
            mode: 2,
            tokenList: Array.from(grouped.entries()).map(([exchangeType, tokenList]) => ({
              exchangeType,
              tokens: tokenList,
            })),
          },
        }),
      );
    }
  }

  async disconnect(): Promise<void> {
    this.isClosing = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.health.connected = false;
    this.health.wsConnected = false;
  }

  getHealth(): BrokerHealth {
    return { ...this.health };
  }
}
