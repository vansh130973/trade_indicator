/* global process:readonly, console:readonly */
// Read-only same-process cache diagnostic. No orders or signals.
process.env.LOG_LEVEL = 'silent';
const { AngelOneSmartApiAdapter } = await import('@tradepulse/broker-adapters');
const { HistoricalCandleCache, recoverIntradayCandleCoverage } = await import('@tradepulse/market-data');
const date = process.argv[2] ?? '2026-12-02';
if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00+05:30`))) { console.error('Use YYYY-MM-DD'); process.exit(1); }
const fromUtcMs = Date.parse(`${date}T09:15:00+05:30`), toUtcMs = Date.parse(`${date}T15:30:00+05:30`);
const coverage = { fromUtcMs, toUtcMs, exchangeCode:'NSE', requireVolume:true };
const query = { feedScope:'ANGEL_ONE-diagnostic', instrumentToken:'2885', timeframe:'M5', coverage };
const adapter = new AngelOneSmartApiAdapter();
const cache = new HistoricalCandleCache();
let loads=0, calls=0;
const fetchWindow = window => { calls++; return adapter.getHistoricalCandles({exchange:'NSE',symbolToken:'2885',tradingSymbol:'RELIANCE-EQ',timeframe:'M5',...window}); };
const load = async () => {
  loads++;
  const initial = await fetchWindow({fromUtcMs,toUtcMs});
  const recovered = await recoverIntradayCandleCoverage(initial,'M5',coverage,fetchWindow);
  return recovered.candles;
};
try {
  await adapter.authenticate({apiKey:process.env.ANGEL_ONE_API_KEY,clientCode:process.env.ANGEL_ONE_CLIENT_CODE,mpin:process.env.ANGEL_ONE_MPIN,totpSecret:process.env.ANGEL_ONE_TOTP_SECRET});
  const first=await cache.get(query,load), second=await cache.get(query,load);
  console.log('First read:',first.source,'Complete:',first.audit.complete);
  console.log('Second read:',second.source,'Complete:',second.audit.complete);
  console.log('Loader calls:',loads,'Historical method calls:',calls);
  console.log('Missing:',second.audit.missingTimestamps.length,'Zero volume:',second.audit.zeroVolumeTimestamps.length);
  console.log(loads===1 && second.source!=='FETCH'?'CACHE TEST: PASSED':'CACHE TEST: REVIEW REQUIRED');
  console.log(second.audit.complete?'DATA: COMPLETE':'DATA: INCOMPLETE / WAIT (diagnostic only)');
  if(loads!==1 || second.source==='FETCH') process.exitCode=1;
  else if(!second.audit.complete) process.exitCode=2;
} catch(e) { console.error('Cache diagnostic failed:',e?.name ?? 'UnknownError'); process.exitCode=1; }
finally { await adapter.disconnect(); }
