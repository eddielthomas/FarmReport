// The land report itself: soil, drainage, crop history and slope for one outline, as the
// public maps had it on the day the report was made. The same page for the customer, for
// paper, and for someone who opened a shared link. Nothing here is looked up again.
import { ReportDoc, ReportSection } from '@crm/components/farm/ReportDoc';
import type { StoredReport } from '../registry';

type Outline = GeoJSON.Polygon | GeoJSON.MultiPolygon;
interface Soil {
  soils: { name: string; share: number; drainage: string | null; water_in: number | null; flooding: string | null; organic_pct: number | null; ph: number | null; sand_pct: number | null; clay_pct: number | null }[];
  others: number; drainage: { name: string; share: number }[]; mapped: number;
}
/** What report-land/rules.mjs stores. A part the maps could not give is null. */
export interface LandBody {
  name: string; acres: number; near: { lat: number; lon: number } | null; shape: Outline | null;
  highlights: string[]; missing: string[]; sources: string[];
  /** false: a part could not be reached, so the report cost nothing (the highlights say so). Older reports have none. */
  charged?: boolean;
  soil: Soil | null;
  crops: { years: { year: number; cover: { name: string; share: number }[] }[] } | null;
  terrain: { low_ft: number; high_ft: number; slope_mean_pct: number; slopes: { label: string; share: number | null }[] } | null;
}

const pct = (x: number) => (x > 0 && x < 0.01 ? 'under 1%' : `${Math.round(x * 100)}%`);
const where = (p: LandBody['near']) => p && `near ${Math.abs(p.lat).toFixed(2)}° ${p.lat >= 0 ? 'N' : 'S'}, ${Math.abs(p.lon).toFixed(2)}° ${p.lon >= 0 ? 'E' : 'W'}`;
const row = 'border-t border-[var(--border)]';

