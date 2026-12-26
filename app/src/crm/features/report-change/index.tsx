// The vegetation change report: each zone's latest greenness against about a week and
// about a month before, the biggest change first. The same page for the customer, for
// paper, and for someone who opened a shared link. Everything shown was stored when the
// report was made (api/v1/farm/features/report-change); nothing is worked out here.
import { Season, type Reading } from '@crm/components/farm/CropHealthPanel';
import { ReportDoc, ReportSection, reportDay } from '@crm/components/farm/ReportDoc';
import type { FeatureUi, StoredReport } from '../registry';

interface Pass { date: string; value: number }
interface Compared extends Pass { change: number; backing: 'two' | 'one' | 'steady' }
interface Zone {
  name: string; acres: number | null;
  /** A clear pass that counts lies inside the report's period. */
  seen: boolean;
  latest: Pass | null; week: Compared | null; month: Compared | null;
  /** A sharp drop on the newest pass, held back until a second pass agrees. */
  pending: Pass | null;
  series: { date: string; value: number; status: Reading['status'] }[];
}
interface Body {
  farm: { name: string; crops: string[]; acres: number | null };
  highlights: string[]; zones: Zone[]; method: string[]; missing: string[]; sources: string[];
}

const n = (v: number) => v.toFixed(2);
// What each reading on the chart was taken as. Said in words; the chart's hollow dots are the
// passes that do not count.
const NOTE: Record<Reading['status'], string> = {
  ok: 'counted', unconfirmed: 'not counted: a sharp drop waiting for a second clear pass', rejected: 'not counted: likely haze',
};

// The change, and how sure it is, in words. Never by color alone.
function said(c: Compared) {
  const by = `${c.change > 0 ? 'up' : 'down'} ${n(Math.abs(c.change))}`;
  if (c.backing === 'steady') return c.change === 0 ? 'Steady: no change since then.' : `Steady: ${by} since then, too little to call a change.`;
  return `${by[0].toUpperCase()}${by.slice(1)} since then. ${c.backing === 'two' ? 'Two clear passes agree.' : 'One clear pass shows this so far.'}`;
}

function Line({ label, c }: { label: string; c: Compared | null }) {
  return (
    <tr className="border-t border-[var(--border)] align-top">
      <th scope="row" className="w-[9.5rem] py-1.5 pr-3 text-left font-medium">{label}</th>
      <td className="py-1.5">
        {c ? <><span className="tabular-nums">{n(c.value)} on {reportDay(c.date)}.</span> <span className="tabular-nums">{said(c)}</span></>
          : <span className="text-[var(--fg-muted)]">No clear pass close enough to compare with.</span>}
      </td>
    </tr>
  );
}

function ZoneBlock({ z }: { z: Zone }) {
  const series: Reading[] = z.series.map((s) => ({ ...s, low: null, high: null, cloud_pct: null }));
  return (
    <section aria-label={z.name} className="mt-5 grid items-start gap-x-5 gap-y-2 break-inside-avoid border-t border-[var(--border-strong)] pt-4 sm:grid-cols-[1fr_300px] print:grid-cols-[1fr_300px]">
      <div className="min-w-0">
        <h3 className="font-semibold">{z.name}{z.acres !== null && <span className="text-[13px] font-normal text-[var(--fg-muted)]"> {z.acres.toLocaleString()} acres</span>}</h3>
        {z.seen && z.latest ? (
          <>
            <p className="mt-1"><span className="font-[var(--font-display)] text-[28px] font-semibold tabular-nums">{n(z.latest.value)}</span> greenness on {reportDay(z.latest.date)}, the latest clear pass.</p>
            <table className="mt-2 w-full text-[13px]">
              <tbody>
                <Line label="About a week before" c={z.week} />
                <Line label="About a month before" c={z.month} />
              </tbody>
            </table>
          </>
        ) : (
          <p className="mt-1">
            {z.pending ? 'Nothing to compare in this period.' : 'No clear satellite pass in this period, so there is nothing to compare.'}
            {z.latest ? ` The last pass that counts was on ${reportDay(z.latest.date)}: ${n(z.latest.value)}.` : ''}
          </p>
        )}
        {z.pending && (
          <p className="mt-2 text-[13px]">The newest pass, on {reportDay(z.pending.date)}, shows a sharp drop to <span className="tabular-nums">{n(z.pending.value)}</span>. It is not counted until a second clear pass agrees.</p>
        )}
      </div>
      {series.length > 0 && (
        <div className="min-w-0">
          {series.length > 1 && <Season readings={series} name={z.name} />}
          {/* The chart's description points at this table: every reading, in words. */}
          <details className="mt-1 text-[12px] text-[var(--fg-muted)]">
            <summary className="cursor-pointer">Every reading ({series.length})</summary>
            <table className="mt-1.5 w-full tabular-nums">
              <caption className="sr-only">Every greenness reading for {z.name}, newest first</caption>
              <thead><tr className="text-left"><th scope="col" className="pr-3 font-medium">Date</th><th scope="col" className="pr-3 font-medium">Greenness</th><th scope="col" className="font-medium">Taken as</th></tr></thead>
              <tbody>
                {[...z.series].reverse().map((s) => (
                  <tr key={s.date}><td className="pr-3">{reportDay(s.date)}</td><td className="pr-3">{n(s.value)}</td><td>{NOTE[s.status]}</td></tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      )}
    </section>
  );
}

function ChangeReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as Body;
  return (
    <ReportDoc
      r={r} heading={b.farm.name} kind="Vegetation change"
      facts={[b.farm.acres !== null && `${b.farm.acres.toLocaleString()} acres`, b.farm.crops.length > 0 && b.farm.crops.join(', ')]}
      missing={b.missing} sources={b.sources}
    >
      <ReportSection title="In short">
        {b.highlights.length > 0
          ? <ul className="list-disc space-y-1.5 pl-5">{b.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
          : <p>Nothing to compare yet. Each zone is listed below.</p>}
      </ReportSection>

      <ReportSection title="Zone by zone">
        <p className="text-[13px] text-[var(--fg-muted)]">The zone that changed most over about a week comes first. Zones with no clear pass in this period are at the end.</p>
        {b.zones.map((z, i) => <ZoneBlock key={i} z={z} />)}
      </ReportSection>

      <ReportSection title="How to read this">
        <ul className="list-disc space-y-1 pl-5 text-[13px]">
          {b.method.map((m) => <li key={m}>{m}</li>)}
          <li>On each chart, filled dots are passes that count. Hollow dots are passes that do not: a sharp drop waiting for a second clear pass, or a pass ignored as likely haze. &ldquo;Every reading&rdquo; under each chart lists them all in words.</li>
        </ul>
      </ReportSection>
    </ReportDoc>
  );
}

const ui: FeatureUi = {
  name: 'report-change',
  reports: [{
    kind: 'change', label: 'Vegetation change', scope: 'farm', capability: 'report.change',
    about: 'What changed in each zone since about a week and about a month ago, biggest change first.',
    Report: ChangeReport,
  }],
};
export default ui;
