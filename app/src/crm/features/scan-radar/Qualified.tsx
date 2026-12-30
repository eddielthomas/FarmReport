// Small pieces the radar panels and reports share. The server decides every word of a
// reading's standing (api/v1/farm/features/scan-radar/rules.mjs); these only draw it.
import * as React from 'react';

/** A reading as the server shows it. `label` is set exactly when it is not qualified. */
export interface RadarReading {
  measurement: string; date: string; acquired_at: string; value: number; sigma: number; unit: string;
  mission: string | null; sensor: string | null; pass: 'ascending' | 'descending' | null;
  scale_m: number | null; reference_from: string | null; reference_to: string | null;
  tier: string; qualified: boolean;
  label: { level: 'not_qualified'; words: string; means: string } | null;
}

/** "Not yet qualified", in the look of the certainty labels' level, with no bars filled. */
export function NotQualified({ label }: { label: NonNullable<RadarReading['label']> }) {
  return (
    <span title={label.means} className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-strong)] px-2 py-0.5 text-[12px] font-medium text-[var(--fg)]">
      <span aria-hidden className="flex items-end gap-0.5">
        {[1, 2, 3].map((n) => <span key={n} className="w-1 rounded-sm" style={{ height: 3 + n * 3, background: 'var(--border-strong)' }} />)}
      </span>
      {label.words}
    </span>
  );
}

/** The label and what it means, in words: never the badge alone. */
export function NotQualifiedNote({ label }: { label: NonNullable<RadarReading['label']> }) {
  return (
    <div className="mt-1 flex flex-wrap items-start gap-2">
      <NotQualified label={label} />
      <span className="min-w-0 flex-1 text-[12px] leading-relaxed text-[var(--fg-muted)]">{label.means}</span>
    </div>
  );
}

export const day = (ymd: string, year = false) =>
  new Date(ymd.length === 10 ? `${ymd}T00:00:00Z` : ymd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
// Small shares keep one decimal, so a stated uncertainty of 0.4% is never shown as 0%.
export const pct = (v: number) => {
  const p = v * 100;
  return `${p < 10 && p !== Math.round(p) ? p.toFixed(1) : Math.round(p)}%`;
};
export const passWords = (r: Pick<RadarReading, 'mission' | 'pass'>) =>
  [r.mission, r.pass ? `${r.pass} pass` : null].filter(Boolean).join(', ');

/** "21% (± 3%)": the value with its stated uncertainty, as the radar service gave it. */
export function share(r: Pick<RadarReading, 'value' | 'sigma'>) {
  return `${pct(r.value)} (± ${pct(r.sigma)})`;
}
export function decibels(r: Pick<RadarReading, 'value' | 'sigma'>) {
  const dir = r.value === 0 ? 'unchanged' : r.value > 0 ? `up ${r.value.toFixed(1)} dB` : `down ${Math.abs(r.value).toFixed(1)} dB`;
  return `${dir} (± ${r.sigma.toFixed(1)} dB)`;
}

/** The small print every radar panel ends with. */
export function DraftNote({ contract, caveat }: { contract: string; caveat: string }) {
  return (
    <div className="space-y-1 text-[12px] leading-relaxed text-[var(--fg-muted)]">
      <p className="max-w-[75ch]">{caveat}</p>
      <p>Data shape: {contract} (draft).</p>
    </div>
  );
}

export function Loading() {
  return <p className="text-[13px] text-[var(--fg-muted)]">Loading…</p>;
}

export const Fallback: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p role="alert" className="text-[13px] text-[var(--risk-high)]">{children}</p>
);
