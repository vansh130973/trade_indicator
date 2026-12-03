import { TIMEFRAME_MS, type Candle, type Timeframe } from '@tradepulse/shared';
import { auditIntradayCandleCoverage, validatedCandleClose } from './candles.js';

type CoverageOptions = Parameters<typeof auditIntradayCandleCoverage>[2];
export type RecoveryWindow = { fromUtcMs: number; toUtcMs: number };

/** One bounded pass of real broker backfill, never synthetic data. End is exclusive. */
export async function recoverIntradayCandleCoverage(
  initial: readonly Candle[],
  timeframe: Timeframe,
  options: CoverageOptions,
  fetchWindow: (window: RecoveryWindow) => Promise<readonly Candle[]>,
  maxRequests = 4,
) {
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 0 || maxRequests > 8) {
    throw new Error('Recovery request budget must be between 0 and 8');
  }
  const opts = { ...options, nowMs: options.nowMs ?? Date.now() };
  const before = auditIntradayCandleCoverage(initial, timeframe, opts);
  const targets = [...new Set([
    ...before.missingTimestamps, ...before.invalidTimestamps, ...before.duplicateTimestamps,
    ...(opts.requireVolume ? before.zeroVolumeTimestamps : []),
  ])].sort((a, b) => a - b);
  const interval = TIMEFRAME_MS[timeframe];
  const cutoff = Math.min(opts.toUtcMs, opts.nowMs);
  const groups: number[][] = [];
  for (const ts of targets) {
    const last = groups.at(-1);
    if (last && ts === last[last.length - 1] + interval) last.push(ts);
    else groups.push([ts]);
  }
  let candles = [...initial];
  const recoveredTimestamps: number[] = [];
  const requests: Array<RecoveryWindow & { status: 'OK' | 'FAILED'; recovered: number }> = [];
  for (const group of groups.slice(0, maxRequests)) {
    const window = { fromUtcMs: group[0], toUtcMs: Math.min(cutoff, group[group.length - 1] + interval) };
    let received: readonly Candle[];
    try {
      received = await fetchWindow(window);
    } catch {
      requests.push({ ...window, status: 'FAILED', recovered: 0 });
      continue;
    }
    let recovered = 0;
    for (const ts of group) {
      const candidates = received.filter(c => c.timestamp === ts);
      if (candidates.length !== 1) continue;
      const c = candidates[0];
      const close = validatedCandleClose(c, timeframe, opts);
      if (close === null || close > cutoff || c.dataSource !== 'LIVE' || (opts.requireVolume && c.volume <= 0)) continue;
      candles = candles.filter(old => old.timestamp !== ts);
      candles.push(c);
      recoveredTimestamps.push(ts);
      recovered++;
    }
    requests.push({ ...window, status: 'OK', recovered });
  }
  candles.sort((a, b) => a.timestamp - b.timestamp);
  const after = auditIntradayCandleCoverage(candles, timeframe, opts);
  return { candles, before, after, recoveredTimestamps, requests, remainingGroupsNotAttempted: Math.max(0, groups.length - maxRequests) };
}
