/* global Response:readonly */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchHistoricalJson, HistoricalRequestGate } from '../packages/broker-adapters/src/adapters/historical-http.ts';

function harness(responses) {
  const waits = [];
  let attempts = 0;
  let acquires = 0;
  return {
    waits,
    get attempts() { return attempts; },
    get acquires() { return acquires; },
    run: () => fetchHistoricalJson(async () => {
      const next = responses[attempts++];
      if (next instanceof Error) throw next;
      return next;
    }, async () => { acquires++; }, async ms => { waits.push(ms); }),
  };
}
const ok = () => Response.json({status:true,data:[]});
test('successful JSON is returned unchanged', async () => {
  const h = harness([ok()]);
  assert.deepEqual(await h.run(), {status:true,data:[]});
  assert.equal(h.attempts,1);
});
test('malformed successful response retries and recovers', async () => {
  const h = harness([new Response('<html>unexpected</html>'),ok()]);
  assert.deepEqual(await h.run(), {status:true,data:[]});
  assert.equal(h.acquires,2);
  assert.deepEqual(h.waits,[1000]);
});
test('HTTP 403 is not retried and does not expose response contents', async () => {
  const h = harness([new Response('secret-not-to-log',{status:403})]);
  await assert.rejects(h.run(), e => e.name==='HistoricalRequestError' && e.code==='HTTP' && e.httpStatus===403 && !e.message.includes('secret'));
  assert.equal(h.attempts,1);
});
test('HTTP 429 respects Retry-After', async () => {
  const h = harness([new Response('limited',{status:429,headers:{'Retry-After':'3'}}),ok()]);
  await h.run();
  assert.deepEqual(h.waits,[3000]);
});
test('long Retry-After fails rather than violating delay', async () => {
  const h = harness([new Response('limited',{status:429,headers:{'Retry-After':'120'}})]);
  await assert.rejects(h.run(), {code:'HTTP',httpStatus:429});
  assert.equal(h.attempts,1);
});
test('repeated 503 is bounded to three attempts', async () => {
  const h = harness(Array.from({length:3},()=>new Response('unavailable',{status:503})));
  await assert.rejects(h.run(), {code:'HTTP',httpStatus:503});
  assert.equal(h.attempts,3);
  assert.deepEqual(h.waits,[1000,2000]);
});
test('network errors do not expose original error text', async () => {
  const h = harness([new Error('secret'),new Error('secret'),new Error('secret')]);
  await assert.rejects(h.run(), e => e.code==='NETWORK' && !e.message.includes('secret'));
  assert.equal(h.attempts,3);
});
test('persistent non-JSON produces a structured error', async () => {
  const h = harness(Array.from({length:3},()=>new Response('bad json')));
  await assert.rejects(h.run(), {code:'INVALID_JSON',httpStatus:200});
});
test('broker status false is passed to schema/application validation without retry', async () => {
  const h = harness([Response.json({status:false,message:'invalid'})]);
  assert.equal((await h.run()).status,false);
  assert.equal(h.attempts,1);
});
test('concurrent gate acquisitions are spaced', async () => {
  const gate = new HistoricalRequestGate(30);
  const times=[];
  await Promise.all(Array.from({length:3},async()=>{await gate.acquire();times.push(Date.now());}));
  assert.ok(times[1]-times[0]>=25);
  assert.ok(times[2]-times[1]>=25);
});
