// The lender field report itself. The same page for the customer, for paper, and for
// someone who opened a shared link. Everything shown was stored when the report was made
// (api/v1/farm/features/report-lender); nothing is looked up again. Its fingerprint is
// checked again here, in the reader's browser.
import * as React from 'react';
import { Season, type Reading } from '@crm/components/farm/CropHealthPanel';
import { ReportDoc, ReportSection, reportDay } from '@crm/components/farm/ReportDoc';
import type { StoredReport } from '../registry';
import { check, sealedText } from './seal';

type Outline = GeoJSON.Polygon | GeoJSON.MultiPolygon;
interface Soil {
  soils: { name: string; share: number; drainage: string | null }[];
  others: number; drainage: { name: string; share: number }[]; mapped: number;
}
interface Tally { passes: number; peak: { value: number; date: string } | null; set_aside: number }
/** One year. whole_year is null for this season, which is not over. */
interface SeasonRow extends Tally { year: number; whole_year?: Tally | null }
/** What report-lender/rules.mjs stores. A part we do not have is null. */
interface Body {
  reference: string; made_at: string;
  field: { name: string; farm: string; acres: number | null; near: { lat: number; lon: number } | null; shape: Outline | null };
  season: { year: number; start: string; end: string };
  not: string[]; highlights: string[];
  land: { soil: Soil | null; crops: { years: { year: number; cover: { name: string; share: number }[] }[] } | null;
    terrain: { low_ft: number | null; high_ft: number | null; slope_mean_pct: number | null; slopes: { label: string; share: number | null }[] } | null } | null;
  greenness: { seasons: SeasonRow[]; comparison: string[]; series: { date: string; value: number; status: Reading['status'] }[] } | null;
  alerts: { title: string; summary: string | null; raised: string; closed: string | null; outcome: string }[] | null;
  missing: string[]; sources: string[];
  /** How the fingerprint can and cannot be used, as sealed into the report. */
  checking?: string[];
  seal?: { sha256: string; method: string };
}

const pct = (x: number) => (x > 0 && x < 0.01 ? 'under 1%' : `${Math.round(x * 100)}%`);
const where = (p: Body['field']['near']) => p && `near ${Math.abs(p.lat).toFixed(2)}° ${p.lat >= 0 ? 'N' : 'S'}, ${Math.abs(p.lon).toFixed(2)}° ${p.lon >= 0 ? 'E' : 'W'}`;
const row = 'border-t border-[var(--border)]';
const muted = 'text-[13px] text-[var(--fg-muted)]';
const Absent = ({ why }: { why: string }) => <p className={muted}>{why}</p>;
const STATUS: Record<Reading['status'], string> = { ok: 'Counted', unconfirmed: 'Not counted: a sharp drop waiting for a second clear pass', rejected: 'Not counted: likely haze' };
const madeAt = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });

