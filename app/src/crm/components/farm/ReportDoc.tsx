// The frame every report shares: who it is about, the period, and at the end what is
// missing and where the facts come from. A feature's report puts its sections inside.
// It must print well: no fixed heights, and `break-inside-avoid` on blocks that belong together.
import * as React from 'react';
import type { StoredReport } from '@crm/features/registry';

export const reportDay = (iso: string, year = false) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });

export function ReportDoc({ r, heading, kind, facts = [], missing = [], sources, children }: {
  r: StoredReport;
  /** The farm, field or account this is about. */
  heading: string;
  /** For example "Vegetation change". */
  kind: string;
  /** Short facts under the heading: "640 acres", "for Acme Produce". */
  facts?: (string | false | null | undefined)[];
  missing?: string[];
  /** One line per source, naming it and saying what it cannot tell. */
  sources: string[];
  children: React.ReactNode;
}) {
  return (
    <article className="text-[14px] leading-relaxed text-[var(--fg)]">
      <header className="border-b-2 border-[var(--fg)] pb-5">
        <h1 className="text-balance font-[var(--font-display)] text-[30px] font-semibold leading-tight tracking-[var(--tracking-tight)]">{heading}</h1>
        {/* About the whole account: it describes things as they were when made, not a period. */}
        <p className="mt-1 text-[15px]">{kind}, {r.farm_id === null ? `as of ${reportDay(r.period_end, true)}` : `${reportDay(r.period_start, true)} to ${reportDay(r.period_end, true)}`}</p>
        <p className="mt-2 text-[13px] text-[var(--fg-muted)]">{[...facts.filter(Boolean), `made ${reportDay(r.created_at, true)}`].join(' · ')}</p>
      </header>
      {children}
      <section className="mt-9 break-inside-avoid border-t-2 border-[var(--fg)] pt-4 text-[12px] text-[var(--fg-muted)]">
        {missing.length > 0 && <><h2 className="text-[14px] font-semibold text-[var(--fg)]">What is missing</h2><ul className="mb-4 mt-1 list-disc pl-5">{missing.map((m) => <li key={m}>{m}</li>)}</ul></>}
        <h2 className="text-[14px] font-semibold text-[var(--fg)]">Where this comes from</h2>
        <p className="mt-1">Nothing in this report was measured on the ground. It is information, not an appraisal, an inspection or advice.</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">{sources.map((s) => <li key={s}>{s}</li>)}</ul>
      </section>
    </article>
  );
}

/** A titled part of a report. */
export function ReportSection({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="mt-9"><h2 className="border-b border-[var(--border-strong)] pb-1 text-[20px] font-semibold">{title}</h2><div className="mt-3">{children}</div></section>;
}
