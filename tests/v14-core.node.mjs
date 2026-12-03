// Dependency-light core boundary tests: run after building the workspace packages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateDemoCandles, isValidCandle, validatedCandleClose, resampleCandles, isHtfFresh } from '@tradepulse/market-data';
import { evaluateStrategySeries } from '@tradepulse/strategy-engine';
import { DEFAULT_STRATEGY_SPEC } from '@tradepulse/shared';
const start = Date.UTC(2026, 10, 16, 3, 45);
const step = 300000;
const make = (n = 75) => Array.from({length:n}, (_, i) => ({timestamp:start+i*step, open:100+i, high:102+i, low:99+i, close:101+i, volume:1000, isConfirmed:true}));
const calendar = {exchangeCode:'NSE', timezone:'Asia/Kolkata'};
test('strict confirmation and timestamp types', () => {
  const c = make(1)[0];
  assert.equal(isValidCandle({...c, isConfirmed:'true'}), false);
  assert.equal(isValidCandle({...c, timestamp:c.timestamp+0.5}), false);
});
test('forged close and incomplete external HTF are invalid', () => {
  const h = resampleCandles(make(), 'M15')[0];
  assert.equal(validatedCandleClose({...h, actualCloseTimestamp:h.timestamp+1}, 'M15'), null);
  assert.equal(isValidCandle({...h, expectedComponentCount:3, actualComponentCount:1, missingComponentCount:2}), false);
  assert.equal(validatedCandleClose({...h, expectedComponentCount:1, actualComponentCount:1, missingComponentCount:0},'M15',{...calendar,componentIntervalMs:step}),null);
});
test('holiday, weekend, misalignment and shortened-session rejection', () => {
  const c=make(1)[0];
  assert.equal(validatedCandleClose(c,'M5',{...calendar,holidays:['2026-11-16']}),null);
  assert.equal(validatedCandleClose({...c,timestamp:start+1},'M5'),null);
  assert.equal(validatedCandleClose(make()[20],'M5',{...calendar,shortenedCloseByDate:{'2026-11-16':'10:15'}}),null);
});
test('M30 is session-aligned with a 15-minute final bucket', () => {
  const h=resampleCandles(make(),'M30');
  assert.equal(h.length,13); assert.equal(h[0].timestamp,start); assert.equal(h.at(-1).expectedComponentCount,3); assert.equal(h.at(-1).isConfirmed,true);
});
test('missing components and future bars cannot confirm a bucket', () => {
  assert.equal(resampleCandles(make().filter((_,i)=>i!==1),'M15')[0].isConfirmed,false);
  const h=resampleCandles(make(),'M15',start+2*step);
  assert.equal(h[0].isConfirmed,false); assert.equal(h[0].actualComponentCount,2);
});
test('stale HTF cannot confirm a later completed period', () => {
  const close=start+3*step;
  assert.equal(isHtfFresh(close,close+step,'M15'),true);
  assert.equal(isHtfFresh(close,close+3*step,'M15'),false);
});
test('demo candles span trading sessions, not weekends or overnight', () => {
  const end=Date.UTC(2026,10,23,4,0);
  const bars=generateDemoCandles({symbol:'RELIANCE-EQ',timeframe:'M5',count:180,endTimeMs:end,holidays:['2026-11-20']});
  assert.equal(bars.length,180);
  assert.ok(bars.every(c=>{const t=validatedCandleClose(c,'M5',{...calendar,holidays:['2026-11-20']});return t!==null&&t<=end;}));
});
test('no valid HTF means no confirmed entry when HTF is mandatory', () => {
  const bars=generateDemoCandles({symbol:'RELIANCE-EQ',timeframe:'M5',count:300,trendBias:'BULLISH'});
  const signals=evaluateStrategySeries({instrument:{symbol:'RELIANCE',tickSize:0.05,shortable:true,hasVolume:true,hasVwap:true,timezone:'Asia/Kolkata'},candles:bars,htfCandles:[],spec:{...DEFAULT_STRATEGY_SPEC,filters:{...DEFAULT_STRATEGY_SPEC.filters,requireHtfConfirmation:true}}});
  assert.ok(signals.every(s=>!['LONG_ENTRY','SHORT_ENTRY'].includes(s.signalType)));
});