export function LenderReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as Body;
  const doc = { ...r, period_start: b.season.start, period_end: b.season.end };
  return (
    <ReportDoc r={doc} heading={b.field.name} kind="Lender field report" missing={b.missing ?? []} sources={b.sources ?? []}
      facts={[b.field.farm, b.field.acres !== null && `${b.field.acres.toLocaleString('en-US')} acres`, where(b.field.near)]}>
      <section className="mt-6 break-inside-avoid border-2 border-[var(--fg)] p-4">
        <h2 className="text-[16px] font-semibold">What this report is, and what it is not</h2>
        <p className="mt-1">Facts about one field from public maps, satellite readings and the account holder's alerts, as they stood when it was made. Please read these before relying on it:</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">{b.not.map((s) => <li key={s}>{s}</li>)}</ul>
      </section>

      <div className="mt-6 grid gap-6 sm:grid-cols-[1fr_220px] print:grid-cols-[1fr_220px]">
        <section>
          <h2 className="text-[18px] font-semibold">In short</h2>
          {b.highlights.length ? <ul className="mt-2 list-disc space-y-1.5 pl-5">{b.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
            : <p className={`mt-2 ${muted}`}>Little to say in short. Each part is below.</p>}
        </section>
        <Sketch shape={b.field.shape} />
      </div>

      <ReportSection title="Where it is">
        <p className="tabular-nums">{b.field.acres !== null ? `${b.field.acres.toLocaleString('en-US')} acres, measured from the outline drawn by the account holder` : 'Acres not known'}. {b.field.near ? `Its middle is ${where(b.field.near)}.` : 'Its location is not known.'}</p>
        <p className={`mt-1 ${muted}`}>County and state are not given: they are not in the land data we hold.</p>
      </ReportSection>

      <ReportSection title="The land">
        {!b.land ? <Absent why='Not in this report. The reason is under "What is missing", below.' /> : <>
          <h3 className="font-semibold">Soil and drainage</h3>
          {b.land.soil ? (
            <table className="mt-1 w-full text-[13px] tabular-nums break-inside-avoid">
              <thead><tr className="text-left text-[var(--fg-muted)]"><th scope="col" className="py-1 font-medium">Soil</th><th scope="col" className="py-1 font-medium">Drainage class</th><th scope="col" className="py-1 text-right font-medium">Share</th></tr></thead>
              <tbody>{b.land.soil.soils.map((s) => (
                <tr key={s.name} className={row}><th scope="row" className="py-1 pr-2 text-left font-normal">{s.name}</th><td className="py-1 pr-2">{s.drainage ?? 'Not rated by the survey'}</td><td className="py-1 text-right">{pct(s.share)}</td></tr>))}</tbody>
            </table>
          ) : <Absent why="No soil in this report. See what is missing, below." />}
          {b.land.soil && b.land.soil.others > 0 && <p className="mt-1 text-[12px] text-[var(--fg-muted)]">And {b.land.soil.others} more soils, each a small part of the field.</p>}

          <h3 className="mt-5 font-semibold">Slope</h3>
          {b.land.terrain ? (
            <div className="break-inside-avoid">
              <p className="text-[13px] tabular-nums">
                {b.land.terrain.low_ft !== null && b.land.terrain.high_ft !== null ? `${b.land.terrain.low_ft.toLocaleString('en-US')} to ${b.land.terrain.high_ft.toLocaleString('en-US')} ft above sea level. ` : ''}
                {b.land.terrain.slope_mean_pct !== null ? `Average slope ${b.land.terrain.slope_mean_pct}%.` : 'Average slope not given.'}
              </p>
              <table className="mt-1 w-full max-w-[420px] text-[13px] tabular-nums">
                <thead><tr className="text-left text-[var(--fg-muted)]"><th scope="col" className="py-1 font-medium">Slope</th><th scope="col" className="py-1 text-right font-medium">Share of the field</th></tr></thead>
                <tbody>{b.land.terrain.slopes.filter((s) => s.share !== null && s.share >= 0.005).map((s) => (
                  <tr key={s.label} className={row}><th scope="row" className="py-1 text-left font-normal">{s.label}</th><td className="py-1 text-right">{pct(s.share!)}</td></tr>))}</tbody>
              </table>
            </div>
          ) : <Absent why="No slope in this report. See what is missing, below." />}

          <h3 className="mt-5 font-semibold">What grew here</h3>
          {b.land.crops ? (
            <div className="overflow-x-auto break-inside-avoid">
              <table className="mt-1 w-full text-[13px] tabular-nums">
                <thead><tr className="text-left text-[var(--fg-muted)]"><th scope="col" className="w-16 py-1 font-medium">Year</th><th scope="col" className="py-1 font-medium">Main cover, as a share of the field</th></tr></thead>
                <tbody>{b.land.crops.years.map((y) => (
                  <tr key={y.year} className={row}><th scope="row" className="py-1 text-left font-medium">{y.year}</th><td className="py-1">{y.cover.length ? y.cover.map((c) => `${c.name} ${pct(c.share)}`).join(', ') : 'Nothing mapped'}</td></tr>))}</tbody>
              </table>
              <p className="mt-1 text-[12px] text-[var(--fg-muted)]">Read from satellite images by USDA, not reported by whoever farmed the land. Its stated accuracy is under "Where this comes from".</p>
            </div>
          ) : <Absent why="No crop history in this report. See what is missing, below." />}
        </>}
      </ReportSection>

      <ReportSection title={`Greenness in ${b.season.year}, against earlier years`}>
        {!b.greenness ? <Absent why='Not in this report. The reason is under "What is missing", below.' /> : <Greenness g={b.greenness} name={b.field.name} />}
      </ReportSection>

      <ReportSection title={`Alerts on this field in ${b.season.year}`}>
        {!b.alerts ? <Absent why='Not in this report. The reason is under "What is missing", below.' />
          : !b.alerts.length ? <p>No crop alerts on this field this year, up to {reportDay(b.season.end)}.</p> : (
            <ul>{b.alerts.map((a, i) => (
              <li key={i} className={`break-inside-avoid py-2 ${row}`}>
                <p className="font-medium">{a.title}</p>
                {a.summary && <p className="text-[13px]">{a.summary}</p>}
                <p className="text-[12px] tabular-nums text-[var(--fg-muted)]">Raised {reportDay(a.raised, true)}. {a.outcome}{a.closed ? `, ${reportDay(a.closed, true)}` : ''}.</p>
              </li>))}</ul>
          )}
      </ReportSection>

      <Seal r={r} b={b} />
    </ReportDoc>
  );
}

