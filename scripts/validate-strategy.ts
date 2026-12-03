import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { generateDemoCandles, resampleCandles } from '../packages/market-data/dist/index.js';
import { TIMEFRAME_MS, type Timeframe } from '../packages/shared/dist/index.js';

interface RegimeCase {
  symbol: string;
  timeframe: Timeframe;
  higherTimeframe: Timeframe;
  bias: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  shortable: boolean;
}

const CASES: RegimeCase[] = [
  { symbol: 'RELIANCE-EQ', timeframe: 'M5', higherTimeframe: 'M15', bias: 'BULLISH', shortable: true },
  { symbol: 'TCS-EQ', timeframe: 'M5', higherTimeframe: 'M15', bias: 'BEARISH', shortable: true },
  { symbol: 'HDFCBANK-EQ', timeframe: 'M15', higherTimeframe: 'H1', bias: 'SIDEWAYS', shortable: true },
  { symbol: 'INFY-EQ', timeframe: 'M15', higherTimeframe: 'H1', bias: 'BULLISH', shortable: true },
  { symbol: 'NIFTY', timeframe: 'M5', higherTimeframe: 'M15', bias: 'BULLISH', shortable: false },
];

const pyBin = path.resolve(process.cwd(), 'apps/backtesting/.venv/bin/python');
const results = [];

for (const c of CASES) {
  const candles = generateDemoCandles({
    symbol: c.symbol,
    timeframe: c.timeframe,
    count: 320,
    trendBias: c.bias,
    seed: 77,
  });
  const htf = resampleCandles(
    candles,
    c.higherTimeframe,
    candles[candles.length - 1].timestamp + TIMEFRAME_MS[c.timeframe],
    { sourceIntervalMs: TIMEFRAME_MS[c.timeframe] },
  );

  const script = `
import json, sys
from app.engine import run_backtest, walk_forward_validate
payload = json.loads(sys.stdin.read())
bt = run_backtest(
  payload["candles"],
  payload["htf"],
  chart_timeframe=payload["tf"],
  higher_timeframe=payload["htf_tf"],
  min_score=65,
  shortable=payload["shortable"],
  has_volume=payload["has_vol"],
  data_source="SYNTHETIC_FIXTURE"
)
wf = walk_forward_validate(
  payload["candles"],
  splits=3,
  chart_timeframe=payload["tf"],
  higher_timeframe=payload["htf_tf"],
  min_score=65,
  shortable=payload["shortable"],
  has_volume=payload["has_vol"],
  data_source="SYNTHETIC_FIXTURE"
)
print(json.dumps({"metrics": bt["metrics"], "wf_folds": len(wf["folds"])}))
`;

  const out = execFileSync(pyBin, ['-c', script], {
    cwd: path.resolve(process.cwd(), 'apps/backtesting'),
    input: JSON.stringify({
      candles,
      htf,
      tf: c.timeframe,
      htf_tf: c.higherTimeframe,
      shortable: c.shortable,
      has_vol: !c.symbol.includes('NIFTY'),
    }),
    encoding: 'utf8',
  });
  const parsed = JSON.parse(out) as { metrics: Record<string, unknown>; wf_folds: number };
  results.push({
    symbol: c.symbol,
    timeframe: `${c.timeframe}+${c.higherTimeframe}`,
    regime: c.bias,
    dataSource: 'SYNTHETIC_FIXTURE',
    totalTrades: parsed.metrics.total_trades,
    winRatePct: parsed.metrics.win_rate_pct,
    netProfit: parsed.metrics.net_profit,
    profitFactor: parsed.metrics.profit_factor,
    maxDrawdownPct: parsed.metrics.max_drawdown_pct,
    expectancy: parsed.metrics.expectancy,
    benchmarkReturnPct: parsed.metrics.benchmark_return_pct,
    walkForwardFolds: parsed.wf_folds,
  });
}

console.log(JSON.stringify({ note: 'SYNTHETIC_FIXTURE evaluation (no live NSE historical dataset provided)', results }, null, 2));
