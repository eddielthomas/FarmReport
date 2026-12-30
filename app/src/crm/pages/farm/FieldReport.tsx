// The field report itself. The same page for the customer, for paper, and for someone
// who opened a shared link. Everything shown was stored when the report was made.
import { Season, type Reading } from '@crm/components/farm/CropHealthPanel';

interface AlertOut { title: string; summary: string | null; raised: string; closed: string | null; outcome: string | null }
interface Soil { soils: { name: string; share: number; drainage: string | null; organic_pct?: number | null; ph?: number | null; water_in?: number | null }[]; others: number; drainage: { name: string; share: number }[]; mapped: number }
export interface FieldReportBody {
  version: 2; account: string;
  farm: { name: string; crops: string[]; acres: number | null };
  shapes: { farm: GeoJSON.Geometry | null; fields: { name: string; shape: GeoJSON.Geometry }[] };
  highlights: string[]; missing: string[]; sources: string[];
  fields: {
    name: string; acres: number | null; alerts: AlertOut[]; soil: Soil | null;
    crop: { latest: number | null; date: string | null; change: number | null; since: string | null; unconfirmed: boolean; passes: number; series: Reading[] } | null;
    crops: { years: { year: number; cover: { name: string; share: number }[] }[] } | null;
    terrain: { low_ft: number; high_ft: number; slope_mean_pct: number; slope_shares: number[] } | null;
  }[];
  weather: { issued_at: string | null; tz: string | null; warnings: AlertOut[]; days: { date: string; low_f: number | null; high_f: number | null; gust_mph: number | null; rain_chance: number | null; rain_in: number | null }[] } | null;
}
export interface FieldReportRow { title: string; period_start: string; period_end: string; created_at: string; sections: FieldReportBody }

const day = (iso: string, year = false) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const pct = (x: number) => (x > 0 && x < 0.01 ? 'under 1%' : `${Math.round(x * 100)}%`);
const dash = (v: number | null, unit: string) => (v === null ? '–' : `${v}${unit}`);

