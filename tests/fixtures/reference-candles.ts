import { generateDemoCandles } from '@tradepulse/market-data';
import type { Candle } from '@tradepulse/shared';

export function getReferenceCandles(count = 200): Candle[] {
  return generateDemoCandles({
    symbol: 'RELIANCE-EQ',
    timeframe: 'M5',
    count,
    endTimeMs: Date.UTC(2026, 10, 30, 9, 50, 0),
    basePrice: 1850,
    trendBias: 'BULLISH',
    seed: 101,
  });
}
