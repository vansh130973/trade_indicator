/* global process:readonly, console:readonly */
// Read-only diagnostic: no persistence, signals or order submission.
process.env.LOG_LEVEL = 'silent';
const { AngelOneSmartApiAdapter } = await import('@tradepulse/broker-adapters');
const { recoverIntradayCandleCoverage } = await import('@tradepulse/market-data');
const date = process.argv[2] ?? '2026-12-02';
if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00+05:30`))) {
  console.error('Use YYYY-MM-DD'); process.exit(1);
}
const fromUtcMs = Date.parse(`${date}T09:15:00+05:30`);
const toUtcMs = Date.parse(`${date}T15:30:00+05:30`);
const adapter = new AngelOneSmartApiAdapter();
const request = { exchange: 'NSE', symbolToken: '2885', tradingSymbol: 'RELIANCE-EQ', timeframe: 'M5' };
const fetchWindow = window => adapter.getHistoricalCandles({ ...request, ...window });
try {
  await adapter.authenticate({ apiKey: process.env.ANGEL_ONE_API_KEY, clientCode: process.env.ANGEL_ONE_CLIENT_CODE,
    mpin: process.env.ANGEL_ONE_MPIN, totpSecret: process.env.ANGEL_ONE_TOTP_SECRET });
  const candles = await fetchWindow({ fromUtcMs, toUtcMs });
  const result = await recoverIntradayCandleCoverage(candles, 'M5', { fromUtcMs, toUtcMs, exchangeCode: 'NSE', requireVolume: true }, fetchWindow);
  const fmt = ts => new Date(ts).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  console.log('Before:', result.before.validCount, '/', result.before.expectedCount);
  console.log('After:', result.after.validCount, '/', result.after.expectedCount);
  console.log('Backfill requests:', result.requests.length);
  console.log('Failed requests:', result.requests.filter(r => r.status === 'FAILED').length);
  console.log('Recovered:', result.recoveredTimestamps.map(fmt));
  console.log('Remaining missing:', result.after.missingTimestamps.map(fmt));
  console.log('Remaining invalid:', result.after.invalidTimestamps.map(fmt));
  console.log('Remaining duplicates:', result.after.duplicateTimestamps.map(fmt));
  console.log('Remaining zero volume:', result.after.zeroVolumeTimestamps.map(fmt));
  console.log('Unattempted groups:', result.remainingGroupsNotAttempted);
  console.log(result.after.complete ? 'RECOVERY: COMPLETE' : 'RECOVERY: INCOMPLETE / WAIT (diagnostic only)');
  if (!result.after.complete) process.exitCode = 2;
} catch (error) {
  console.error('Recovery diagnostic failed:', error instanceof Error ? error.name : 'UnknownError');

  if (error?.name === 'HistoricalRequestError') {
    console.error('Error code:', error.code);
    console.error('HTTP status:', error.httpStatus ?? 'N/A');
    console.error('Retryable:', error.retryable);
  }
  process.exitCode = 1;
} finally { await adapter.disconnect(); }
