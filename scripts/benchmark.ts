import { performance } from 'node:perf_hooks';
import { calculateIndicatorSeries, IncrementalIndicatorEngine } from '../packages/indicators/dist/index.js';
import { generateDemoCandles } from '../packages/market-data/dist/index.js';

const candles = generateDemoCandles({ symbol: 'RELIANCE-EQ', timeframe: 'M5', count: 5000 });

const t0 = performance.now();
calculateIndicatorSeries(candles);
const batchMs = performance.now() - t0;

const t1 = performance.now();
const inc = new IncrementalIndicatorEngine();
for (const c of candles) {
  inc.update(c);
}
const incMs = performance.now() - t1;

console.log(JSON.stringify({ bars: candles.length, batchMs: Number(batchMs.toFixed(2)), incrementalMs: Number(incMs.toFixed(2)) }, null, 2));
