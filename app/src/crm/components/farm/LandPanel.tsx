// Soil, slope and crop history for each field, from public maps.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';

type Part<T> = { data?: T; none?: 'no_map' | 'outline_too_small' | 'outline_too_large'; failed?: boolean } | null;
interface Soil {
  soils: { name: string; share: number; drainage: string | null; water_in: number | null; flooding: string | null; organic_pct: number | null; ph: number | null; sand_pct: number | null; clay_pct: number | null }[];
  others: number; drainage: { name: string; share: number }[]; mapped: number;
}
interface Crops { years: { year: number; cover: { name: string; share: number }[] }[] }
interface Terrain { low_ft: number; high_ft: number; slope_mean_pct: number; slope_shares: number[] }
interface Field { id: string; name: string; acres: number; soil: Part<Soil>; crops: Part<Crops>; terrain: Part<Terrain> }

const SLOPES = ['Nearly level, under 2%', 'Gentle, 2 to 5%', 'Rolling, 5 to 9%', 'Steep, 9 to 14%', 'Very steep, over 14%'];   // CLASSES in land_reader.py
const pct = (x: number) => (x > 0 && x < 0.01 ? 'under 1%' : `${Math.round(x * 100)}%`);
const NONE = { no_map: 'The public map does not cover this field.', outline_too_small: 'This field is too small for this map.', outline_too_large: 'This outline is too large. Draw single fields instead.' };

export function LandPanel({ farmId }: { farmId: string }) {
  const q = useQuery({
    queryKey: ['farm', 'land', farmId], queryFn: () => apiGet<{ working: boolean; fields: Field[] }>(`/farm/farms/${farmId}/land`),
    staleTime: 60 * 60_000, refetchInterval: (s) => (s.state.data?.working ? 3000 : false),
  });
  const [picked, pick] = React.useState<string | null>(null);
  if (q.isLoading) return <Note>Loading…</Note>;
  if (q.isError || !q.data) return <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load this. Reload the page to try again.</p>;
  const { fields, working } = q.data;
  if (!fields.length) return <Note>Draw the farm's boundary or a zone first. This fills in by itself after that.</Note>;
  const f = fields.find((x) => x.id === picked) ?? fields[0];
  const show = <T,>(p: Part<T>, body: (d: T) => React.ReactNode) =>
    p?.data ? body(p.data) : <p className="mt-2 text-[13px] text-[var(--fg-muted)]">
      {p?.none ? NONE[p.none] : working && !p?.failed ? 'Looking it up. This takes about a minute.' : "We couldn't reach this map. We'll try again within the hour."}</p>;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        {fields.length > 1 ? (
          <select aria-label="Field" value={f.id} onChange={(e) => pick(e.target.value)} className="h-9 max-w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]">
            {fields.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        ) : <span className="font-semibold">{f.name}</span>}
        <span className="tabular-nums text-[var(--fg-muted)]">{f.acres.toLocaleString()} acres</span>
      </div>

      <section>
        <h3 className="text-[14px] font-semibold">Soil</h3>
        {show(f.soil, (s) => <>
          <p className="mt-1 text-[13px] text-[var(--fg-muted)]">{s.drainage.map((d) => `${d.name}: ${pct(d.share)}`).join(', ')}.{s.mapped < 0.9 && ` The survey covers ${pct(s.mapped)} of this field.`}</p>
          <ul className="mt-2">
            {s.soils.map((x) => {
              const facts = [x.drainage, x.water_in !== null && `holds ${x.water_in} in of water in the top 3 ft`, x.organic_pct !== null && `${x.organic_pct}% organic matter`, x.ph !== null && `pH ${x.ph}`,
                x.sand_pct !== null && x.clay_pct !== null && `${Math.round(x.sand_pct)}% sand, ${Math.round(x.clay_pct)}% clay`, x.flooding && `floods: ${x.flooding.toLowerCase()}`].filter(Boolean);
              return (
                <li key={x.name} className="flex gap-3 border-t border-[var(--border)] py-2 text-[13px]">
                  <span className="w-12 shrink-0 text-right font-semibold tabular-nums">{pct(x.share)}</span>
                  <span className="min-w-0"><span className="block">{x.name}</span><span className="block text-[12px] tabular-nums text-[var(--fg-muted)]">{facts.length ? facts.join(', ') : 'Not rated by the survey'}</span></span>
                </li>
              );
            })}
          </ul>
          {s.others > 0 && <p className="text-[12px] text-[var(--fg-muted)]">And {s.others} more, each a small part.</p>}
        </>)}
      </section>

      <div className="grid gap-6 md:grid-cols-2">
        <section>
          <h3 className="text-[14px] font-semibold">What grew here</h3>
          {show(f.crops, (c) => (
            <table className="mt-2 w-full text-[13px] tabular-nums">
              <tbody>{c.years.map((y) => (
                <tr key={y.year} className="border-t border-[var(--border)]">
                  <th scope="row" className="w-14 py-1.5 text-left font-medium">{y.year}</th>
                  <td>{y.cover.map((k, i) => <span key={k.name + i} className={i ? 'text-[var(--fg-muted)]' : ''}>{i ? ', ' : ''}{k.name} {pct(k.share)}</span>)}</td>
                </tr>
              ))}</tbody>
            </table>
          ))}
        </section>
        <section>
          <h3 className="text-[14px] font-semibold">Lay of the land</h3>
          {show(f.terrain, (t) => <>
            <p className="mt-1 text-[13px] tabular-nums text-[var(--fg-muted)]">{t.low_ft.toLocaleString()} to {t.high_ft.toLocaleString()} ft above sea level. Average slope {t.slope_mean_pct}%.</p>
            <ul className="mt-2 space-y-2">
              {t.slope_shares.map((v, i) => v >= 0.005 && (
                <li key={SLOPES[i]} className="text-[13px]">
                  <div className="flex justify-between"><span>{SLOPES[i]}</span><span className="tabular-nums">{pct(v)}</span></div>
                  <div aria-hidden className="mt-1 h-1.5 rounded-full bg-[var(--surface-sunken)]"><div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${Math.max(1, v * 100)}%` }} /></div>
                </li>
              ))}
            </ul>
          </>)}
        </section>
      </div>

      <p className="max-w-[80ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">
        From public maps, not measured on your land. The soil survey describes whole areas and does not replace a soil test. Crop history is read from satellites: about 9 in 10 right for corn and soybeans, less for other crops. Slopes don't show terraces or ditches.
        Sources: USDA Natural Resources Conservation Service, SSURGO; USDA National Agricultural Statistics Service, Cropland Data Layer; U.S. Geological Survey, National Geospatial Program.
      </p>
    </div>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => <p className="py-6 text-center text-[13px] text-[var(--fg-muted)]">{children}</p>;
