import type { AngelOneSmartApiAdapter, LiveQuote } from '@tradepulse/broker-adapters';
import {
  createLogger,
  floorTimestampToTimeframe,
  TIMEFRAME_MS,
  type Candle,
  type InstrumentSpec,
  type Timeframe,
} from '@tradepulse/shared';
import type { PlatformRepository } from '../repositories/types.js';

interface ActiveBucket {
  bucketTs: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  openInterest?: number;
}

export interface IngestTickResult {
  confirmedCandle: Candle | null;
  buildingCandle: Candle | null;
  rejectedReason?: string;
}

function getExchangeDayKey(utcMs: number): string {
  const ist = new Date(utcMs + 5.5 * 3600_000);
  return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Aggregates live incoming ticks into time-aligned OHLCV candles.
 * A candle is marked `isConfirmed: true` ONLY after its bucket close time has elapsed.
 */
export class LiveCandleAggregator {
  private readonly activeBuckets = new Map<string, ActiveBucket>();
  private readonly lastTickTime = new Map<string, number>();
  private readonly lastCumulativeVol = new Map<string, { dayKey: string; cumVol: number }>();

  ingestTick(
    symbolKey: string,
    timeframe: Timeframe,
    quote: LiveQuote,
    nowMs = Date.now(),
  ): IngestTickResult {
    if (
      !Number.isFinite(quote.timestamp) ||
      quote.timestamp <= 0 ||
      quote.timestamp > nowMs + 60_000
    ) {
      return { confirmedCandle: null, buildingCandle: null, rejectedReason: 'INVALID_OR_FUTURE_TIMESTAMP' };
    }
    if (!Number.isFinite(quote.ltp) || quote.ltp <= 0) {
      return { confirmedCandle: null, buildingCandle: null, rejectedReason: 'INVALID_PRICE' };
    }
    if (!Number.isFinite(quote.volume) || quote.volume < 0) {
      return { confirmedCandle: null, buildingCandle: null, rejectedReason: 'INVALID_VOLUME' };
    }

    const bucketTs = floorTimestampToTimeframe(quote.timestamp, timeframe);
    const key = `${symbolKey}:${timeframe}`;
    const prevTickTs = this.lastTickTime.get(key);
    if (prevTickTs !== undefined && quote.timestamp < prevTickTs) {
      return { confirmedCandle: null, buildingCandle: null, rejectedReason: 'STALE_OUT_OF_ORDER_TICK' };
    }

    const existing = this.activeBuckets.get(key);
    if (existing && bucketTs < existing.bucketTs) {
      return { confirmedCandle: null, buildingCandle: null, rejectedReason: 'STALE_OLDER_BUCKET_TICK' };
    }

    // Deduplicate identical replay ticks (same timestamp + price + cumulative volume)
    const dayKey = getExchangeDayKey(quote.timestamp);
    const prevCum = this.lastCumulativeVol.get(key);
    if (
      prevTickTs === quote.timestamp &&
      existing &&
      existing.close === quote.ltp &&
      prevCum?.dayKey === dayKey &&
      prevCum.cumVol === quote.volume
    ) {
      return {
        confirmedCandle: null,
        buildingCandle: {
          timestamp: existing.bucketTs,
          open: existing.open,
          high: existing.high,
          low: existing.low,
          close: existing.close,
          volume: existing.volume,
          openInterest: existing.openInterest,
          isConfirmed: false,
          dataSource: 'LIVE',
        },
        rejectedReason: 'DUPLICATE_TICK',
      };
    }

    // Convert cumulative day exchange volume into actual per-candle delta volume
    let deltaVolume = quote.volume;
    if (prevCum && prevCum.dayKey === dayKey) {
      deltaVolume = quote.volume >= prevCum.cumVol ? quote.volume - prevCum.cumVol : quote.volume;
    }
    this.lastCumulativeVol.set(key, { dayKey, cumVol: quote.volume });
    this.lastTickTime.set(key, quote.timestamp);
    this.lastTickTime.set(symbolKey, quote.timestamp);

    let confirmedCandle: Candle | null = null;

    if (existing && existing.bucketTs < bucketTs) {
      confirmedCandle = {
        timestamp: existing.bucketTs,
        open: existing.open,
        high: existing.high,
        low: existing.low,
        close: existing.close,
        volume: existing.volume,
        openInterest: existing.openInterest,
        isConfirmed: true,
        dataSource: 'LIVE',
      };
      this.activeBuckets.delete(key);
    }

    const current = this.activeBuckets.get(key);
    if (!current || current.bucketTs !== bucketTs) {
      const next: ActiveBucket = {
        bucketTs,
        open: quote.ltp,
        high: quote.ltp,
        low: quote.ltp,
        close: quote.ltp,
        volume: deltaVolume,
        openInterest: quote.openInterest,
      };
      this.activeBuckets.set(key, next);
      return {
        confirmedCandle,
        buildingCandle: {
          timestamp: next.bucketTs,
          open: next.open,
          high: next.high,
          low: next.low,
          close: next.close,
          volume: next.volume,
          openInterest: next.openInterest,
          isConfirmed: false,
          dataSource: 'LIVE',
        },
      };
    }

    current.high = Math.max(current.high, quote.ltp);
    current.low = Math.min(current.low, quote.ltp);
    current.close = quote.ltp;
    current.volume += deltaVolume;
    if (quote.openInterest !== undefined) current.openInterest = quote.openInterest;

    return {
      confirmedCandle,
      buildingCandle: {
        timestamp: current.bucketTs,
        open: current.open,
        high: current.high,
        low: current.low,
        close: current.close,
        volume: current.volume,
        openInterest: current.openInterest,
        isConfirmed: false,
        dataSource: 'LIVE',
      },
    };
  }

  flushClosedBuckets(timeframe: Timeframe, nowMs = Date.now()): Array<{ symbolKey: string; candle: Candle }> {
    const interval = TIMEFRAME_MS[timeframe];
    const closed: Array<{ symbolKey: string; candle: Candle }> = [];
    for (const [key, bucket] of this.activeBuckets.entries()) {
      if (nowMs >= bucket.bucketTs + interval) {
        const symbolKey = key.split(':')[0];
        closed.push({
          symbolKey,
          candle: {
            timestamp: bucket.bucketTs,
            open: bucket.open,
            high: bucket.high,
            low: bucket.low,
            close: bucket.close,
            volume: bucket.volume,
            openInterest: bucket.openInterest,
            isConfirmed: true,
            dataSource: 'LIVE',
          },
        });
        this.activeBuckets.delete(key);
      }
    }
    return closed;
  }

  isDataFresh(symbolKey: string, maxStaleMs = 90_000, nowMs = Date.now()): boolean {
    const last = this.lastTickTime.get(symbolKey);
    if (last === undefined || !Number.isFinite(last)) return false;
    if (last > nowMs + 60_000) return false;
    return nowMs - last <= maxStaleMs;
  }

  getLastTickAgeMs(symbolKey: string, nowMs = Date.now()): number | null {
    const last = this.lastTickTime.get(symbolKey);
    return last === undefined ? null : Math.max(0, nowMs - last);
  }
}

export function checkCandleDataFreshness(
  candles: Candle[],
  timeframe: Timeframe,
  nowMs = Date.now(),
  maxStaleMultiplier = 3,
): boolean {
  if (candles.length === 0) return false;
  const last = candles[candles.length - 1];
  if (!Number.isFinite(last.timestamp) || last.timestamp > nowMs + 60_000) {
    return false;
  }
  if (last.isConfirmed !== true) {
    return false;
  }
  const interval = TIMEFRAME_MS[timeframe];
  const ageMs = nowMs - (last.timestamp + interval);
  return ageMs >= -60_000 && ageMs <= interval * maxStaleMultiplier;
}

export class LiveMarketPipeline {
  private readonly logger = createLogger('live-market-pipeline');
  private readonly aggregator = new LiveCandleAggregator();
  private sweepTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private latestQuotes = new Map<string, LiveQuote>();

  constructor(
    private readonly repo: PlatformRepository,
    private readonly emitEvent?: (event: string, payload: unknown) => void,
    _onConfirmedSignal?: (instrument: InstrumentSpec, signalId: string) => Promise<void>,
  ) {}

  getAggregator(): LiveCandleAggregator {
    return this.aggregator;
  }

  getLatestQuote(tradingSymbol: string): LiveQuote | null {
    return this.latestQuotes.get(tradingSymbol) ?? null;
  }

  async startWithAdapter(
    adapter: AngelOneSmartApiAdapter,
    accountId: string,
    userId: string,
    timeframe: Timeframe = 'M5',
  ): Promise<void> {
    const instruments = await this.repo.listInstruments();
    const tokenToInst = new Map<string, InstrumentSpec>();
    const tokens: Array<{ exchangeType: number; token: string }> = [];

    for (const inst of instruments) {
      if (!inst.instrumentToken) continue;
      tokenToInst.set(inst.instrumentToken, inst);
      tokens.push({
        exchangeType: inst.exchangeCode === 'BSE' ? 3 : inst.exchangeCode === 'NFO' ? 2 : 1,
        token: inst.instrumentToken,
      });
    }

    await adapter.connectWebSocket(
      (quote) => {
        const inst = tokenToInst.get(quote.symbol) ?? tokenToInst.get(quote.tradingSymbol);
        if (!inst) return;
        const normalized: LiveQuote = {
          ...quote,
          symbol: inst.symbol,
          tradingSymbol: inst.tradingSymbol,
          exchange: inst.exchangeCode,
        };
        const { confirmedCandle, rejectedReason } = this.aggregator.ingestTick(inst.tradingSymbol, timeframe, normalized);
        if (rejectedReason && rejectedReason !== 'DUPLICATE_TICK') {
          this.logger.warn({ symbol: inst.tradingSymbol, rejectedReason }, 'Ignored invalid live market tick');
          return;
        }
        if (rejectedReason !== 'DUPLICATE_TICK') {
          this.latestQuotes.set(inst.tradingSymbol, normalized);
          this.emitEvent?.('market:quote', normalized);
        }
        if (confirmedCandle) {
          void this.processConfirmedLiveCandle(inst, timeframe, confirmedCandle);
        }

        if (rejectedReason !== 'DUPLICATE_TICK') {
          const qMap = new Map([[inst.tradingSymbol, normalized.ltp]]);
          void this.repo.markPaperPositionsToMarket(userId, qMap);
        }
      },
      (status) => {
        void this.repo.updateBrokerSessionState(accountId, {
          connected: adapter.getHealth().connected,
          wsConnected: status.connected,
          lastHeartbeatAt: new Date(),
          lastError: status.error ?? null,
        });
        this.emitEvent?.(status.connected ? 'broker:connected' : 'broker:disconnected', status);
      },
    );

    if (tokens.length > 0) {
      await adapter.subscribe(tokens);
    }

    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = setInterval(() => {
      const closed = this.aggregator.flushClosedBuckets(timeframe);
      for (const item of closed) {
        const inst = instruments.find((i) => i.tradingSymbol === item.symbolKey);
        if (inst) {
          void this.processConfirmedLiveCandle(inst, timeframe, item.candle);
        }
      }
    }, 5000);

    // Periodic token refresh every 6 hours
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = setInterval(async () => {
      try {
        await adapter.refreshSession();
        await this.repo.updateBrokerSessionState(accountId, {
          connected: true,
          wsConnected: adapter.getHealth().wsConnected,
          lastHeartbeatAt: new Date(),
          lastError: null,
        });
      } catch (err) {
        this.logger.error({ err: (err as Error).message }, 'Failed to refresh Angel One session');
      }
    }, 6 * 3600_000);
  }

  private async processConfirmedLiveCandle(inst: InstrumentSpec, timeframe: Timeframe, candle: Candle): Promise<void> {
    // Aggregated WS buckets are not authoritative: the first tick can arrive mid-bucket,
    // and reconnects can leave unknown gaps. Hold persistence and automated signals until reconciliation.
    this.emitEvent?.('market:data-degraded', { symbol: inst.tradingSymbol, timeframe,
      reason: 'WS_CANDLE_RECONCILIATION_PENDING', candleTimestamp: candle.timestamp, isFresh: false });
  }

  stop(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
  }
}