export function FieldReport({ r }: { r: FieldReportRow }) {
  const b = r.sections;
  return (
    <article className="text-[14px] leading-relaxed text-[var(--fg)]">
      <header className="border-b-2 border-[var(--fg)] pb-5">
        <h1 className="text-balance font-[var(--font-display)] text-[30px] font-semibold leading-tight tracking-[var(--tracking-tight)]">{b.farm.name}</h1>
        <p className="mt-1 text-[15px]">Field report, {day(r.period_start, true)} to {day(r.period_end, true)}</p>
        <p className="mt-2 text-[13px] text-[var(--fg-muted)]">
          {[b.farm.acres !== null && `${b.farm.acres.toLocaleString()} acres`, b.farm.crops.length > 0 && b.farm.crops.join(', '), `for ${b.account}`, `made ${day(r.created_at, true)}`].filter(Boolean).join(' · ')}
        </p>
      </header>

      <div className="mt-6 grid gap-6 sm:grid-cols-[1fr_220px] print:grid-cols-[1fr_220px]">
        <section>
          <h2 className="text-[18px] font-semibold">In short</h2>
          {b.highlights.length ? <ul className="mt-2 list-disc space-y-1.5 pl-5">{b.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
            : <p className="mt-2">No change to report. The facts about each field are below.</p>}
        </section>
        <Outline shapes={b.shapes} />
      </div>

      {b.fields.map((f) => (
        <section key={f.name} className="mt-9">
          <h2 className="border-b border-[var(--border-strong)] pb-1 text-[20px] font-semibold">{f.name}{f.acres !== null && <span className="text-[14px] font-normal text-[var(--fg-muted)]"> {f.acres.toLocaleString()} acres</span>}</h2>
          {f.crop && (
            <div className="mt-4 grid items-start gap-5 break-inside-avoid sm:grid-cols-[1fr_300px] print:grid-cols-[1fr_300px]">
              <div>
                <h3 className="font-semibold">Crop health</h3>
                {f.crop.latest === null ? <p>No clear satellite pass yet.</p> : (
                  <p className="mt-1"><span className="font-[var(--font-display)] text-[28px] font-semibold tabular-nums">{f.crop.latest.toFixed(2)}</span> greenness on {day(f.crop.date!)}
                    {f.crop.change !== null && f.crop.since && `, ${f.crop.change === 0 ? 'unchanged' : `${f.crop.change > 0 ? 'up' : 'down'} ${Math.abs(f.crop.change).toFixed(2)}`} since ${day(f.crop.since)}`}.</p>
                )}
                <p className="mt-1 text-[13px] text-[var(--fg-muted)]">{f.crop.passes === 0 ? 'No clear satellite pass in this period.' : `${f.crop.passes} clear satellite ${f.crop.passes === 1 ? 'pass' : 'passes'} in this period.`}
                  {f.crop.unconfirmed && ' The newest pass shows a sharp drop. It is not counted until a second clear pass agrees.'}</p>
              </div>
              {f.crop.series.length > 1 && <Season readings={f.crop.series} name={f.name} />}
            </div>
          )}
          {f.alerts.length > 0 && <Alerts list={f.alerts} title="Alerts" />}
          {(f.soil || f.crops || f.terrain) && (
            <div className="mt-5 grid gap-x-8 gap-y-5 sm:grid-cols-2 print:grid-cols-2">
              {f.soil && (
                <div className="break-inside-avoid"><h3 className="font-semibold">Soil</h3>
                  <p className="text-[13px] text-[var(--fg-muted)]">{f.soil.drainage.map((d) => `${d.name}: ${pct(d.share)}`).join(', ')}</p>
                  <ul className="mt-1 text-[13px]">{f.soil.soils.slice(0, 5).map((s) => (
                    <li key={s.name} className="flex gap-2 border-t border-[var(--border)] py-1"><span className="w-12 shrink-0 text-right tabular-nums">{pct(s.share)}</span><span>{s.name}
                      <span className="text-[var(--fg-muted)]">{[s.organic_pct != null && `${s.organic_pct}% organic matter`, s.ph != null && `pH ${s.ph}`].filter(Boolean).map((x) => `, ${x}`)}</span></span></li>))}</ul></div>
              )}
              <div className="space-y-5">
                {f.crops && (
                  <div className="break-inside-avoid"><h3 className="font-semibold">What grew here</h3>
                    <table className="mt-1 w-full text-[13px] tabular-nums"><tbody>{f.crops.years.map((y) => (
                      <tr key={y.year} className="border-t border-[var(--border)]"><th scope="row" className="w-14 py-0.5 text-left font-medium">{y.year}</th><td>{y.cover.map((c) => `${c.name} ${pct(c.share)}`).join(', ')}</td></tr>))}</tbody></table></div>
                )}
                {f.terrain && <div className="break-inside-avoid"><h3 className="font-semibold">Lay of the land</h3>
                  <p className="text-[13px]">{f.terrain.low_ft.toLocaleString()} to {f.terrain.high_ft.toLocaleString()} ft above sea level. Average slope {f.terrain.slope_mean_pct}%; {pct(f.terrain.slope_shares[0] + f.terrain.slope_shares[1])} of the field is under 5%.</p></div>}
              </div>
            </div>
          )}
        </section>
      ))}

      {b.weather && (
        <section className="mt-9">
          <h2 className="border-b border-[var(--border-strong)] pb-1 text-[20px] font-semibold">Weather</h2>
          {b.weather.warnings.length > 0 && <Alerts list={b.weather.warnings} title="Warnings in this period" />}
          {b.weather.days.length > 0 && (
            <div className="mt-4 break-inside-avoid overflow-x-auto"><h3 className="font-semibold">Forecast when this report was made</h3>
              <table className="mt-1 w-full text-[13px] tabular-nums">
                <thead><tr className="text-left text-[var(--fg-muted)]">{['Day', 'Low', 'High', 'Rain', 'Gusts'].map((h) => <th key={h} scope="col" className="pr-3 font-medium">{h}</th>)}</tr></thead>
                <tbody>{b.weather.days.map((d) => (
                  <tr key={d.date} className="border-t border-[var(--border)]"><th scope="row" className="py-1 pr-3 text-left font-medium">{new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}</th>
                    <td className="pr-3">{dash(d.low_f, '°F')}</td><td className="pr-3">{dash(d.high_f, '°F')}</td><td className="pr-3">{dash(d.rain_chance, '%')}{!!d.rain_in && `, ${d.rain_in.toFixed(2)} in`}</td><td>{dash(d.gust_mph, ' mph')}</td></tr>))}</tbody>
              </table></div>
          )}
        </section>
      )}

      <section className="mt-9 break-inside-avoid border-t-2 border-[var(--fg)] pt-4 text-[12px] text-[var(--fg-muted)]">
        {b.missing.length > 0 && <><h2 className="text-[14px] font-semibold text-[var(--fg)]">What is missing</h2><ul className="mb-4 mt-1 list-disc pl-5">{b.missing.map((m) => <li key={m}>{m}</li>)}</ul></>}
        <h2 className="text-[14px] font-semibold text-[var(--fg)]">Where this comes from</h2>
        <p className="mt-1">Nothing in this report was measured on the ground. It is information, not an appraisal, an inspection or advice.</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">{b.sources.map((s) => <li key={s}>{s}</li>)}</ul>
      </section>
    </article>
  );
}

const Alerts = ({ list, title }: { list: AlertOut[]; title: string }) => (
  <div className="mt-4"><h3 className="font-semibold">{title}</h3>
    <ul className="mt-1 text-[13px]">{list.map((a, i) => (
      <li key={i} className="break-inside-avoid border-t border-[var(--border)] py-1.5"><span className="font-medium">{a.title}.</span> Raised {day(a.raised)}{a.outcome ? `. ${a.outcome}, ${day(a.closed!)}.` : ', still open.'}
        {a.summary && <span className="block text-[var(--fg-muted)]">{a.summary}</span>}</li>))}</ul></div>
);

// The farm's outline, drawn from the report itself: no map service, and it prints.
function Outline({ shapes }: { shapes: FieldReportBody['shapes'] }) {
  const rings = (g: GeoJSON.Geometry | null): number[][][] => (!g ? [] : g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : []);
  // Frame the fields. A small field would vanish inside a large farm, whose line may then run off the edge.
  const every = (shapes.fields.length ? shapes.fields.flatMap((f) => rings(f.shape)) : rings(shapes.farm)).flat();
  if (!every.length) return null;
  const xs = every.map((p) => p[0]), ys = every.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.cos(((y0 + y1) / 2) * Math.PI / 180); const S = 200; const size = Math.max((x1 - x0) * k, y1 - y0) || 1;
  const W = ((x1 - x0) * k / size) * S, H = ((y1 - y0) / size) * S;
  const path = (g: GeoJSON.Geometry | null) => rings(g).map((r) => `M${r.map(([x, y]) => `${(((x - x0) * k) / size * S).toFixed(1)},${(((y1 - y) / size) * S).toFixed(1)}`).join('L')}Z`).join('');
  return (
    <svg viewBox={`-14 -14 ${W + 28} ${H + 28}`} className="max-h-[220px] w-full overflow-hidden" role="img" aria-label={`Outline of the farm with ${shapes.fields.length} ${shapes.fields.length === 1 ? 'field' : 'fields'}. North is up.`}>
      <path d={path(shapes.farm)} fill="none" stroke="var(--fg-muted)" strokeWidth="1.5" strokeDasharray="4 3" />
      {shapes.fields.map((f) => <path key={f.name} d={path(f.shape)} fillRule="evenodd" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.5"><title>{f.name}</title></path>)}
    </svg>
  );
}