export function LandReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as LandBody;
  // A land report has no period: it is what the maps said on the day it was made.
  const made = { ...r, period_start: r.created_at, period_end: r.created_at };
  const floods = b.soil?.soils.filter((s) => s.flooding) ?? [];
  return (
    <ReportDoc r={made} heading={b.name} kind="Soil and land profile" missing={b.missing ?? []} sources={b.sources ?? []}
      facts={[typeof b.acres === 'number' && `${b.acres.toLocaleString('en-US')} acres`, where(b.near)]}>
      <div className="mt-6 grid gap-6 sm:grid-cols-[1fr_220px] print:grid-cols-[1fr_220px]">
        <section>
          <h2 className="text-[18px] font-semibold">In short</h2>
          <ul className="mt-2 list-disc space-y-1.5 pl-5">{(b.highlights ?? []).map((h) => <li key={h}>{h}</li>)}</ul>
          <p className="mt-3 text-[13px] text-[var(--fg-muted)]">Read from public maps for the outline shown. Nobody visited the land.</p>
        </section>
        <Sketch shape={b.shape} />
      </div>

      <ReportSection title="Soil">
        {b.soil ? <>
          <ul className="text-[13px]">
            {b.soil.soils.map((s) => {
              const facts = [s.drainage, s.water_in !== null && `holds ${s.water_in} in of water in the top 3 ft`, s.organic_pct !== null && `${s.organic_pct}% organic matter`, s.ph !== null && `pH ${s.ph}`,
                s.sand_pct !== null && s.clay_pct !== null && `${Math.round(s.sand_pct)}% sand, ${Math.round(s.clay_pct)}% clay`].filter(Boolean);
              return (
                <li key={s.name} className={`flex break-inside-avoid gap-3 py-1.5 ${row}`}>
                  <span className="w-16 shrink-0 text-right font-semibold tabular-nums">{pct(s.share)}</span>
                  <span className="min-w-0"><span className="block">{s.name}</span>
                    <span className="block text-[12px] tabular-nums text-[var(--fg-muted)]">{facts.length ? facts.join(', ') : 'The survey gives no figures for this soil.'}</span></span>
                </li>
              );
            })}
          </ul>
          {b.soil.others > 0 && <p className="mt-1 text-[12px] text-[var(--fg-muted)]">And {b.soil.others} more, each a small part of the outline.</p>}
        </> : <Absent />}
      </ReportSection>

      <ReportSection title="Drainage">
        {b.soil ? (
          <div className="break-inside-avoid">
            <table className="w-full max-w-[420px] text-[13px] tabular-nums">
              <thead><tr className="text-left text-[var(--fg-muted)]"><th scope="col" className="py-1 font-medium">Drainage class</th><th scope="col" className="py-1 text-right font-medium">Share of the outline</th></tr></thead>
              <tbody>{b.soil.drainage.map((d) => (
                <tr key={d.name} className={row}><th scope="row" className="py-1 text-left font-normal">{d.name === 'Not rated' ? 'Not rated by the survey' : d.name}</th><td className="py-1 text-right">{pct(d.share)}</td></tr>))}</tbody>
            </table>
            {floods.length > 0 && <p className="mt-2 text-[13px]">Flooding, as the survey rates it: {floods.map((s) => `${s.name} (${pct(s.share)} of the outline), ${s.flooding!.toLowerCase()}`).join('; ')}.</p>}
          </div>
        ) : <Absent />}
      </ReportSection>

      <ReportSection title="What grew here">
        {b.crops ? (
          <div className="break-inside-avoid">
            <table className="w-full text-[13px] tabular-nums">
              <thead><tr className="text-left text-[var(--fg-muted)]"><th scope="col" className="w-16 py-1 font-medium">Year</th><th scope="col" className="py-1 font-medium">Main cover, as a share of the outline</th></tr></thead>
              <tbody>{b.crops.years.map((y) => (
                <tr key={y.year} className={row}><th scope="row" className="py-1 text-left font-medium">{y.year}</th><td className="py-1">{y.cover.map((c) => `${c.name} ${pct(c.share)}`).join(', ')}</td></tr>))}</tbody>
            </table>
          </div>
        ) : <Absent />}
      </ReportSection>

      <ReportSection title="Lay of the land">
        {b.terrain ? (
          <div className="break-inside-avoid">
            <p className="text-[13px] tabular-nums">{b.terrain.low_ft.toLocaleString('en-US')} to {b.terrain.high_ft.toLocaleString('en-US')} ft above sea level. Average slope {b.terrain.slope_mean_pct}%.</p>
            <table className="mt-2 w-full max-w-[420px] text-[13px] tabular-nums">
              <thead><tr className="text-left text-[var(--fg-muted)]"><th scope="col" className="py-1 font-medium">Slope</th><th scope="col" className="py-1 text-right font-medium">Share of the outline</th></tr></thead>
              <tbody>{b.terrain.slopes.filter((s) => s.share !== null && s.share >= 0.005).map((s) => (
                <tr key={s.label} className={row}><th scope="row" className="py-1 text-left font-normal">{s.label}</th><td className="py-1 text-right">{pct(s.share!)}</td></tr>))}</tbody>
            </table>
          </div>
        ) : <Absent />}
      </ReportSection>
    </ReportDoc>
  );
}

const Absent = () => <p className="text-[13px] text-[var(--fg-muted)]">Not in this report. The reason is under "What is missing", below.</p>;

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
  // A degree of latitude is about 69 miles; a degree of longitude is that times the cosine of the latitude.
  const miles = (deg: number) => { const mi = deg * 69.1; return mi >= 0.2 ? `${mi.toFixed(mi >= 10 ? 0 : 1)} mi` : `${Math.round((mi * 5280) / 10) * 10} ft`; };
  return (
    <figure className="break-inside-avoid">
      <svg viewBox={`-14 -14 ${W + 28} ${H + 28}`} className="max-h-[220px] w-full overflow-hidden" role="img" aria-label="The outline of the land. North is up.">
        <path d={d} fillRule="evenodd" fill="var(--accent)" fillOpacity="0.18" stroke="var(--accent)" strokeWidth="1.5" />
      </svg>
      <figcaption className="mt-1 text-center text-[12px] text-[var(--fg-muted)]">The outline, north up. About {miles((x1 - x0) * k)} wide and {miles(y1 - y0)} tall.</figcaption>
    </figure>
  );
}
