// The field passport: one field's history, oldest first, and its seal at the very end.
// The same page for the customer, for paper, and for someone who opened a shared link.
// Everything shown was stored when the passport was made; nothing is worked out here
// except the check of the seal.
import * as React from 'react';
import { ReportDoc, ReportSection, reportDay } from '@crm/components/farm/ReportDoc';
import type { StoredReport } from '../registry';
import { checkSeal } from './seal';

interface Greenness { year: number; clear: number; peak: number | null; peak_date: string | null; first: string | null; last: string | null; waiting: number; unconfirmed: number; ignored: number; note: string | null }
interface AlertOut { title: string; summary: string | null; raised: string; closed: string | null; outcome: string | null }
interface Action { date: string; how: 'alert' | 'hand' }
interface Season { year: number; greenness: Greenness | null; alerts: AlertOut[]; actions: Action[] }
interface Cover { season: number; verdict: string | null; says: string | null; clear: number | null; green: number | null; cash_off: string | null; next_in: string | null; is_default: boolean; made: string; caveat: string | null }
interface Land {
  soil: { at: string | null; mapped: number | null; soils: { name: string; share: number | null; drainage: string | null }[]; others: number } | null;
  crops: { at: string | null; years: { year: number; cover: { name: string; share: number | null }[] }[] } | null;
  slope: { at: string | null; mean_pct: number | null; low_ft: number | null; high_ft: number | null } | null;
}
export interface PassportBody {
  field: { name: string; farm: string; acres: number | null; since: string; shape: GeoJSON.Geometry | null };
  as_of: string; highlights: string[]; land: Land; seasons: Season[]; green_cover: Cover[];
  missing: string[]; sources: string[];
  seal: { number: string; made_at: string; sha256: string };
}

const pct = (v: number | null) => (v === null ? 'share unknown' : `${Math.round(v * 100)}%`);
const time = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });
const looked = (at: string | null) => (at ? <p className="mt-1 text-[12px] text-[var(--fg-muted)]">Looked up {reportDay(at, true)}.</p> : null);

// The field's outline, drawn from the passport itself: no map service, and it prints.
function Outline({ shape, name }: { shape: GeoJSON.Geometry | null; name: string }) {
  const rings = shape?.type === 'Polygon' ? shape.coordinates : shape?.type === 'MultiPolygon' ? shape.coordinates.flat() : [];
  const every = rings.flat();
  if (!every.length) return null;
  const xs = every.map((p) => p[0]), ys = every.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.cos(((y0 + y1) / 2) * Math.PI / 180); const S = 160; const size = Math.max((x1 - x0) * k, y1 - y0) || 1;
  const W = ((x1 - x0) * k / size) * S, H = ((y1 - y0) / size) * S;
  const d = rings.map((r) => `M${r.map(([x, y]) => `${(((x - x0) * k) / size * S).toFixed(1)},${(((y1 - y) / size) * S).toFixed(1)}`).join('L')}Z`).join('');
  return (
    <svg viewBox={`-8 -8 ${W + 16} ${H + 16}`} className="max-h-[180px] w-full max-w-[220px]" role="img" aria-label={`Outline of ${name}. North is up.`}>
      <path d={d} fillRule="evenodd" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  );
}

function GreenLine({ g }: { g: Greenness | null }) {
  if (!g || !g.clear) {
    return <p>Greenness: no clear satellite pass was counted.{g?.note && <span className="text-[var(--fg-muted)]"> {g.note}</span>}</p>;
  }
  return (
    <p>
      Greenness: <span className="tabular-nums">{g.clear} {g.clear === 1 ? 'clear pass' : 'clear passes'}</span> from {reportDay(g.first!)} to {reportDay(g.last!)}.
      {g.peak !== null && g.peak_date && <> Highest <span className="tabular-nums font-medium">{g.peak.toFixed(2)}</span> on {reportDay(g.peak_date)}.</>}
      {g.note && <span className="text-[var(--fg-muted)]"> {g.note}</span>}
    </p>
  );
}

