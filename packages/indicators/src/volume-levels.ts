import type { Candle } from '@tradepulse/shared';
import { IncrementalSMA } from './moving-averages.js';

function getSessionDayKey(utcMs: number, timezone: string): string {
  return getCachedDateTimeFormatter('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(utcMs));
}

export class IncrementalSessionVWAP {
  private readonly timezone: string;
  private currentDay: string | null = null;
  private cumPV = 0;
  private cumVol = 0;

  constructor(timezone = 'Asia/Kolkata') {
    this.timezone = timezone;
  }

  update(candle: Candle): number | null {
    const dayKey = getSessionDayKey(candle.timestamp, this.timezone);
    if (dayKey !== this.currentDay) {
      this.currentDay = dayKey;
      this.cumPV = 0;
      this.cumVol = 0;
    }
    if (candle.volume <= 0) {
      return this.cumVol > 0 ? this.cumPV / this.cumVol : null;
    }
    const typical = (candle.high + candle.low + candle.close) / 3;
    this.cumPV += typical * candle.volume;
    this.cumVol += candle.volume;
    return this.cumVol > 0 ? this.cumPV / this.cumVol : null;
  }
}

export class IncrementalRelativeVolume {
  private readonly sma: IncrementalSMA;

  constructor(period = 20) {
    this.sma = new IncrementalSMA(period);
  }

  update(volume: number): { volumeMa: number | null; relVolume: number | null } {
    if (volume <= 0) {
      return { volumeMa: null, relVolume: null };
    }
    const ma = this.sma.update(volume);
    if (ma === null || ma <= 0) {
      return { volumeMa: ma, relVolume: null };
    }
    return { volumeMa: ma, relVolume: volume / ma };
  }
}

export class IncrementalFloorPivots {
  private readonly timezone: string;
  private currentDay: string | null = null;
  private dayHigh = -Infinity;
  private dayLow = Infinity;
  private dayClose = 0;
  private activePivots: { p: number; r1: number; s1: number; r2: number; s2: number } | null = null;

  constructor(timezone = 'Asia/Kolkata') {
    this.timezone = timezone;
  }

  update(candle: Candle): {
    p: number | null;
    r1: number | null;
    s1: number | null;
    r2: number | null;
    s2: number | null;
  } {
    const dayKey = getSessionDayKey(candle.timestamp, this.timezone);
    if (this.currentDay !== null && dayKey !== this.currentDay && Number.isFinite(this.dayHigh)) {
      const p = (this.dayHigh + this.dayLow + this.dayClose) / 3;
      const r1 = 2 * p - this.dayLow;
      const s1 = 2 * p - this.dayHigh;
      const r2 = p + (this.dayHigh - this.dayLow);
      const s2 = p - (this.dayHigh - this.dayLow);
      this.activePivots = { p, r1, s1, r2, s2 };
      this.dayHigh = candle.high;
      this.dayLow = candle.low;
      this.dayClose = candle.close;
      this.currentDay = dayKey;
    } else {
      this.currentDay = dayKey;
      this.dayHigh = Math.max(this.dayHigh, candle.high);
      this.dayLow = Math.min(this.dayLow, candle.low);
      this.dayClose = candle.close;
    }

    if (!this.activePivots) {
      return { p: null, r1: null, s1: null, r2: null, s2: null };
    }
    return this.activePivots;
  }
}

/**
 * Non-repainting confirmed Support & Resistance pivot tracker.
 * A pivot at index i is only confirmed once `rightBars` subsequent bars have closed.
 */
export class IncrementalConfirmedSupportResistance {
  private readonly left: number;
  private readonly right: number;
  private readonly highs: number[] = [];
  private readonly lows: number[] = [];
  private lastSupport: number | null = null;
  private lastResistance: number | null = null;

  constructor(left = 5, right = 5) {
    this.left = left;
    this.right = right;
  }

  update(candle: Candle): { confirmedSupport: number | null; confirmedResistance: number | null } {
    this.highs.push(candle.high);
    this.lows.push(candle.low);
    const windowSize = this.left + 1 + this.right;

    if (this.highs.length > windowSize) {
      this.highs.shift();
      this.lows.shift();
    }

    if (this.highs.length === windowSize) {
      const pivotIdx = this.left;
      const candidateH = this.highs[pivotIdx];
      const candidateL = this.lows[pivotIdx];

      let isPivotHigh = true;
      let isPivotLow = true;
      for (let i = 0; i < windowSize; i++) {
        if (i === pivotIdx) continue;
        if (this.highs[i] >= candidateH) isPivotHigh = false;
        if (this.lows[i] <= candidateL) isPivotLow = false;
      }

      if (isPivotHigh) this.lastResistance = candidateH;
      if (isPivotLow) this.lastSupport = candidateL;
    }

    return {
      confirmedSupport: this.lastSupport,
      confirmedResistance: this.lastResistance,
    };
  }
}

export function analyzeOiAndPcr(input: {
  totalCallOi: number;
  totalPutOi: number;
  prevTotalCallOi?: number;
  prevTotalPutOi?: number;
  totalCallVolume?: number;
  totalPutVolume?: number;
}): {
  oiPcr: number | null;
  volumePcr: number | null;
  callOiChange: number | null;
  putOiChange: number | null;
  interpretation: 'BULLISH_WRITING' | 'BEARISH_WRITING' | 'NEUTRAL' | 'UNAVAILABLE';
} {
  if (input.totalCallOi <= 0) {
    return {
      oiPcr: null,
      volumePcr: null,
      callOiChange: null,
      putOiChange: null,
      interpretation: 'UNAVAILABLE',
    };
  }

  const oiPcr = Number((input.totalPutOi / input.totalCallOi).toFixed(4));
  const volumePcr =
    input.totalCallVolume && input.totalCallVolume > 0 && input.totalPutVolume !== undefined
      ? Number((input.totalPutVolume / input.totalCallVolume).toFixed(4))
      : null;

  const callOiChange =
    input.prevTotalCallOi !== undefined ? input.totalCallOi - input.prevTotalCallOi : null;
  const putOiChange =
    input.prevTotalPutOi !== undefined ? input.totalPutOi - input.prevTotalPutOi : null;

  let interpretation: 'BULLISH_WRITING' | 'BEARISH_WRITING' | 'NEUTRAL' = 'NEUTRAL';
  if (oiPcr >= 1.2) interpretation = 'BULLISH_WRITING';
  else if (oiPcr <= 0.75) interpretation = 'BEARISH_WRITING';

  return { oiPcr, volumePcr, callOiChange, putOiChange, interpretation };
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
