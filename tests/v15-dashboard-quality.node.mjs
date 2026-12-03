import test from 'node:test';
import assert from 'node:assert/strict';
import { scannerDisplayRows, qualityReason, summarizeScannerQuality } from '../apps/web/src/lib/scanner-quality.ts';
const now = 100_000;
const row = { id:'test', dataSource:'LIVE', isDataFresh:true, previewExpiresAt:now+1_000,
  signalType:'LONG_ENTRY', displayLabel:'BUY', marketCondition:'BULLISH_TREND', price:100, changePct:1,
  score:80, entryPrice:100, stopLoss:95, target1:105, target2:110, target3:115, riskRewardRatio:2, dataAgeMs:50 };
const view = (r = row, mode = 'LIVE', time = now, fetched = now, unavailable = false) => scannerDisplayRows([r], mode, time, fetched, unavailable)[0];
test('fresh live snapshot remains a preview', () => assert.equal(view(),row));
test('expiry clears prices and actionable fields', () => {
  const blocked=view(row,'LIVE',now+1000);
  assert.equal(blocked.displayLabel,'WAIT'); assert.equal(blocked.explanation,'PREVIEW_EXPIRED');
  for(const key of ['price','changePct','entryPrice','stopLoss','target1','target2','target3','riskRewardRatio']) assert.equal(blocked[key],null);
  assert.equal(blocked.score,0); assert.equal(blocked.isDataFresh,false); assert.equal(row.displayLabel,'BUY');
});
test('missing or invalid expiry blocks', () => { for(const expiry of [undefined,NaN,Infinity]) assert.equal(view({...row,previewExpiresAt:expiry}).signalType,'WAIT'); });
test('server quality failure remains blocked', () => assert.equal(view({...row,isDataFresh:false,explanation:'INCOMPLETE_CANDLES'}).explanation,'INCOMPLETE_CANDLES'));
test('network error hides old actionable data', () => assert.equal(view(row,'LIVE',now,now,true).explanation,'SCANNER_UNAVAILABLE'));
test('snapshot age and clock anomalies fail closed', () => { for(const time of [now-1,now+30000,NaN]) assert.equal(view(row,'LIVE',time).explanation,'SCANNER_UNAVAILABLE'); });
test('demo data cannot be labelled live', () => assert.equal(view({...row,dataSource:'DEMO'}).explanation,'SOURCE_MISMATCH'));
test('demo mode filters live rows and expired snapshots', () => { const demo={...row,dataSource:'DEMO'}; assert.equal(view(demo,'DEMO'),demo); assert.equal(view(row,'DEMO'),undefined); assert.equal(view(demo,'DEMO',now+30000),undefined); });
test('unknown mode does not display cached signals', () => assert.deepEqual(scannerDisplayRows([row],undefined,now,now,false),[]));
test('summary and safe human reasons distinguish data states', () => {
  const blocked=view({...row,isDataFresh:false,explanation:'INCOMPLETE_CANDLES'});
  assert.deepEqual(summarizeScannerQuality([row,blocked,{...row,dataSource:'DEMO'}]),{audited:1,blocked:1,demo:1});
  assert.equal(qualityReason(blocked),'Missing or invalid historical candles');
  assert.equal(qualityReason({...blocked,explanation:'toString'}),'Data quality not verified');
});