function SeasonBlock({ s }: { s: Season }) {
  return (
    <section aria-label={String(s.year)} className="mt-4 break-inside-avoid border-t border-[var(--border-strong)] pt-3">
      <h3 className="font-semibold tabular-nums">{s.year}</h3>
      <div className="mt-1 space-y-1.5 text-[13px]">
        <GreenLine g={s.greenness} />
        {s.alerts.length > 0 && (
          <ul className="space-y-1">{s.alerts.map((a, i) => (
            <li key={i}><span className="font-medium">Alert: {a.title}.</span> Raised {reportDay(a.raised)}.{' '}
              {a.outcome ? `${a.outcome}${a.closed ? `, ${reportDay(a.closed)}` : ''}.` : 'Still open.'}
              {a.summary && <span className="block text-[var(--fg-muted)]">{a.summary}</span>}</li>))}</ul>
        )}
        {s.actions.length > 0 && (
          <ul className="space-y-1">{s.actions.map((a, i) => (
            <li key={i}>Action recorded for {reportDay(a.date)}, {a.how === 'alert' ? 'when an alert was closed as dealt with' : 'by someone in the account'}.</li>))}</ul>
        )}
        {!s.alerts.length && !s.actions.length && <p className="text-[var(--fg-muted)]">No alerts or actions on record this year.</p>}
      </div>
    </section>
  );
}

function SealBlock({ body }: { body: PassportBody }) {
  const [state, setState] = React.useState<'checking' | 'holds' | 'broken' | 'unknown'>('checking');
  React.useEffect(() => {
    let live = true;
    checkSeal(body as unknown as Record<string, unknown>, body.seal.sha256).then((s) => { if (live) setState(s); }, () => { if (live) setState('unknown'); });
    return () => { live = false; };
  }, [body]);
  return (
    <section aria-label="Seal" className="mt-6 break-inside-avoid border-t-2 border-[var(--fg)] pt-4 text-[13px]">
      <h2 className="text-[14px] font-semibold">Seal</h2>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-[var(--fg-muted)]">Passport</dt><dd className="tabular-nums">{body.seal.number}</dd>
        <dt className="text-[var(--fg-muted)]">Made</dt><dd>{time(body.seal.made_at)}</dd>
        <dt className="text-[var(--fg-muted)]">Fingerprint</dt><dd className="min-w-0 break-all font-mono text-[12px]">{body.seal.sha256}</dd>
      </dl>
      <p role="status" className="mt-2 print:hidden">
        {state === 'checking' ? 'Checking this copy against its fingerprint…'
          : state === 'holds' ? 'Checked on this page: what is shown matches the fingerprint printed with it.'
          : state === 'broken' ? 'Warning: what is shown does not match the fingerprint printed with it, so something in it was changed. Ask the account holder for a new link.'
          : 'This browser could not check the fingerprint here.'}
      </p>
      <p className="mt-2 text-[12px] text-[var(--fg-muted)]">The fingerprint is SHA-256 of everything above as stored, written as JSON with the keys of every object in alphabetical order and no spaces, leaving out this seal. To check a printed or forwarded copy, open the shared link and compare the two fingerprints: copies with the same fingerprint say the same thing. Anyone could write a new copy with a fingerprint to match, so it is not a signature: it does not show who made it, or that the facts in it are true.</p>
    </section>
  );
}

