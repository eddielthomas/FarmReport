// Heat and crop stress: which zones were at or past a provisional heat or water-shortfall
// mark in the period. Everything was worked out on the server (api/v1/farm/features/
// report-stress) from the water-use and heat scan; nothing is calculated here. Figures our
// science team has not qualified carry no number. It never tells anyone to water.
import { ReportDoc, ReportSection, reportDay } from '@crm/components/farm/ReportDoc';
import type { FeatureUi, StoredReport } from '../registry';

interface Item { measurement: string; title: string; state: 'shown' | 'not_qualified'; words: string; label?: string; observedAt: string | null; sensor: string | null; origin: string | null; support: string }
interface Zone { name: string; acres: number | null; status: 'under_stress' | 'below_marks' | 'not_shown' | 'no_reading'; items: Item[]; alternatives: string[]; nextCheck: string | null }
interface Body {
  farm: { name: string; acres: number | null }; asOf: string; highlights: string[]; zones: Zone[];
  method: string[]; watering: string; missing: string[]; sources: string[];
}

const STATUS: Record<Zone['status'], string> = {
  under_stress: '▲ At or past a provisional stress mark',
  below_marks: 'Below both provisional marks',
  not_shown: 'Not yet qualified',
  no_reading: 'No reading in the period',
};
const ORIGIN: Record<string, string> = { public_reference: 'Public research example', simulated: 'Simulated example' };

function ZoneBlock({ z }: { z: Zone }) {
  return (
    <section aria-label={z.name} className="mt-4 break-inside-avoid border-t border-[var(--border-strong)] pt-3">
      <h3 className="font-semibold">{z.name}{z.acres != null && <span className="text-[13px] font-normal text-[var(--fg-muted)]"> {z.acres.toLocaleString('en-US')} acres</span>}</h3>
      <p className="mt-0.5 text-[13px] font-medium">{STATUS[z.status]}</p>
      {z.items.length > 0 && (
        <ul className="mt-1.5 space-y-1 text-[13px]">
          {z.items.map((i) => (
            <li key={i.measurement}>
              <span className="font-medium">{i.title}:</span>{' '}
              {i.state === 'not_qualified' ? <span className="text-[var(--fg-muted)]">{i.label}. {i.words}</span> : <span className="tabular-nums">{i.words}</span>}
              {i.observedAt && <span className="text-[12px] text-[var(--fg-muted)]"> ({reportDay(i.observedAt, true)}{i.sensor ? `, ${i.sensor}` : ''})</span>}
              {i.origin && Object.hasOwn(ORIGIN, i.origin) && <span className="text-[12px] font-medium"> {ORIGIN[i.origin]}: not this farm&rsquo;s own record.</span>}
            </li>
          ))}
        </ul>
      )}
      {z.nextCheck && <p className="mt-1.5 text-[13px]"><span className="font-medium">Next check:</span> {z.nextCheck}</p>}
      {z.alternatives.length > 0 && (
        <div className="mt-1 text-[12px] text-[var(--fg-muted)]">
          <p>What else could explain it:</p>
          <ul className="list-disc pl-5">{z.alternatives.map((a) => <li key={a}>{a}</li>)}</ul>
        </div>
      )}
    </section>
  );
}

function StressReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as Body;
  return (
    <ReportDoc
      r={r} heading={b.farm.name} kind="Heat and crop stress"
      facts={[b.farm.acres !== null && `${b.farm.acres.toLocaleString('en-US')} acres`]}
      missing={b.missing} sources={b.sources}
    >
      <ReportSection title="In short">
        <p className="text-[13px] text-[var(--fg-muted)]">As of {reportDay(b.asOf, true)}. {b.watering}</p>
        <ul className="mt-2 list-disc space-y-1.5 pl-5">{b.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
      </ReportSection>
      <ReportSection title="Zone by zone">
        {b.zones.map((z, i) => <ZoneBlock key={i} z={z} />)}
      </ReportSection>
      <ReportSection title="How to read this">
        <ul className="list-disc space-y-1 pl-5 text-[13px]">{b.method.map((m) => <li key={m}>{m}</li>)}</ul>
      </ReportSection>
    </ReportDoc>
  );
}

const ui: FeatureUi = {
  name: 'report-stress',
  reports: [{
    kind: 'stress', label: 'Heat and crop stress', scope: 'farm', capability: 'report.stress',
    about: 'Which zones were at or past a provisional heat or water-shortfall mark, from the water-use and heat scan.',
    Report: StressReport,
  }],
};
export default ui;
