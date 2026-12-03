import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentScannerRows, runMarketScan, type MarketRuntimeContext } from '../../apps/api/src/scanner-service.js';
import { DEFAULT_STRATEGY_SPEC } from '@tradepulse/shared';
import { auditIntradayCandleCoverage } from '@tradepulse/market-data';

const instrument = { id: 'nse-reliance', symbol: 'RELIANCE', tradingSymbol: 'RELIANCE-EQ', exchangeCode: 'NSE',
  timezone: 'Asia/Kolkata', instrumentToken: '2885', tickSize: 0.05, hasVolume: true, hasVwap: true, shortable: true };
const now = Date.parse('2026-12-03T11:01:00+05:30');
function makeContext(kind: 'disconnected' | 'incomplete' | 'complete') {
  const persistSignal = vi.fn();
  const enqueueScanJob = vi.fn();
  const getHistoricalCandles = vi.fn(async (req: { fromUtcMs: number; toUtcMs: number }) => {
    if (kind !== 'complete') return [];
    const expected = auditIntradayCandleCoverage([], 'M5', { ...req, nowMs: now, exchangeCode: 'NSE' }).missingTimestamps;
    return expected.map((timestamp, index) => ({ timestamp, open: 100+index/100, high: 102+index/100,
      low: 99+index/100, close: 101+index/100, volume: 1000, isConfirmed: true, dataSource: 'LIVE' }));
  });
  const ctx = { mode: 'LIVE', scannerResults: [], livePipeline: null, liveAdapter: kind === 'disconnected' ? null : {
    getHealth: () => ({ connected: true }), getHistoricalCandles },
    repo: { listInstruments: async () => [instrument], getExchangeHolidays: async () => [],
      listStrategies: async () => [{ spec: DEFAULT_STRATEGY_SPEC, versionId: 'test-version', slug: 'test' }], persistSignal },
    queues: { enqueueScanJob }, emitEvent: vi.fn() } as unknown as MarketRuntimeContext;
  return { ctx, persistSignal, enqueueScanJob, getHistoricalCandles };
}
afterEach(() => vi.restoreAllMocks());
describe('v1.5 LIVE read-only scanner preview', () => {
  it('returns WAIT without a connected broker and never persists or queues', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const { ctx, persistSignal, enqueueScanJob } = makeContext('disconnected');
    const [row] = await runMarketScan(ctx, 'test-user');
    expect(row).toMatchObject({ signalType: 'WAIT', price: null, isDataFresh: false, explanation: 'BROKER_UNAVAILABLE' });
    expect(persistSignal).not.toHaveBeenCalled(); expect(enqueueScanJob).not.toHaveBeenCalled();
  });
  it('returns WAIT for an incomplete broker window and reuses its cached cooldown', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const { ctx, persistSignal, enqueueScanJob, getHistoricalCandles } = makeContext('incomplete');
    const [row] = await runMarketScan(ctx, 'test-user');
    expect(row).toMatchObject({ signalType: 'WAIT', price: null, isDataFresh: false });
    const count = getHistoricalCandles.mock.calls.length;
    expect(count).toBeGreaterThan(0);
    await runMarketScan(ctx, 'test-user');
    expect(getHistoricalCandles.mock.calls.length).toBe(count);
    expect(persistSignal).not.toHaveBeenCalled(); expect(enqueueScanJob).not.toHaveBeenCalled();
  });
  it('allows a complete fresh read-only preview but expires it and never dispatches', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const { ctx, persistSignal, enqueueScanJob } = makeContext('complete');
    const [row] = await runMarketScan(ctx, 'test-user');
    expect(row.isDataFresh).toBe(true); expect(row.dataSource).toBe('LIVE');
    expect(persistSignal).not.toHaveBeenCalled(); expect(enqueueScanJob).not.toHaveBeenCalled();
    expect(currentScannerRows(ctx, now + 10*60_000)[0]).toMatchObject({ signalType: 'WAIT', isDataFresh: false, price: null });
  });
});
