import { useEffect, useState } from 'react';
import { qualityReason, summarizeScannerQuality, type QualityRow } from '../lib/scanner-quality';

export function useScannerClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 1000);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  // A newly completed query may be newer than the last timer tick.
  return Math.max(now, Date.now());
}

export function ScannerQualitySummary({ rows, mode, unavailable }: {
  rows: readonly QualityRow[]; mode?: string; unavailable: boolean;
}) {
  const counts = summarizeScannerQuality(rows);
  return (
    <div className="mb-3 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800" role="status">
      <div className="font-semibold">Market data quality</div>
      <p className="mt-1 text-slate-500 dark:text-slate-400">
        {unavailable ? 'Scanner response unavailable. Previous results are not actionable.' :
          mode === 'LIVE' ? 'Read-only LIVE preview. Automated LIVE alerts are paused.' :
            mode === 'DEMO' ? 'Synthetic DEMO data. Not live market signals.' : 'Awaiting scanner response.'}
      </p>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        <span>Audited LIVE: <strong>{counts.audited}</strong></span>
        <span>Quality blocked: <strong>{counts.blocked}</strong></span>
        <span>DEMO: <strong>{counts.demo}</strong></span>
      </div>
    </div>
  );
}

export function ScannerQualityLabel({ row }: { row: QualityRow }) {
  return <span className={row.isDataFresh ? 'text-slate-500 dark:text-slate-400' : 'text-amber-600 dark:text-amber-400'}>
    {qualityReason(row)}
  </span>;
}
