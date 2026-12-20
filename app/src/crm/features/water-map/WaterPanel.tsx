// Where water is likely to collect in each field, from public maps: FEMA flood zones, wet
// soils from the USDA soil survey, and streams, drainageways and ponds from USGS.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { FLOOD_ORDER, FLOOD_WORDS, FULL, NONE_WORDS, WET_WORDS, day, feet, lineLabel, pct, zoneLabel, type Flood, type Part, type Soil, type Water } from './words';

interface Field { id: string; name: string; acres: number; flood: Part<Flood>; soil: Part<Soil>; water: Part<Water>; findings: string[] }
/** live: false while the water map is paused (what is kept is shown, nothing is looked up). more: over 200 outlines, the rest not shown. */
interface Answer { supported: boolean; live?: boolean; working: boolean; more?: boolean; fields: Field[] }
const row = 'border-t border-[var(--border)]';

export function WaterPanel({ farmId }: { farmId: string }) {
  const q = useQuery({
    queryKey: ['farm', 'water-map', farmId], queryFn: () => apiGet<Answer>(`/farm/farms/${farmId}/water-map`),
    staleTime: 60 * 60_000, refetchInterval: (s) => (s.state.data?.working ? 3000 : false),
  });
  const [picked, pick] = React.useState<string | null>(null);
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load the water map. Reload the page to try again.</p>;
  const { supported, working, fields } = q.data;
  const live = q.data.live !== false;
  if (!supported) return <EmptyNote>The water map is read from US government maps, so it covers farms in the United States only.</EmptyNote>;
  if (!fields.length) return <EmptyNote>Draw the farm's boundary or a zone first. The water map fills in by itself after that.</EmptyNote>;
  const f = fields.find((x) => x.id === picked) ?? fields[0];

  function show<T>(p: Part<T>, body: (d: T) => React.ReactNode) {
    if (p && 'data' in p) return <>
      {p.stale && <p className="mt-1 text-[12px] text-[var(--fg-muted)]">We couldn't refresh this map, so this is what it said on {day(p.at)}.{live ? " We'll try again later." : ''}</p>}
      {body(p.data)}
    </>;
    // Never looked up is not the same as failed: say which.
    const why = p && 'none' in p ? (Object.hasOwn(NONE_WORDS, p.none) ? NONE_WORDS[p.none] : 'This map has nothing for this field.')
      : p && 'failed' in p ? (live ? "We couldn't reach this map. We'll try again later." : "We couldn't reach this map, and looking up is paused for now.")
        : working ? 'Looking it up. This takes about a minute.'
          : live ? 'Not looked up yet. Open this page again in a minute.' : 'Not looked up yet. Looking up is paused for now, so it fills in once the water map is running again.';
    return <p className="mt-2 text-[13px] text-[var(--fg-muted)]">{why}</p>;
  }
  const noMap = (p: Part<unknown>) => !!p && 'none' in p && p.none === 'no_map';
  const noCover = noMap(f.flood) && noMap(f.soil);
  const read = (p: Part<unknown>) => (p && 'data' in p && p.at ? ` Read ${day(p.at)}.` : '');

  return (
    <div className="space-y-6 text-[13px]">
      <p className="text-[var(--fg-muted)]">Where water is likely to collect, from public maps. It does not show where water is now or how long it stays after rain.</p>
      <div className="flex flex-wrap items-center gap-3">
        {fields.length > 1 ? (
          <select aria-label="Field" value={f.id} onChange={(e) => pick(e.target.value)} className="h-9 max-w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]">
            {fields.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        ) : <span className="font-semibold">{f.name}</span>}
        <span className="tabular-nums text-[var(--fg-muted)]">{f.acres.toLocaleString('en-US')} acres</span>
      </div>

      {q.data.more && <p className="text-[var(--fg-muted)]">Only the first {fields.length} fields are shown here.</p>}
      {f.findings.length > 0 && <ul className="list-disc space-y-1 pl-5">{f.findings.map((x) => <li key={x}>{x}</li>)}</ul>}

      <section>
        <h3 className="text-[14px] font-semibold">Flood zones</h3>
        {show(f.flood, (d) => <>
          <table className="mt-2 w-full max-w-[460px] tabular-nums">
            <tbody>
              {FLOOD_ORDER.filter((k) => d[k] > 0).map((k) => (
                <tr key={k} className={row}><th scope="row" className="py-1.5 pr-3 text-left font-normal">{FLOOD_WORDS[k]}</th><td className="py-1.5 text-right">{pct(d[k])}</td></tr>))}
              {d.mapped < FULL && <tr className={row}><th scope="row" className="py-1.5 pr-3 text-left font-normal">Not on FEMA's digital map</th><td className="py-1.5 text-right">{pct(1 - d.mapped)}</td></tr>}
            </tbody>
          </table>
          {d.zones.length > 0 && <p className="mt-2 tabular-nums">FEMA's zones, as lenders and insurers name them: {d.zones.map((z) => `${zoneLabel(z)} ${pct(z.share)}`).join(', ')}.</p>}
          <p className="mt-1 text-[12px] text-[var(--fg-muted)]">FEMA National Flood Hazard Layer{d.effective_to ? `, map panels in effect from ${day(d.effective_from)} to ${day(d.effective_to)}` : ''}.{read(f.flood)} These are flood insurance maps of river and coastal flooding, not of where rain water pools.</p>
        </>)}
      </section>

      <section>
        <h3 className="text-[14px] font-semibold">Wet soils</h3>
        {show(f.soil, (d) => <>
          <p className="mt-1">{d.wet > 0 ? `The soil survey describes ${pct(d.wet)} of this field as wet-prone.` : d.mapped >= FULL ? 'The soil survey describes none of this field as wet-prone.' : 'The soil survey describes none of the part it covers as wet-prone.'}{d.mapped < FULL && ` The survey covers ${pct(d.mapped)} of it.`}</p>
          <ul className="mt-2">
            {d.units.map((u) => (
              <li key={u.name} className={`flex gap-3 py-2 ${row}`}>
                <span className="w-12 shrink-0 text-right font-semibold tabular-nums">{pct(u.share)}</span>
                <span className="min-w-0">
                  <span className="block">{u.name}</span>
                  <span className="block text-[12px] tabular-nums text-[var(--fg-muted)]">
                    {u.wet.length ? `Wet-prone: ${u.wet.map((w) => WET_WORDS[w]).join(', ')}.` : 'Not wet-prone by the survey\'s ratings.'}
                    {[u.drainage, u.water_table_in !== null && `water table at ${u.water_table_in} in at its highest`].filter(Boolean).map((x) => ` ${x}.`).join('')}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {d.others > 0 && <p className="text-[12px] text-[var(--fg-muted)]">And {d.others} more, each a small part.</p>}
          <p className="mt-1 text-[12px] text-[var(--fg-muted)]">USDA soil survey (SSURGO){d.version ? `, version of ${day(d.version)}` : ''}.{read(f.soil)} It describes mapped areas, not single spots, and does not know about tile drains.</p>
        </>)}
      </section>

      <section>
        <h3 className="text-[14px] font-semibold">Streams, drainageways and ponds</h3>
        {show(f.water, (d) => <>
          {!d.lines.length && !d.bodies.length ? <p className="mt-1">{noCover ? 'USGS shows no stream, drainageway or pond here, but neither FEMA nor the soil survey has a map of this field, so it may lie outside what these maps cover.' : 'USGS maps no stream, drainageway or pond in or along this field.'}</p> : (
            <ul className="mt-2">
              {d.lines.map((l) => (
                <li key={`l${l.kind}${l.name}`} className={`flex justify-between gap-3 py-1.5 ${row}`}>
                  <span className="min-w-0">{lineLabel(l)}</span>
                  <span className="shrink-0 tabular-nums text-[var(--fg-muted)]">{l.along_edge_only ? 'along the edge' : `${feet(l.inside_ft)} inside`}</span>
                </li>))}
              {d.bodies.map((b) => (
                <li key={`b${b.kind}${b.name}`} className={`flex justify-between gap-3 py-1.5 ${row}`}>
                  <span className="min-w-0">{lineLabel(b)}</span>
                  <span className="shrink-0 tabular-nums text-[var(--fg-muted)]">{b.along_edge_only ? 'along the edge' : b.inside_acres < 0.1 ? 'under 0.1 acre inside' : `${b.inside_acres} acres inside`}</span>
                </li>))}
            </ul>
          )}
          <p className="mt-1 text-[12px] text-[var(--fg-muted)]">USGS 3D Hydrography Program{d.mapped_to ? `, features dated up to ${day(d.mapped_to)}` : ''}.{read(f.water)} Small ditches and tile lines are often missing, and a mapped channel may be dry most of the year.</p>
        </>)}
      </section>
    </div>
  );
}
