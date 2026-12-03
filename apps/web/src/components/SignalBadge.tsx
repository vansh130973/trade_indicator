import React from 'react';

export function SignalBadge({ label, signalType }: { label: string; signalType?: string }) {
  const styles =
    label === 'BUY'
      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
      : label === 'SELL'
        ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
        : label === 'EXIT'
          ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
          : label === 'HOLD'
            ? 'bg-sky-500/15 text-sky-400 border-sky-500/30'
            : 'bg-slate-500/15 text-slate-400 border-slate-500/30';

  return (
    <span
      title={signalType ?? label}
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold tracking-wide ${styles}`}
    >
      {label}
    </span>
  );
}

export function ScorePill({ score }: { score: number }) {
  const color =
    score >= 80
      ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30'
      : score >= 60
        ? 'text-sky-400 bg-sky-500/10 border-sky-500/30'
        : 'text-slate-400 bg-slate-500/10 border-slate-500/30';

  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-xs font-medium ${color}`}>
      {score}/100
    </span>
  );
}

export function SkeletonCard({ rows = 3 }: { rows?: number }) {
  return (
    <div className="terminal-card animate-pulse space-y-3">
      <div className="h-4 w-1/3 rounded bg-slate-200 dark:bg-slate-800" />
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-3 w-full rounded bg-slate-200 dark:bg-slate-800" />
      ))}
    </div>
  );
}

export function EmptyState({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="terminal-card flex flex-col items-center justify-center py-10 text-center">
      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{title}</p>
      <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
    </div>
  );
}

export const Card = React.memo(function Card({
  title,
  action,
  children,
  className = '',
}: {
  title?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`terminal-card ${className}`}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
});
