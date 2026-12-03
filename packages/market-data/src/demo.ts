import { TIMEFRAME_MS, type Candle, type Timeframe } from '@tradepulse/shared';

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates deterministic synthetic OHLCV bars explicitly labeled dataSource: 'DEMO'.
 * Used only when MARKET_DATA_MODE=DEMO or in unit test fixtures.
 */
export function generateDemoCandles(params: {
  symbol: string;
  timeframe: Timeframe;
  count: number;
  endTimeMs?: number;
  basePrice?: number;
  trendBias?: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  seed?: number;
  exchangeCode?: string;
  holidays?: string[];
}): Candle[] {
  const interval = TIMEFRAME_MS[params.timeframe];
  const endTime = params.endTimeMs ?? Date.UTC(2026, 10, 30, 9, 45, 0);
  const indian = ['NSE', 'BSE', 'NFO'].includes(params.exchangeCode ?? 'NSE');
  const timestamps: number[] = [];
  if (indian) {
    const offset = 5.5 * 3600_000;
    let day = Math.floor((endTime + offset) / 86_400_000) * 86_400_000;
    while (timestamps.length < params.count) {
      const date = new Date(day);
      const weekday = date.getUTCDay();
      if (params.timeframe === 'W1') {
        if (weekday === 1) {
          const close = day - offset + 4 * 86_400_000 + 930 * 60_000;
          if (close <= endTime) timestamps.push(day - offset + 555 * 60_000);
        }
      } else if (weekday > 0 && weekday < 6 && !params.holidays?.includes(date.toISOString().slice(0, 10))) {
        const op = day - offset + 555 * 60_000;
        const cl = day - offset + 930 * 60_000;
        for (let t = op + Math.floor((cl - op - 1) / interval) * interval; t >= op && timestamps.length < params.count; t -= interval) {
          if (Math.min(t + interval, cl) <= endTime) timestamps.push(t);
        }
      }
      day -= 86_400_000;
    }
    timestamps.reverse();
  } else {
    const end = Math.floor(endTime / interval) * interval - interval;
    for (let i = 0; i < params.count; i++) timestamps.push(end - (params.count - 1 - i) * interval);
  }

  const symbolHash = Array.from(params.symbol).reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 7);
  const rand = mulberry32((params.seed ?? 42) + symbolHash);

  let price = params.basePrice ?? (params.symbol.includes('NIFTY') ? 24250 : params.symbol.includes('SENSEX') ? 80100 : 1850);
  const candles: Candle[] = [];

  for (let i = 0; i < params.count; i++) {
    const ts = timestamps[i];
    const progress = i / Math.max(1, params.count - 1);

    let drift = 0;
    if (params.trendBias === 'BULLISH') {
      drift = progress < 0.25 ? -0.0005 : 0.0014;
    } else if (params.trendBias === 'BEARISH') {
      drift = progress < 0.25 ? 0.0005 : -0.0014;
    } else {
      drift = Math.sin(i / 8) * 0.0006;
    }

    const noise = (rand() - 0.49) * 0.0045;
    const open = Number(price.toFixed(2));
    const close = Number(Math.max(10, open * (1 + drift + noise)).toFixed(2));
    const spread = Math.max(open * 0.0012, Math.abs(close - open) * (0.4 + rand() * 0.9));
    const high = Number((Math.max(open, close) + spread * (0.3 + rand() * 0.7)).toFixed(2));
    const low = Number(Math.max(1, Math.min(open, close) - spread * (0.3 + rand() * 0.7)).toFixed(2));
    const baseVol = params.symbol.includes('NIFTY') ? 0 : 120_000;
    const volSurge = Math.abs(close - open) / open > 0.002 ? 1.85 : 1.0;
    const volume = baseVol > 0 ? Math.round(baseVol * volSurge * (0.7 + rand() * 0.9)) : 0;

    candles.push({
      timestamp: ts,
      open,
      high,
      low,
      close,
      volume,
      isConfirmed: true,
      dataSource: 'DEMO',
    });

    price = close;
  }

  return candles;
}
