/* global fetch:readonly, AbortSignal:readonly */
// Local, explicitly requested diagnostic. No trading orders, background job or automatic retry.
import { createHash } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';

export function previewReason(row, now, minScore = 0) {
  if (!row || row.dataSource !== 'LIVE' || row.isDataFresh !== true) return 'UNSAFE_DATA';
  if (!['LONG_ENTRY', 'SHORT_ENTRY'].includes(row.signalType)) return 'NO_NEW_ENTRY';
  if (row.timeframe !== 'M5' || !Number.isSafeInteger(now) || !Number.isSafeInteger(row.detectedAt) ||
      !Number.isSafeInteger(row.previewExpiresAt) || row.detectedAt > now ||
      now - row.detectedAt >= 60_000 || now >= row.previewExpiresAt) return 'STALE_PREVIEW';
  if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100 || !Number.isFinite(row.score) ||
      row.score < minScore || row.score > 100) return 'SCORE_BLOCKED';
  if (![row.entryPrice,row.stopLoss,row.target1,row.target2,row.target3].every(x => Number.isFinite(x) && x > 0)) return 'INVALID_LEVELS';
  const {entryPrice:e,stopLoss:s,target1:a,target2:b,target3:c} = row;
  if (!(row.signalType === 'LONG_ENTRY' ? s < e && e < a && a <= b && b <= c : s > e && e > a && a >= b && b >= c)) return 'INVALID_LEVELS';
  if (typeof row.tradingSymbol !== 'string' || !/^[A-Z0-9&_.-]{1,60}$/.test(row.tradingSymbol) ||
      typeof row.strategyVersion !== 'string' || !row.strategyVersion.trim() || row.strategyVersion.length > 100) return 'INVALID_IDENTITY';
  return null;
}

// Durable, host-local, atomic claim; retain even after ambiguous delivery to avoid duplicate sends.
export async function claimPreview(directory, row, recipient) {
  const key = createHash('sha256').update(JSON.stringify([recipient,row.tradingSymbol,row.timeframe,row.detectedAt])).digest('hex');
  await mkdir(directory, { recursive:true, mode:0o700 });
  try {
    const file = await open(join(directory, key), 'wx', 0o600);
    await file.close();
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
}

export async function sendPaperPreview({row, minScore, recipient, token, claim, healthy, now=Date.now, fetcher=fetch}) {
  const reason = previewReason(row, now(), minScore);
  if (reason) return reason;
  if (!/^\d+$/.test(recipient ?? '') || !/^\d+:[A-Za-z0-9_-]+$/.test(token ?? '')) return 'TELEGRAM_NOT_CONFIGURED';
  if (!healthy()) return 'BROKER_OR_SESSION_UNAVAILABLE';
  if (!await claim(row, recipient)) return 'DUPLICATE_SUPPRESSED';
  if (previewReason(row, now(), minScore) || !healthy()) return 'EXPIRED_BEFORE_SEND';
  const text = [
    'TradePulse X | PAPER PREVIEW ONLY',
    `${row.tradingSymbol} | ${row.signalType} | M5`,
    `Closed candle: ${new Date(row.detectedAt).toISOString()}`,
    `Model score: ${row.score}/100`,
    'Audited LIVE data at evaluation. This is a diagnostic, not an order or a recommendation to trade.',
  ].join('\n');
  try {
    const res = await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({chat_id:recipient,text}), signal:AbortSignal.timeout(5000),
    });
    if (!res.ok) return 'DELIVERY_UNCONFIRMED';
    const body = await res.json();
    return body?.ok === true && Number.isSafeInteger(body.result?.message_id) ? 'SENT' : 'DELIVERY_UNCONFIRMED';
  } catch { return 'DELIVERY_UNCONFIRMED'; }
}
