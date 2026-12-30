// "Fields requiring attention": every field of the account, the most pressing first.
// The same page for the customer, for paper, and for someone who opened a shared link.
// Everything shown was stored when the report was made; nothing is worked out here.
import { ReportDoc, ReportSection, reportDay } from '@crm/components/farm/ReportDoc';
import type { StoredReport } from '../registry';
import { CountBoxes, LEVELS, WORDS, type Counts, type Level } from './shared';

interface Field {
  farm: string; name: string; acres: number | null; level: Level; reasons: string[];
  /** The newest reading we trust, and its day. Both missing when there is none. */
  greenness: number | null; read_on: string | null;
}
interface Body {
  account: string | null;
  /** The moment the levels are for. */
  as_of: string;
  farms: number; counts: Counts;
  /** What applies to a whole farm, such as a weather warning. */
  wide: { farm: string; text: string }[];
  fields: Field[]; method: string[]; missing: string[]; sources: string[];
}

function FieldRow({ f }: { f: Field }) {
  return (
    <li className="break-inside-avoid border-t border-[var(--border)] py-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h3 className="font-semibold">{f.name}
          <span className="text-[13px] font-normal text-[var(--fg-muted)]"> {f.farm}{f.acres !== null && `, ${f.acres.toLocaleString()} acres`}</span>
        </h3>
        <span className="text-[13px] tabular-nums text-[var(--fg-muted)]">
          {f.greenness !== null && f.read_on ? `Greenness ${f.greenness.toFixed(2)} on ${reportDay(f.read_on)}` : 'No reading we can use'}
        </span>
      </div>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] tabular-nums">{f.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </li>
  );
}

export function AttentionReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as Body;
  const total = LEVELS.reduce((n, l) => n + (b.counts[l] ?? 0), 0);
  return (
    <ReportDoc
      r={r} heading={b.account ?? 'Your account'} kind="Fields requiring attention"
      facts={[`${total.toLocaleString()} ${total === 1 ? 'field' : 'fields'} on ${b.farms.toLocaleString()} ${b.farms === 1 ? 'farm' : 'farms'}`]}
      missing={b.missing} sources={b.sources}
    >
      <ReportSection title="In short">
        <p>
          This is how your fields stood on {reportDay(b.as_of, true)}, the day this report was made, with the ones to look at first at the top.
          It is made from what we held that day, whatever period is shown above. A fall in greenness is measured over the five weeks before a field's newest reading, whatever period the report covers.
        </p>
        {total > 0 ? <div className="mt-3"><CountBoxes counts={b.counts} /></div> : <p className="mt-2">No fields are drawn on your farms yet, so there is nothing to list.</p>}
      </ReportSection>

      {b.wide.length > 0 && (
        <ReportSection title="Across a whole farm">
          <ul>{b.wide.map((w, i) => (
            <li key={i} className="break-inside-avoid border-t border-[var(--border)] py-2"><span className="font-semibold">{w.farm}.</span> {w.text}</li>))}
          </ul>
        </ReportSection>
      )}

      {LEVELS.map((level) => {
        const rows = b.fields.filter((f) => f.level === level);
        if (!rows.length) return null;
        return (
          <ReportSection key={level} title={`${WORDS[level]}: ${(b.counts[level] ?? rows.length).toLocaleString()} ${(b.counts[level] ?? rows.length) === 1 ? 'field' : 'fields'}`}>
            <ul>{rows.map((f, i) => <FieldRow key={i} f={f} />)}</ul>
          </ReportSection>
        );
      })}

      <ReportSection title="How the levels are worked out">
        <ul className="list-disc space-y-1 pl-5 text-[13px]">{b.method.map((m, i) => <li key={i}>{m}</li>)}</ul>
      </ReportSection>
    </ReportDoc>
  );
}
