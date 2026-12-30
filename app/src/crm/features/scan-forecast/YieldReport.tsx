// The yield estimate: a likely range for each field's harvest, and for the farm when every
// field has one. Everything shown was stored when the report was made
// (api/v1/farm/features/scan-forecast/rules.mjs composeYield); nothing is looked up again.
import * as React from 'react';
import { ReportDoc, ReportSection } from '@crm/components/farm/ReportDoc';
import type { StoredReport } from '../registry';
import { CertaintyNote, OriginNote, cap, day, rangeWords, UNIT_WORDS, type Certainty } from './shared';

interface Range { unit: string; low: number; high: number }
interface FieldRow {
  name: string; acres: number | null; state: 'shown' | 'abstain' | 'none'; why?: string;
  crop?: string; season?: number; per_acre?: Range; total?: Range | null; issued?: string | null; model_version?: string;
  origin?: string; certainty?: Certainty | null; seasons?: number | null; basis?: string[];
  harvest: { from: string; to: string; crop: string } | null;
}
interface Body {
  farm: { name: string; acres: number | null }; made_at: string; issued: { from: string | null; to: string | null };
  fields: FieldRow[]; farm_total: (Range & { crop: string; season: number }) | null; unqualified: boolean; min_seasons: number;
  highlights: string[]; not: string[]; missing: string[]; sources: string[];
}

const muted = 'text-[13px] text-[var(--fg-muted)]';

export function YieldReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as Body;
  // A forecast looks ahead: the report is as of the moment it was made, not about a past period.
  const doc = { ...r, farm_id: null, period_end: b.made_at ?? r.created_at };
  return (
    <ReportDoc r={doc} heading={b.farm.name} kind="Yield estimate" missing={b.missing ?? []} sources={b.sources ?? []}
      facts={[b.farm.acres !== null && `${b.farm.acres.toLocaleString('en-US')} acres`, b.issued.from && `forecasts made ${b.issued.from === b.issued.to ? day(b.issued.from, true) : `${day(b.issued.from)} to ${day(b.issued.to!, true)}`}`]}>
      <section className="mt-6 break-inside-avoid border-2 border-[var(--fg)] p-4">
        <h2 className="text-[16px] font-semibold">What this is, and what it is not</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">{b.not.map((s) => <li key={s}>{s}</li>)}</ul>
        {b.unqualified && <p className="mt-2 font-medium">Some forecasts here are not yet qualified by the forecast service. They are labelled where they appear. Use them as a rough guide only.</p>}
      </section>

      <section className="mt-6">
        <h2 className="text-[18px] font-semibold">In short</h2>
        <ul className="mt-2 list-disc space-y-1.5 pl-5">{b.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
        {b.farm_total && (
          <p className="mt-3 break-inside-avoid rounded-[var(--radius-md)] border border-[var(--border-strong)] p-3 text-[15px] tabular-nums">
            The whole farm: likely <strong>{rangeWords(b.farm_total.low, b.farm_total.high, b.farm_total.unit)}</strong> of {b.farm_total.crop}, {b.farm_total.season} harvest.
          </p>
        )}
      </section>

      <ReportSection title="Field by field">
        <div className="space-y-4">
          {b.fields.map((f) => (
            <div key={f.name} className="break-inside-avoid border-t border-[var(--border)] pt-3 first:border-t-0 first:pt-0">
              <h3 className="text-[15px] font-semibold">{f.name}{f.acres !== null ? <span className="font-normal text-[var(--fg-muted)]"> · {f.acres.toLocaleString('en-US')} acres</span> : null}</h3>
              {f.state === 'shown' && f.per_acre ? (
                <div className="mt-1 space-y-1">
                  <p className="tabular-nums">Likely {rangeWords(f.per_acre.low, f.per_acre.high, f.per_acre.unit)}{f.total ? <>, or {rangeWords(f.total.low, f.total.high, f.total.unit)} in all</> : null}. {cap(f.crop ?? '')}, {f.season} harvest.</p>
                  {f.harvest && <p className={muted}>Harvest likely {day(f.harvest.from)} to {day(f.harvest.to, true)}.</p>}
                  <p className={muted}>Forecast made {f.issued ? day(f.issued, true) : 'on a date not recorded'}{f.model_version ? `, model ${f.model_version}` : ''}{f.seasons != null ? `, from ${f.seasons} past seasons` : ''}.{f.basis?.length ? ` Based on: ${f.basis.join('; ')}.` : ''}</p>
                  <CertaintyNote c={f.certainty ?? undefined} />
                  <OriginNote origin={f.origin} />
                </div>
              ) : <p className={`mt-1 ${muted}`}>{f.why}</p>}
            </div>
          ))}
        </div>
        <p className={`mt-4 ${muted}`}>Units: {Object.entries(UNIT_WORDS).filter(([k]) => k.includes('/')).map(([k, v]) => `${k} is ${v}`).join('; ')}. A field needs at least {b.min_seasons} past seasons for a forecast.</p>
      </ReportSection>
    </ReportDoc>
  );
}