function Greenness({ g, name }: { g: NonNullable<Body['greenness']>; name: string }) {
  const series: Reading[] = g.series.map((s) => ({ ...s, low: null, high: null, cloud_pct: null }));
  return (
    <div className="space-y-3">
      <ul className="list-disc space-y-1 pl-5">{g.comparison.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="overflow-x-auto break-inside-avoid">
        <table className="w-full max-w-[640px] text-[13px] tabular-nums">
          <caption className="sr-only">Highest greenness each year, up to the same date and over the whole year</caption>
          <thead><tr className="text-left align-bottom text-[var(--fg-muted)]"><th scope="col" className="py-1 pr-2 font-medium">Year</th><th scope="col" className="py-1 pr-2 font-medium">Highest, to the same date</th><th scope="col" className="py-1 pr-2 text-right font-medium">Clear passes</th><th scope="col" className="py-1 font-medium">Highest over the whole year</th></tr></thead>
          <tbody>{g.seasons.map((s) => (
            <tr key={s.year} className={row}><th scope="row" className="py-1 pr-2 text-left font-medium">{s.year}</th>
              <td className="py-1 pr-2">{s.peak ? `${s.peak.value.toFixed(2)} on ${reportDay(s.peak.date)}` : s.passes || s.set_aside ? 'No clear pass' : 'No reading to this date'}</td>
              <td className="py-1 pr-2 text-right">{s.passes}</td>
              <td className="py-1">{!s.whole_year ? 'This year is not over' : s.whole_year.peak ? `${s.whole_year.peak.value.toFixed(2)} on ${reportDay(s.whole_year.peak.date)}, from ${s.whole_year.passes}` : 'No clear pass'}</td></tr>))}</tbody>
        </table>
      </div>
      {series.length > 1 && <div className="max-w-[420px] break-inside-avoid"><Season readings={series} name={name} /></div>}
      <p className="text-[12px] text-[var(--fg-muted)]">On the chart, filled dots are passes that count. Hollow dots are a sharp drop waiting for a second clear pass, or a pass set aside as likely haze. Greenness is not yield.</p>
      {g.series.length > 0 && (
        <div className="max-h-[320px] overflow-auto print:max-h-none print:overflow-visible">
          <table className="w-full max-w-[520px] text-[13px] tabular-nums">
            <caption className="py-1 text-left text-[13px] font-semibold">Every reading this year</caption>
            <thead><tr className="text-left text-[var(--fg-muted)]"><th scope="col" className="py-1 pr-2 font-medium">Date</th><th scope="col" className="py-1 pr-2 text-right font-medium">Greenness</th><th scope="col" className="py-1 font-medium">Used?</th></tr></thead>
            <tbody>{g.series.map((s) => (
              <tr key={s.date} className={`${row} break-inside-avoid`}><th scope="row" className="py-1 pr-2 text-left font-normal">{reportDay(s.date)}</th><td className="py-1 pr-2 text-right">{s.value.toFixed(2)}</td><td className="py-1">{STATUS[s.status] ?? 'Not counted'}</td></tr>))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// The report's number, when it was made, and its fingerprint, checked again here. The
// fingerprint proves the content behind this page is unchanged; it cannot prove a paper copy
// is (rules.mjs CHECKING says how to check one). The sealed content can be downloaded, so
// anyone can work the fingerprint out with their own tools.
function Seal({ r, b }: { r: StoredReport; b: Body }) {
  const [state, setState] = React.useState<'checking' | 'match' | 'differs' | 'cannot'>('checking');
  React.useEffect(() => {
    let live = true;
    void check(r.sections as Record<string, unknown>).then((s) => { if (live) setState(s); });
    return () => { live = false; };
  }, [r.sections]);
  const download = () => {
    const url = URL.createObjectURL(new Blob([sealedText(r.sections as Record<string, unknown>)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = `lender-report-${String(b.reference).replace(/[^0-9a-z-]/gi, '')}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <section className="mt-9 break-inside-avoid border-t border-[var(--border-strong)] pt-4 text-[13px]">
      <h2 className="text-[16px] font-semibold">Checking this report</h2>
      <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        <dt className="text-[var(--fg-muted)]">Report number</dt><dd className="break-all font-mono text-[12px]">{b.reference}</dd>
        <dt className="text-[var(--fg-muted)]">Made</dt><dd className="tabular-nums">{madeAt(b.made_at)}</dd>
        <dt className="text-[var(--fg-muted)]">Fingerprint (SHA-256)</dt><dd className="break-all font-mono text-[12px]">{b.seal?.sha256 ?? 'None'}</dd>
      </dl>
      <p role="status" className="mt-2 text-[13px] font-medium">
        {state === 'checking' ? 'Checking the fingerprint…'
          : state === 'match' ? 'Checked on this page just now: the content behind this page matches its fingerprint.'
          : state === 'differs' ? 'Warning: the content behind this page does not match its fingerprint. Do not rely on it; ask the account holder for a new shared link.'
          : 'This browser could not work out the fingerprint here. Download the sealed content below and check it with any SHA-256 tool.'}
      </p>
      {b.seal?.method && <p className="mt-2 text-[12px] text-[var(--fg-muted)]">How the fingerprint is made: {b.seal.method}</p>}
      {!!b.checking?.length && <ul className="mt-2 list-disc space-y-1 pl-5 text-[12px] text-[var(--fg-muted)]">{b.checking.map((c) => <li key={c}>{c}</li>)}</ul>}
      {b.seal && (
        <p className="mt-3 print:hidden">
          <button type="button" onClick={download} className="text-[13px] font-medium text-[var(--accent)] underline underline-offset-2">Download the sealed content</button>
          <span className="ml-2 text-[12px] text-[var(--fg-muted)]">A file whose SHA-256 is the fingerprint above.</span>
        </p>
      )}
    </section>
  );
}

// The outline, drawn from the report itself: no map service, and it prints.
function Sketch({ shape }: { shape: Outline | null }) {
  const rings: GeoJSON.Position[][] = !shape ? [] : shape.type === 'Polygon' ? shape.coordinates : shape.type === 'MultiPolygon' ? shape.coordinates.flat() : [];
  const every = rings.flat();
  if (!every.length) return null;
  const xs = every.map((p) => p[0]); const ys = every.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.cos((((y0 + y1) / 2) * Math.PI) / 180); const S = 200; const size = Math.max((x1 - x0) * k, y1 - y0) || 1;
  const W = (((x1 - x0) * k) / size) * S; const H = ((y1 - y0) / size) * S;
  const d = rings.map((ring) => `M${ring.map(([x, y]) => `${((((x - x0) * k) / size) * S).toFixed(1)},${(((y1 - y) / size) * S).toFixed(1)}`).join('L')}Z`).join('');
  return (
    <figure className="break-inside-avoid">
      <svg viewBox={`-14 -14 ${W + 28} ${H + 28}`} className="max-h-[200px] w-full overflow-hidden" role="img" aria-label="The outline of the field. North is up.">
        <path d={d} fillRule="evenodd" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.5" />
      </svg>
      <figcaption className="mt-1 text-center text-[12px] text-[var(--fg-muted)]">The field's outline, north up. Not to a survey.</figcaption>
    </figure>
  );
}