export function PassportReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as PassportBody;
  // The span the passport covers: from the first dated fact we hold to the moment it was made.
  const dated = [b.field.since, ...b.seasons.flatMap((s) => [s.greenness?.first, ...s.alerts.map((a) => a.raised), ...s.actions.map((a) => a.date)])]
    .filter((d): d is string => !!d).sort((x, y) => Date.parse(x) - Date.parse(y));
  const framed = { ...r, period_start: dated[0] ?? b.as_of, period_end: b.as_of };
  const { soil, crops, slope } = b.land;
  const earlier = b.seasons.some((s) => !!s.greenness?.first && Date.parse(s.greenness.first) < Date.parse(b.field.since));
  return (
    <>
      <ReportDoc r={framed} heading={b.field.name} kind="Field passport"
        facts={[b.field.farm, b.field.acres !== null && `${b.field.acres.toLocaleString('en-US')} acres`, `added ${reportDay(b.field.since, true)}`]} sources={b.sources}>
        <ReportSection title="In short">
          <ul className="list-disc space-y-1.5 pl-5">{b.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
        </ReportSection>

        <ReportSection title="The field">
          <div className="grid items-start gap-4 sm:grid-cols-[220px_1fr] print:grid-cols-[220px_1fr]">
            <Outline shape={b.field.shape} name={b.field.name} />
            <p className="text-[13px]">{b.field.acres !== null ? `${b.field.acres.toLocaleString('en-US')} acres, measured from the outline drawn in Report.Farm. ` : ''}Part of {b.field.farm}. Added to Report.Farm on {reportDay(b.field.since, true)}.{earlier && ' Greenness from before then comes from the satellite archive.'}</p>
          </div>
        </ReportSection>

        <ReportSection title="The land">
          <div className="space-y-4 text-[13px]">
            <div className="break-inside-avoid">
              <h3 className="font-semibold">Soil</h3>
              {soil ? <>
                <ul className="mt-1 space-y-0.5">{soil.soils.map((s) => <li key={s.name}><span className="tabular-nums">{pct(s.share)}</span> {s.name}{s.drainage ? `, ${s.drainage.toLowerCase()}` : ''}.</li>)}</ul>
                {soil.others > 0 && <p className="text-[var(--fg-muted)]">And {soil.others} smaller {soil.others === 1 ? 'soil' : 'soils'}.</p>}
                {looked(soil.at)}
              </> : <p className="text-[var(--fg-muted)]">Not held. See &ldquo;What we do not hold&rdquo;.</p>}
            </div>
            <div className="break-inside-avoid">
              <h3 className="font-semibold">Slope</h3>
              {slope ? <>
                <p>{slope.mean_pct !== null ? <>Average slope <span className="tabular-nums">{slope.mean_pct}%</span>.</> : 'Average slope not held.'}
                  {slope.low_ft !== null && slope.high_ft !== null && <> Elevation <span className="tabular-nums">{slope.low_ft.toLocaleString('en-US')} to {slope.high_ft.toLocaleString('en-US')} ft</span>.</>}</p>
                {looked(slope.at)}
              </> : <p className="text-[var(--fg-muted)]">Not held. See &ldquo;What we do not hold&rdquo;.</p>}
            </div>
            <div className="break-inside-avoid">
              <h3 className="font-semibold">Crop history, as mapped from satellites</h3>
              {crops ? <>
                <div className="mt-1 overflow-x-auto">
                  <table className="w-full text-[13px]">
                    <caption className="sr-only">Crops mapped on {b.field.name} each year, oldest first</caption>
                    <thead><tr className="text-left"><th scope="col" className="pr-4 font-medium">Year</th><th scope="col" className="font-medium">What the map shows</th></tr></thead>
                    <tbody>{crops.years.map((y) => (
                      <tr key={y.year} className="border-t border-[var(--border)]"><td className="py-1 pr-4 tabular-nums">{y.year}</td>
                        <td className="py-1">{y.cover.length ? y.cover.map((c) => `${c.name} ${pct(c.share)}`).join(', ') : 'Nothing mapped'}</td></tr>))}</tbody>
                  </table>
                </div>
                {looked(crops.at)}
              </> : <p className="text-[var(--fg-muted)]">Not held. See &ldquo;What we do not hold&rdquo;.</p>}
            </div>
          </div>
        </ReportSection>

        <ReportSection title="Season by season">
          <p className="text-[13px] text-[var(--fg-muted)]">Oldest first, one calendar year at a time. Greenness is the NDVI index from satellite passes on clear days; higher means more green cover. It shows change, not its cause.</p>
          {b.seasons.length ? b.seasons.map((s) => <SeasonBlock key={s.year} s={s} />) : <p className="mt-2 text-[13px]">Nothing held year by year. See &ldquo;What we do not hold&rdquo;.</p>}
        </ReportSection>

        {b.green_cover.length > 0 && (
          <ReportSection title="Green cover between crops">
            <ul className="space-y-3 text-[13px]">{b.green_cover.map((c) => (
              <li key={c.season} className="break-inside-avoid">
                <p className="font-semibold">After the {c.season} cash crop</p>
                {c.cash_off && c.next_in && <p>From {reportDay(c.cash_off, true)} to {reportDay(c.next_in, true)}{c.is_default ? ' (usual dates, none were given)' : ' (dates given by the account holder)'}.</p>}
                {c.says && <p>{c.says}</p>}
                <p className="text-[12px] text-[var(--fg-muted)]">From the green-cover report made {reportDay(c.made, true)}.{c.caveat ? ` ${c.caveat}` : ''}</p>
              </li>))}</ul>
          </ReportSection>
        )}

        <ReportSection title="What we do not hold">
          <ul className="list-disc space-y-1 pl-5 text-[13px]">{b.missing.map((m) => <li key={m}>{m}</li>)}</ul>
        </ReportSection>
      </ReportDoc>
      <SealBlock body={b} />
    </>
  );
}
