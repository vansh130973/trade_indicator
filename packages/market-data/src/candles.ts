import {
  TIMEFRAME_MS,
  floorTimestampToTimeframe,
  type Candle,
  type Timeframe,
} from '@tradepulse/shared';

export function isValidCandle(c: Candle): boolean {
  if (
    !Number.isSafeInteger(c.timestamp) ||
    typeof c.isConfirmed !== 'boolean' ||
    c.timestamp <= 0 ||
    !Number.isFinite(c.open) ||
    !Number.isFinite(c.high) ||
    !Number.isFinite(c.low) ||
    !Number.isFinite(c.close) ||
    !Number.isFinite(c.volume)
  ) {
    return false;
  }
  if (c.open <= 0 || c.high <= 0 || c.low <= 0 || c.close <= 0 || c.volume < 0) {
    return false;
  }
  if (c.high < Math.max(c.open, c.close) || c.low > Math.min(c.open, c.close) || c.high < c.low) {
    return false;
  }
  if (c.actualCloseTimestamp !== undefined &&
      (!Number.isSafeInteger(c.actualCloseTimestamp) || c.actualCloseTimestamp <= c.timestamp)) return false;
  const { expectedComponentCount: expected, actualComponentCount: actual, missingComponentCount: missing } = c;
  if (expected !== undefined || actual !== undefined || missing !== undefined) {
    if (expected === undefined || actual === undefined || missing === undefined ||
        ![expected, actual, missing].every(Number.isSafeInteger) ||
        expected <= 0 || actual < 0 || missing < 0 || actual + missing !== expected ||
        (c.isConfirmed && missing !== 0)) return false;
  }
  return true;
}

/**
 * Validates, sorts ascending by timestamp, and deduplicates candle arrays.
 * When duplicate timestamps exist, confirmed candles take precedence over unconfirmed ones.
 */
export function sanitizeAndDeduplicateCandles(candles: Candle[]): {
  candles: Candle[];
  droppedCount: number;
  duplicateCount: number;
} {
  let droppedCount = 0;
  let duplicateCount = 0;
  const byTs = new Map<number, Candle>();

  for (const c of candles) {
    if (!isValidCandle(c)) {
      droppedCount++;
      continue;
    }
    const existing = byTs.get(c.timestamp);
    if (!existing) {
      byTs.set(c.timestamp, c);
    } else {
      duplicateCount++;
      if (!existing.isConfirmed && c.isConfirmed) {
        byTs.set(c.timestamp, c);
      } else if (existing.isConfirmed === c.isConfirmed) {
        byTs.set(c.timestamp, c);
      }
    }
  }

  const sorted = Array.from(byTs.values()).sort((a, b) => a.timestamp - b.timestamp);
  return { candles: sorted, droppedCount, duplicateCount };
}

/**
 * Detects missing intervals between consecutive confirmed candles during continuous sessions.
 */
export function detectMissingCandleGaps(
  candles: Candle[],
  timeframe: Timeframe,
  maxAllowedGapMultiplier = 1,
): Array<{ expectedTimestamp: number; afterTimestamp: number; nextTimestamp: number }> {
  const interval = TIMEFRAME_MS[timeframe];
  const gaps: Array<{ expectedTimestamp: number; afterTimestamp: number; nextTimestamp: number }> = [];
  for (let i = 1; i < candles.length; i++) {
    const diff = candles[i].timestamp - candles[i - 1].timestamp;
    if (diff > interval * maxAllowedGapMultiplier && diff <= interval * 12) {
      for (let t = candles[i - 1].timestamp + interval; t < candles[i].timestamp; t += interval) {
        gaps.push({
          expectedTimestamp: t,
          afterTimestamp: candles[i - 1].timestamp,
          nextTimestamp: candles[i].timestamp,
        });
      }
    }
  }
  return gaps;
}

