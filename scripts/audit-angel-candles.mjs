/* global process:readonly, console:readonly */
// Read-only diagnostic. Run from the repository root with node --env-file=.env.
import { AngelOneSmartApiAdapter } from '@tradepulse/broker-adapters';
import { auditIntradayCandleCoverage } from '@tradepulse/market-data';

const date = process.argv[2] ?? '2026-12-02';
if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00+05:30`))) {
  console.error('Use a trading date in YYYY-MM-DD format.');
  process.exit(1);
}
const fromUtcMs = Date.parse(`${date}T09:15:00+05:30`);
const toUtcMs = Date.parse(`${date}T15:30:00+05:30`);
const adapter = new AngelOneSmartApiAdapter();
try {
  await adapter.authenticate({
    apiKey: process.env.ANGEL_ONE_API_KEY,
    clientCode: process.env.ANGEL_ONE_CLIENT_CODE,
    mpin: process.env.ANGEL_ONE_MPIN,
    totpSecret: process.env.ANGEL_ONE_TOTP_SECRET,
  });
  const candles = await adapter.getHistoricalCandles({
    exchange: 'NSE', symbolToken: '2885', tradingSymbol: 'RELIANCE-EQ',
    timeframe: 'M5', fromUtcMs, toUtcMs,
  });
  const result = auditIntradayCandleCoverage(candles, 'M5', {
    exchangeCode: 'NSE', fromUtcMs, toUtcMs, requireVolume: true,
  });
  const format = (ts) => new Date(ts).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  console.log('RELIANCE-EQ ·', date);
  console.log('Expected:', result.expectedCount, 'Valid:', result.validCount);
  console.log('Coverage:', result.coveragePct?.toFixed(2) ?? 'N/A', '%');
  console.log('Missing:', result.missingTimestamps.map(format));
  console.log('Invalid:', result.invalidTimestamps.map(format));
  console.log('Duplicates:', result.duplicateTimestamps.map(format));
  console.log('Zero volume:', result.zeroVolumeTimestamps.map(format));
  console.log(result.complete ? 'COVERAGE: PASS' : 'COVERAGE: REVIEW REQUIRED');
  if (!result.complete) process.exitCode = 2;
} catch (error) {
  // Avoid exposing tokens or broker response bodies in diagnostic output.
  console.error('Audit request failed:', JSON.stringify({
    name: error instanceof Error ? error.name : 'UnknownError',
    code: error.name === 'HistoricalRequestError' ? error.code : undefined,
    httpStatus: error.name === 'HistoricalRequestError' ? error.httpStatus : undefined,
    retryable: error.name === 'HistoricalRequestError' ? error.retryable : undefined
  }, null, 2));
  process.exitCode = 1;
} finally {
  await adapter.disconnect();
}
