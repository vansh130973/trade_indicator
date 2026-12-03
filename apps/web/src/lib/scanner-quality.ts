export interface QualityRow {
  dataSource: string;
  isDataFresh: boolean;
  previewExpiresAt?: number;
  explanation?: string;
  signalType: string;
  displayLabel: string;
  marketCondition: string;
  price: number | null;
  changePct: number | null;
  score: number;
  entryPrice: number | null;
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  target3: number | null;
  riskRewardRatio: number | null;
  dataAgeMs: number;
}

const reasons: Record<string, string> = {
  BROKER_UNAVAILABLE: 'Broker unavailable',
  INCOMPLETE_CANDLES: 'Missing or invalid historical candles',
  MARKET_CLOSED: 'Market closed',
  STALE_CANDLES: 'Historical candles are stale',
  INSUFFICIENT_OR_EXTRA_CANDLES: 'Insufficient or unexpected candles',
  INVALID_LIVE_SERIES: 'Invalid LIVE candle series',
  INVALID_WINDOW: 'Invalid historical window',
  UNSUPPORTED_OR_INVALID_WINDOW: 'Unsupported or invalid timeframe window',
  HISTORICAL_WINDOW_UNAVAILABLE: 'Historical window unavailable',
  INSUFFICIENT_DATA: 'Insufficient market data',
  STALE_OR_CLOSED_SESSION: 'Stale signal or closed market',
  SCAN_FAILED: 'Scan failed',
  PREVIEW_EXPIRED_OR_BROKER_UNAVAILABLE: 'Preview expired or broker unavailable',
  PREVIEW_EXPIRED: 'Preview expired; run a new scan',
  SCANNER_UNAVAILABLE: 'Scanner response unavailable or outdated',
  SOURCE_MISMATCH: 'Data source does not match LIVE mode',
};

export function qualityReason(row: QualityRow): string {
  if (row.dataSource === 'DEMO' && row.isDataFresh) return 'Synthetic data';
  if (row.isDataFresh) return 'Audited LIVE preview';
  return Object.prototype.hasOwnProperty.call(reasons, row.explanation ?? '')
    ? reasons[row.explanation!] : 'Data quality not verified';
}

function block<T extends QualityRow>(row: T, reason: string): T {
  return { ...row, isDataFresh: false, signalType: 'WAIT', displayLabel: 'WAIT', score: 0,
    marketCondition: 'INSUFFICIENT_DATA', price: null, changePct: null, entryPrice: null,
    stopLoss: null, target1: null, target2: null, target3: null, riskRewardRatio: null,
    dataAgeMs: Number.MAX_SAFE_INTEGER, explanation: reason };
}

/** Display-only fail-closed view. The server remains responsible for actual signal safety. */
export function scannerDisplayRows<T extends QualityRow>(rows: readonly T[], mode: string | undefined,
  now: number, fetchedAt: number, unavailable: boolean): T[] {
  if (mode !== 'LIVE' && mode !== 'DEMO') return [];
  const invalidSnapshot = unavailable || !Number.isFinite(now) || !Number.isFinite(fetchedAt) ||
    fetchedAt <= 0 || now < fetchedAt || now - fetchedAt >= 30_000;
  if (mode === 'DEMO') return invalidSnapshot ? [] : rows.filter(row => row.dataSource === 'DEMO');
  return rows.map(row => {
    if (invalidSnapshot) return block(row, 'SCANNER_UNAVAILABLE');
    if (row.dataSource !== 'LIVE') return block(row, 'SOURCE_MISMATCH');
    if (!row.isDataFresh) return block(row, row.explanation ?? 'INSUFFICIENT_DATA');
    if (!Number.isFinite(row.previewExpiresAt) || now >= row.previewExpiresAt!) return block(row, 'PREVIEW_EXPIRED');
    return row;
  });
}

export function summarizeScannerQuality(rows: readonly QualityRow[]) {
  return rows.reduce((counts, row) => {
    if (!row.isDataFresh) counts.blocked++;
    else if (row.dataSource === 'LIVE') counts.audited++;
    else if (row.dataSource === 'DEMO') counts.demo++;
    return counts;
  }, { audited: 0, blocked: 0, demo: 0 });
}