function getLocalDateParts(utcMs: number, timezone: string): {
  year: number;
  month: number;
  day: number;
  weekday: number;
  minuteOfDay: number;
  dateKey: string;
} {
  const parts = getCachedDateTimeFormatter('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(utcMs));
  const map = new Map(parts.map((p) => [p.type, p.value]));
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const year = Number(map.get('year'));
  const month = Number(map.get('month'));
  const day = Number(map.get('day'));
  const hour = Number(map.get('hour')) % 24;
  const minute = Number(map.get('minute'));
  return {
    year,
    month,
    day,
    weekday: weekdayMap[map.get('weekday') ?? 'Mon'] ?? 1,
    minuteOfDay: hour * 60 + minute,
    dateKey: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

function getIstDayBounds(utcMs: number): { sessionOpenMs: number; sessionCloseMs: number; dateKey: string } {
  const istOffsetMs = 5.5 * 3600_000;
  const istDate = new Date(utcMs + istOffsetMs);
  const y = istDate.getUTCFullYear();
  const m = istDate.getUTCMonth();
  const d = istDate.getUTCDate();
  const midnightUtc = Date.UTC(y, m, d, 0, 0, 0) - istOffsetMs;
  return {
    sessionOpenMs: midnightUtc + (9 * 60 + 15) * 60_000,
    sessionCloseMs: midnightUtc + (15 * 60 + 30) * 60_000,
    dateKey: `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
  };
}

function resolveSessionBucket(
  tsMs: number,
  targetTimeframe: Timeframe,
  exchangeCode: string,
  timezone: string,
  shortenedCloseByDate?: Record<string, string>,
  holidays: string[] = [],
): { bucketStart: number; bucketClose: number; expectedEndMs: number } {
  const bucketMs = TIMEFRAME_MS[targetTimeframe];
  const isIndianEquity = exchangeCode === 'NSE' || exchangeCode === 'BSE' || exchangeCode === 'NFO';

  if (isIndianEquity && targetTimeframe === 'W1') {
    const parts = getLocalDateParts(tsMs, timezone);
    const daysSinceMonday = (parts.weekday + 6) % 7;
    const istOffsetMs = 5.5 * 3600_000;
    const mondayIstMidnight =
      Date.UTC(parts.year, parts.month - 1, parts.day - daysSinceMonday, 0, 0, 0) - istOffsetMs;
    const weekStart = mondayIstMidnight + (9 * 60 + 15) * 60_000;
    let weekClose = mondayIstMidnight + 4 * 86_400_000 + (15 * 60 + 30) * 60_000;
    for (let wd = 4; wd >= 0; wd--) {
      const dayTs = mondayIstMidnight + wd * 86_400_000 + 12 * 3600_000;
      const dParts = getLocalDateParts(dayTs, timezone);
      if (!holidays.includes(dParts.dateKey)) {
        const bounds = getIstDayBounds(dayTs);
        weekClose = bounds.sessionCloseMs;
        if (shortenedCloseByDate?.[dParts.dateKey]) {
          const [hh, mm] = shortenedCloseByDate[dParts.dateKey].split(':').map(Number);
          weekClose = mondayIstMidnight + wd * 86_400_000 + (hh * 60 + mm) * 60_000;
        }
        break;
      }
    }
    return { bucketStart: weekStart, bucketClose: weekClose, expectedEndMs: weekClose };
  }

  if (isIndianEquity) {
    const { minuteOfDay, dateKey } = getLocalDateParts(tsMs, timezone);
    const { sessionOpenMs, sessionCloseMs } = getIstDayBounds(tsMs);
    let effectiveSessionClose = sessionCloseMs;
    if (shortenedCloseByDate?.[dateKey]) {
      const [hh, mm] = shortenedCloseByDate[dateKey].split(':').map(Number);
      const istOffsetMs = 5.5 * 3600_000;
      const istDate = new Date(tsMs + istOffsetMs);
      const midnightUtc =
        Date.UTC(istDate.getUTCFullYear(), istDate.getUTCMonth(), istDate.getUTCDate(), 0, 0, 0) - istOffsetMs;
      effectiveSessionClose = midnightUtc + (hh * 60 + mm) * 60_000;
    }

    if (targetTimeframe === 'D1') {
      return {
        bucketStart: sessionOpenMs,
        bucketClose: effectiveSessionClose,
        expectedEndMs: effectiveSessionClose,
      };
    }

    const minsFromOpen = Math.max(0, minuteOfDay - (9 * 60 + 15));
    const stepMins = bucketMs / 60_000;
    const idx = Math.floor(minsFromOpen / stepMins);
    const start = sessionOpenMs + idx * stepMins * 60_000;
    const close = Math.min(effectiveSessionClose, start + stepMins * 60_000);
    return { bucketStart: start, bucketClose: close, expectedEndMs: close };
  }

  const bucketStart = floorTimestampToTimeframe(tsMs, targetTimeframe);
  return { bucketStart, bucketClose: bucketStart + bucketMs, expectedEndMs: bucketStart + bucketMs };
}

function buildExpectedComponentTimestamps(
  bucketStart: number,
  bucketClose: number,
  sourceIntervalMs: number,
  exchangeCode: string,
  timezone: string,
  holidays: string[],
  shortenedCloseByDate?: Record<string, string>,
): number[] {
  const isIndianEquity = exchangeCode === 'NSE' || exchangeCode === 'BSE' || exchangeCode === 'NFO';
  const expected: number[] = [];
  if (bucketClose <= bucketStart) return expected;

  if (!isIndianEquity) {
    for (let ts = Math.ceil(bucketStart / sourceIntervalMs) * sourceIntervalMs; ts < bucketClose; ts += sourceIntervalMs) expected.push(ts);
    return expected;
  }
  const firstSession = getIstDayBounds(bucketStart).sessionOpenMs;
  for (let op = firstSession; op < bucketClose; op += 86_400_000) {
    const local = getLocalDateParts(op, timezone);
    if (sourceIntervalMs === TIMEFRAME_MS.W1) {
      if (local.weekday === 1 && op >= bucketStart && Array.from({ length: 5 }, (_, i) => getLocalDateParts(op + i * 86_400_000, timezone).dateKey).some(key => !holidays.includes(key))) expected.push(op);
      continue;
    }
    if (local.weekday === 0 || local.weekday === 6 || holidays.includes(local.dateKey)) continue;
    const [, close] = getSessionBounds(op, shortenedCloseByDate);
    const first = op + Math.max(0, Math.ceil((bucketStart - op) / sourceIntervalMs)) * sourceIntervalMs;
    for (let ts = first; ts < Math.min(close, bucketClose); ts += sourceIntervalMs) expected.push(ts);
  }

  return expected;
}

function getSessionBounds(ts: number, shortened?: Record<string, string>): [number, number] {
  const { sessionOpenMs, sessionCloseMs, dateKey } = getIstDayBounds(ts);
  const override = shortened?.[dateKey];
  if (!override) return [sessionOpenMs, sessionCloseMs];
  if (!/^\d{2}:\d{2}$/.test(override)) throw new Error('Invalid shortened session close');
  const [hh, mm] = override.split(':').map(Number);
  const close = sessionOpenMs + (hh * 60 + mm - 555) * 60_000;
  if (mm >= 60 || close <= sessionOpenMs || close > sessionCloseMs) throw new Error('Invalid shortened session close');
  return [sessionOpenMs, close];
}

export interface CandleCalendarOptions {
  exchangeCode?: string;
  timezone?: string;
  holidays?: string[];
  shortenedCloseByDate?: Record<string, string>;
  componentIntervalMs?: number;
}

/** Return the authoritative close for a structurally valid, session-aligned candle, or null. */
export function validatedCandleClose(c: Candle, timeframe: Timeframe, options: CandleCalendarOptions = {}): number | null {
  if (!isValidCandle(c) || !c.isConfirmed || c.timestamp > 4133980800000) return null;
  const exchange = options.exchangeCode ?? 'NSE';
  const indian = ['NSE', 'BSE', 'NFO'].includes(exchange);
  const timezone = options.timezone ?? (indian ? 'Asia/Kolkata' : 'UTC');
  const holidays = options.holidays ?? [];
  if (indian && timeframe !== 'W1') {
    const local = getLocalDateParts(c.timestamp, timezone);
    const [op, cl] = getSessionBounds(c.timestamp, options.shortenedCloseByDate);
    if (local.weekday === 0 || local.weekday === 6 || holidays.includes(local.dateKey) || c.timestamp < op || c.timestamp >= cl) return null;
  }
  const { bucketStart, bucketClose } = resolveSessionBucket(c.timestamp, timeframe, exchange, timezone, options.shortenedCloseByDate, holidays);
  if (bucketStart !== c.timestamp || bucketClose <= c.timestamp ||
      (c.actualCloseTimestamp !== undefined && c.actualCloseTimestamp !== bucketClose)) return null;
  if (indian && timeframe === 'W1' && buildExpectedComponentTimestamps(bucketStart, bucketClose, TIMEFRAME_MS.D1, exchange, timezone, holidays, options.shortenedCloseByDate).length === 0) return null;
  if (options.componentIntervalMs !== undefined && c.expectedComponentCount !== undefined) {
    if (!Number.isSafeInteger(options.componentIntervalMs) || options.componentIntervalMs <= 0) return null;
    const expected = buildExpectedComponentTimestamps(bucketStart, bucketClose, options.componentIntervalMs, exchange, timezone, holidays, options.shortenedCloseByDate);
    if (expected.length !== c.expectedComponentCount) return null;
  }
  return bucketClose;
}

/** Audit closed intraday buckets in an explicit NSE/BSE/NFO time window. */
export function auditIntradayCandleCoverage(
  candles: readonly Candle[],
  timeframe: Timeframe,
  options: CandleCalendarOptions & {
    fromUtcMs: number;
    toUtcMs: number;
    nowMs?: number;
    requireVolume?: boolean;
  },
) {
  const exchange = options.exchangeCode ?? 'NSE';
  const timezone = options.timezone ?? 'Asia/Kolkata';
  const { fromUtcMs: from, toUtcMs: to } = options;
  const now = options.nowMs ?? Date.now();
  const interval = TIMEFRAME_MS[timeframe];
  if (!['NSE', 'BSE', 'NFO'].includes(exchange) || timezone !== 'Asia/Kolkata' ||
      !['M1', 'M3', 'M5', 'M15', 'M30', 'H1'].includes(timeframe)) {
    throw new Error('Coverage audit supports Indian intraday sessions M1 through H1 only');
  }
  if (![from, to, now].every(Number.isSafeInteger) || from <= 0 || from >= to ||
      to > 4133980800000 || to - from > 31 * 86_400_000) {
    throw new Error('Coverage audit requires a valid range of at most 31 days');
  }
  const cutoff = Math.min(now, to);
  const holidays = options.holidays ?? [];
  const calendar = { ...options, exchangeCode: exchange, timezone, holidays };
  const expected = buildExpectedComponentTimestamps(from, cutoff, interval, exchange, timezone, holidays, options.shortenedCloseByDate)
    .filter(ts => resolveSessionBucket(ts, timeframe, exchange, timezone, options.shortenedCloseByDate, holidays).bucketClose <= cutoff);
  const expectedSet = new Set(expected);
  const valid = new Set<number>();
  const seen = new Set<number>();
  const duplicates = new Set<number>();
  const invalid = new Set<number>();
  const zeroVolume = new Set<number>();
  for (const candle of candles) {
    if (!expectedSet.has(candle.timestamp)) continue; // out-of-window and forming bars are not audited
    if (seen.has(candle.timestamp)) duplicates.add(candle.timestamp);
    seen.add(candle.timestamp);
    const close = validatedCandleClose(candle, timeframe, calendar);
    if (close === null || close > cutoff || candle.dataSource !== 'LIVE') {
      invalid.add(candle.timestamp);
      continue;
    }
    if (candle.volume === 0) zeroVolume.add(candle.timestamp);
    valid.add(candle.timestamp);
  }
  const missing = expected.filter(ts => !valid.has(ts));
  const sorted = (values: Set<number>) => [...values].sort((a, b) => a - b);
  const complete = expected.length > 0 && missing.length === 0 && invalid.size === 0 && duplicates.size === 0 &&
    (!options.requireVolume || zeroVolume.size === 0);
  return {
    complete,
    expectedCount: expected.length,
    validCount: valid.size,
    missingTimestamps: missing,
    duplicateTimestamps: sorted(duplicates),
    invalidTimestamps: sorted(invalid),
    zeroVolumeTimestamps: sorted(zeroVolume),
    coveragePct: expected.length ? 100 * valid.size / expected.length : null,
  };
}

/** No later, fully closed scheduled HTF bar may be missing. */
export function isHtfFresh(lastClose: number, chartClose: number, timeframe: Timeframe, options: CandleCalendarOptions = {}): boolean {
  if (lastClose > chartClose) return false;
  const exchange = options.exchangeCode ?? 'NSE';
  const timezone = options.timezone ?? (['NSE', 'BSE', 'NFO'].includes(exchange) ? 'Asia/Kolkata' : 'UTC');
  const holidays = options.holidays ?? [];
  // Very old data cannot be treated as current, even when a calendar is unavailable.
  if (chartClose - lastClose > 31 * 86_400_000) return false;
  return !buildExpectedComponentTimestamps(lastClose, chartClose, TIMEFRAME_MS[timeframe], exchange, timezone, holidays, options.shortenedCloseByDate)
    .some(ts => resolveSessionBucket(ts, timeframe, exchange, timezone, options.shortenedCloseByDate, holidays).bucketClose <= chartClose);
}

export interface ResampledCandle extends Candle {
  missingComponentCount?: number;
  expectedComponentCount?: number;
  actualComponentCount?: number;
}

/**
 * Session-aware higher-timeframe candle aggregation without future leakage or false confirmation.
 * A higher-timeframe bucket is marked `isConfirmed: true` ONLY when:
 *   1. `effectiveNow >= bucketClose` (or strictly closed session), AND
 *   2. ZERO expected component candles are missing inside `[bucketStart, bucketClose)` (no missing first/middle/final bars).
 */
export function resampleCandles(
  sourceCandles: Candle[],
  targetTimeframe: Timeframe,
  currentTimeMs?: number,
  options?: {
    exchangeCode?: string;
    timezone?: string;
    sourceIntervalMs?: number;
    holidays?: string[];
    shortenedCloseByDate?: Record<string, string>;
  },
): ResampledCandle[] {
  const { candles } = sanitizeAndDeduplicateCandles(sourceCandles);

  const exchangeCode = options?.exchangeCode ?? 'NSE';
  const timezone = options?.timezone ?? (['NSE', 'BSE', 'NFO'].includes(exchangeCode) ? 'Asia/Kolkata' : 'UTC');
  const holidays = options?.holidays ?? [];
  const sourceIntervalMs = options?.sourceIntervalMs ?? TIMEFRAME_MS.M5;

  const sourceTf = (Object.keys(TIMEFRAME_MS) as Timeframe[]).find(tf => TIMEFRAME_MS[tf] === sourceIntervalMs);
  if (!sourceTf) throw new Error('Unsupported source interval');
  const calendar = { ...options, exchangeCode, timezone, holidays };
  const confirmedOnly = candles.filter(c => {
    const close = validatedCandleClose(c, sourceTf, calendar);
    return close !== null && (currentTimeMs === undefined || close <= currentTimeMs);
  });
  if (confirmedOnly.length === 0) return [];
  const buckets = new Map<
    number,
    { bars: Candle[]; tsSet: Set<number>; bucketClose: number }
  >();

  for (const c of confirmedOnly) {
    const { bucketStart, bucketClose } = resolveSessionBucket(
      c.timestamp,
      targetTimeframe,
      exchangeCode,
      timezone,
      options?.shortenedCloseByDate,
      holidays,
    );
    const entry = buckets.get(bucketStart);
    if (entry) {
      entry.bars.push(c);
      entry.tsSet.add(c.timestamp);
    } else {
      buckets.set(bucketStart, {
        bars: [c],
        tsSet: new Set([c.timestamp]),
        bucketClose,
      });
    }
  }

  const keys = Array.from(buckets.keys()).sort((a, b) => a - b);
  const inferredLastClose = validatedCandleClose(confirmedOnly[confirmedOnly.length - 1], sourceTf, calendar)!;
  const effectiveNow = currentTimeMs ?? inferredLastClose;

  return keys.map((bucketTs) => {
    const { bars, tsSet, bucketClose } = buckets.get(bucketTs)!;
    let high = -Infinity;
    let low = Infinity;
    let volume = 0;
    for (const bar of bars) {
      if (bar.high > high) high = bar.high;
      if (bar.low < low) low = bar.low;
      volume += bar.volume;
    }

    const expectedComponents = buildExpectedComponentTimestamps(
      bucketTs,
      bucketClose,
      sourceIntervalMs,
      exchangeCode,
      timezone,
      holidays,
      options?.shortenedCloseByDate,
    );

    const missingCount = expectedComponents.filter((ets) => !tsSet.has(ets)).length;
    const timeClosed = effectiveNow >= bucketClose;
    const completeComponents = expectedComponents.length > 0 && missingCount === 0 && tsSet.size === expectedComponents.length;
    const isBucketConfirmed = timeClosed && completeComponents;

    const lastBar = bars[bars.length - 1];
    return {
      timestamp: bucketTs,
      actualCloseTimestamp: bucketClose,
      open: bars[0].open,
      high,
      low,
      close: lastBar.close,
      volume,
      openInterest: lastBar.openInterest,
      isConfirmed: isBucketConfirmed,
      dataSource: lastBar.dataSource,
      missingComponentCount: missingCount,
      expectedComponentCount: expectedComponents.length,
      actualComponentCount: bars.length,
    };
  });
}


// Reuse timezone formatters without caching candle data.
const dateTimeFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getCachedDateTimeFormatter(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  if (!options.timeZone) {
    return new Intl.DateTimeFormat(locale, options);
  }

  const key = JSON.stringify([locale, options]);
  const cached = dateTimeFormatterCache.get(key);

  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat(locale, options);

  if (dateTimeFormatterCache.size >= 32) {
    dateTimeFormatterCache.clear();
  }

  dateTimeFormatterCache.set(key, formatter);
  return formatter;
}
