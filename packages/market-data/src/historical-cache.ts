import type { Candle, Timeframe } from '@tradepulse/shared';
import { auditIntradayCandleCoverage, validatedCandleClose } from './candles.js';

type CoverageOptions = Parameters<typeof auditIntradayCandleCoverage>[2];
export interface HistoricalCacheQuery {
  /** Non-secret provider/feed namespace, isolated per account or feed entitlement. */
  feedScope: string;
  instrumentToken: string;
  timeframe: Timeframe;
  coverage: Omit<CoverageOptions, 'nowMs'>;
}
type Audit = ReturnType<typeof auditIntradayCandleCoverage>;
export interface HistoricalCacheResult {
  candles: Candle[];
  audit: Audit;
  source: 'FETCH' | 'CACHE' | 'INCOMPLETE_COOLDOWN' | 'SHARED_REQUEST';
}
type Snapshot = Omit<HistoricalCacheResult, 'source'>;
type Entry = { snapshot: Snapshot; expiresAt: number };

function copy(s: Snapshot): Snapshot {
  return { candles: s.candles.map(c => ({ ...c })), audit: {
    ...s.audit, missingTimestamps: [...s.audit.missingTimestamps],
    duplicateTimestamps: [...s.audit.duplicateTimestamps], invalidTimestamps: [...s.audit.invalidTimestamps],
    zeroVolumeTimestamps: [...s.audit.zeroVolumeTimestamps],
  } };
}

/** Bounded process-local cache for fixed, elapsed intraday windows. No synthetic bars. */
export class HistoricalCandleCache {
  private readonly entries = new Map<string, Entry>();
  private readonly inFlight = new Map<string, Promise<Snapshot>>();
  constructor(
    private readonly ttlMs = 300_000,
    private readonly incompleteCooldownMs = 30_000,
    private readonly maxEntries = 16,
    private readonly clock: () => number = Date.now,
  ) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > 86_400_000 ||
        !Number.isSafeInteger(incompleteCooldownMs) || incompleteCooldownMs < 0 || incompleteCooldownMs > 60_000 ||
        !Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 128) {
      throw new Error('Invalid historical cache limits');
    }
  }

  async get(query: HistoricalCacheQuery, load: () => Promise<readonly Candle[]>): Promise<HistoricalCacheResult> {
    const now = this.clock();
    const { timeframe, feedScope, instrumentToken } = query;
    const opts: CoverageOptions = { ...query.coverage, nowMs: now,
      holidays: [...new Set(query.coverage.holidays ?? [])].sort(),
      shortenedCloseByDate: Object.fromEntries(Object.entries(query.coverage.shortenedCloseByDate ?? {}).sort(([a],[b]) => a.localeCompare(b))),
    };
    if (!feedScope.trim() || !instrumentToken.trim() || opts.toUtcMs > now) {
      throw new Error('Historical cache requires a feed, instrument and elapsed fixed range');
    }
    // Validate even on cache hits; reject ranges with no expected closed bars before loading.
    if (auditIntradayCandleCoverage([], timeframe, opts).expectedCount === 0) {
      throw new Error('Historical cache range has no expected closed bars');
    }
    const key = JSON.stringify([feedScope, instrumentToken, timeframe, opts.exchangeCode ?? 'NSE',
      opts.timezone ?? 'Asia/Kolkata', opts.fromUtcMs, opts.toUtcMs, opts.requireVolume ?? false,
      opts.componentIntervalMs ?? null, opts.holidays, opts.shortenedCloseByDate]);
    const old = this.entries.get(key);
    if (old && old.expiresAt > now) {
      this.entries.delete(key); this.entries.set(key, old);
      return { ...copy(old.snapshot), source: old.snapshot.audit.complete ? 'CACHE' : 'INCOMPLETE_COOLDOWN' };
    }
    this.entries.delete(key);
    const pending = this.inFlight.get(key);
    if (pending) return { ...copy(await pending), source: 'SHARED_REQUEST' };
    if (this.inFlight.size >= this.maxEntries) throw new Error('Historical cache concurrent request limit reached');
    const request = Promise.resolve().then(async (): Promise<Snapshot> => {
      const received = await load();
      const audit = auditIntradayCandleCoverage(received, timeframe, opts);
      const cutoff = Math.min(opts.toUtcMs, now);
      const excluded = new Set([...audit.invalidTimestamps, ...audit.duplicateTimestamps,
        ...(opts.requireVolume ? audit.zeroVolumeTimestamps : [])]);
      const candles = received.filter(c => {
        const close = validatedCandleClose(c, timeframe, opts);
        return c.timestamp >= opts.fromUtcMs && c.timestamp < opts.toUtcMs &&
          close !== null && close <= cutoff && c.dataSource === 'LIVE' && !excluded.has(c.timestamp);
      }).map(c => ({ ...c })).sort((a,b) => a.timestamp-b.timestamp);
      const snapshot = { candles, audit };
      const ttl = audit.complete ? this.ttlMs : this.incompleteCooldownMs;
      if (ttl > 0) {
        const finished = this.clock();
        for (const [k,v] of this.entries) if (v.expiresAt <= finished) this.entries.delete(k);
        while (this.entries.size >= this.maxEntries) {
          const first = this.entries.keys().next().value;
          if (first === undefined) break;
          this.entries.delete(first);
        }
        this.entries.set(key, { snapshot, expiresAt: finished + ttl });
      }
      return snapshot;
    });
    this.inFlight.set(key, request);
    try { return { ...copy(await request), source: 'FETCH' }; }
    finally { this.inFlight.delete(key); }
  }
}
