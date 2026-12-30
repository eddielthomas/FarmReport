// The drainage report: where water is likely to collect in each field, from public maps,
// with slope and the coming rain where the account has them. The same page for the
// customer, for paper, and for someone who opened a shared link. Nothing is looked up again.
import { ReportDoc, ReportSection } from '@crm/components/farm/ReportDoc';
import type { StoredReport } from '../registry';
import { FLOOD_ORDER, FLOOD_WORDS, FULL, WET_WORDS, day, feet, lineLabel, pct, zoneLabel, type Flood, type Soil, type Water } from './words';

interface Rain { inches: number | null; hours_without_amount: number; complete: boolean }
/** What water-map/rules.mjs composeReport() stores. A part the maps could not give is null. */
interface DrainageBody {
  farm: { name: string; acres: number | null };
  highlights: string[]; missing: string[]; sources: string[];
  fields: { name: string; acres: number | null; flood: Flood | null; soil: Soil | null; water: Water | null; slope: { mean_pct: number | null; level_share: number | null } | null; findings: string[] }[];
  rain: { issued_at: string | null; next3: Rain; next7: Rain; top_chance: number | null } | null;
  /** drainage-watch's reportSection(): only when the customer could use drainage watch. */
  measured?: Measured;
}
interface Measured {
  title: string; apart: string; source: string; state: 'shown' | 'none'; said: string; steady: number; not_judged: number;
  zones: { rank: number; zone: string; example: string | null; observations: string[]; inference: string | null; alternatives: string[];
    uncertainty: string[]; next_check: string | null; low_ground: string; greenness: string | null }[];
}

// The probe evidence, in its own section after the map findings. Never merged with them.
function MeasuredSection({ m }: { m: Measured }) {
  return (
    <ReportSection title={m.title}>
      <p className="text-[13px] text-[var(--fg-muted)]">{m.apart}</p>
      <p className="mt-2 text-[13px]">{m.said}</p>
      {m.zones.length > 0 && (
        <ol className="mt-2 space-y-3">
          {m.zones.map((z) => (
            <li key={`${z.rank}-${z.zone}`} className={`break-inside-avoid pt-2 text-[13px] ${row}`}>
              <h3 className="text-[14px] font-semibold">{z.rank}. {z.zone}: stays wet longer than similar soil</h3>
              {z.example && <p className="text-[12px] font-medium">{z.example}</p>}
              {z.observations.map((o) => <p key={o} className="mt-1">{o}</p>)}
              {z.inference && <p className="mt-1">{z.inference}</p>}
              {z.alternatives.length > 0 && <><p className="mt-1 text-[12px] text-[var(--fg-muted)]">Other explanations:</p>
                <ul className="list-disc pl-5 text-[12px] text-[var(--fg-muted)]">{z.alternatives.map((a) => <li key={a}>{a}</li>)}</ul></>}
              <p className="mt-1 text-[12px] text-[var(--fg-muted)]">{z.low_ground}{z.greenness ? ` ${z.greenness}` : ''}</p>
              {z.uncertainty.map((u) => <p key={u} className="mt-1 text-[12px] text-[var(--fg-muted)]">{u}</p>)}
              {z.next_check && <p className="mt-1"><span className="font-semibold">Check in person: </span>{z.next_check}</p>}
            </li>
          ))}
        </ol>
      )}
      {m.state === 'shown' && (m.steady > 0 || m.not_judged > 0) && (
        <p className="mt-2 text-[12px] text-[var(--fg-muted)]">
          {m.steady > 0 && `${m.steady} zone ${m.steady === 1 ? 'depth' : 'depths'} dried about as fast as similar soil.`}
          {m.steady > 0 && m.not_judged > 0 && ' '}
          {m.not_judged > 0 && `${m.not_judged} could not be judged yet; the farm's Water tab says why.`}
        </p>
      )}
    </ReportSection>
  );
}
const row = 'border-t border-[var(--border)]';
const Absent = ({ what }: { what: string }) => <p className="text-[13px] text-[var(--fg-muted)]">No {what} for this field. The reason is under "What is missing", below.</p>;
const inches = (r: Rain) => (r.inches === null ? 'not given' : `${r.complete && !r.hours_without_amount ? '' : 'at least '}${r.inches.toFixed(2)} in`);

export function DrainageReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as DrainageBody;
  return (
    <ReportDoc r={r} heading={b.farm?.name ?? 'Farm'} kind="Water and drainage" missing={b.missing ?? []} sources={b.sources ?? []}
      facts={[typeof b.farm?.acres === 'number' && `${b.farm.acres.toLocaleString('en-US')} acres`]}>
      <section className="mt-6 break-inside-avoid">
        <h2 className="text-[18px] font-semibold">In short</h2>
        <ul className="mt-2 list-disc space-y-1.5 pl-5">{(b.highlights ?? []).map((h) => <li key={h}>{h}</li>)}</ul>
        <p className="mt-3 text-[13px] text-[var(--fg-muted)]">Where water is likely to collect, read from public maps. Nobody visited the land, and it does not show where water is now or how long it stays after rain.</p>
      </section>

      {b.rain && (
        <ReportSection title="Coming rain">
          <div className="break-inside-avoid text-[13px] tabular-nums">
            <p>Next 3 days: {inches(b.rain.next3)}. Next 7 days: {inches(b.rain.next7)}.{b.rain.top_chance !== null && ` Highest chance of rain in any hour: ${b.rain.top_chance}%.`}</p>
            <p className="mt-1 text-[12px] text-[var(--fg-muted)]">A forecast{b.rain.issued_at ? ` issued ${day(b.rain.issued_at)}` : ''}, for the whole farm, not a measurement.</p>
          </div>
        </ReportSection>
      )}

      {(b.fields ?? []).map((f) => (
        <ReportSection key={f.name} title={`${f.name}${typeof f.acres === 'number' ? `, ${f.acres.toLocaleString('en-US')} acres` : ''}`}>
          {f.findings.length > 0 && <ul className="mb-4 list-disc space-y-1 pl-5 text-[13px]">{f.findings.map((x) => <li key={x}>{x}</li>)}</ul>}
          <div className="grid gap-6 sm:grid-cols-2 print:grid-cols-2">
            <div className="break-inside-avoid">
              <h3 className="text-[14px] font-semibold">Flood zones (FEMA)</h3>
              {f.flood ? (
                <table className="mt-1 w-full text-[13px] tabular-nums">
                  <tbody>
                    {FLOOD_ORDER.filter((k) => f.flood![k] > 0).map((k) => (
                      <tr key={k} className={row}><th scope="row" className="py-1 pr-3 text-left font-normal">{FLOOD_WORDS[k]}</th><td className="py-1 text-right">{pct(f.flood![k])}</td></tr>))}
                    {f.flood.mapped < FULL && <tr className={row}><th scope="row" className="py-1 pr-3 text-left font-normal">Not on FEMA's digital map</th><td className="py-1 text-right">{pct(1 - f.flood.mapped)}</td></tr>}
                  </tbody>
                </table>
              ) : <Absent what="flood zones" />}
              {f.flood && f.flood.zones.length > 0 && <p className="mt-1 text-[12px] tabular-nums">FEMA's zones: {f.flood.zones.map((z) => `${zoneLabel(z)} ${pct(z.share)}`).join(', ')}.</p>}
            </div>
            <div className="break-inside-avoid">
              <h3 className="text-[14px] font-semibold">Lay of the land</h3>
              {f.slope ? (
                <p className="mt-1 text-[13px] tabular-nums">
                  {f.slope.mean_pct !== null ? `Average slope ${f.slope.mean_pct}%.` : 'Average slope not given.'}
                  {f.slope.level_share !== null && ` ${pct(f.slope.level_share)} is nearly level (under 2%), where water drains off slowly.`}
                </p>
              ) : <Absent what="slope" />}
            </div>
          </div>

          <div className="mt-5 break-inside-avoid">
            <h3 className="text-[14px] font-semibold">Wet soils (USDA soil survey)</h3>
            {f.soil ? <>
              <p className="mt-1 text-[13px]">{f.soil.wet > 0 ? `${pct(f.soil.wet)} of this field is wet-prone, as the survey describes it.` : f.soil.mapped >= FULL ? 'None of this field is wet-prone, as the survey describes it.' : 'None of the part the survey covers is wet-prone, as it describes it.'}{f.soil.mapped < FULL && ` The survey covers ${pct(f.soil.mapped)} of it.`}</p>
              <ul className="mt-1 text-[13px]">
                {f.soil.units.filter((u) => u.wet.length).map((u) => (
                  <li key={u.name} className={`flex gap-3 py-1.5 ${row}`}>
                    <span className="w-14 shrink-0 text-right font-semibold tabular-nums">{pct(u.share)}</span>
                    <span className="min-w-0"><span className="block">{u.name}</span>
                      <span className="block text-[12px] text-[var(--fg-muted)]">{u.wet.map((w) => WET_WORDS[w]).join(', ')}{u.water_table_in !== null && u.wet.includes('water_table') ? ` (at ${u.water_table_in} in at its highest)` : ''}</span></span>
                  </li>))}
              </ul>
            </> : <Absent what="soil survey" />}
          </div>

          <div className="mt-5 break-inside-avoid">
            <h3 className="text-[14px] font-semibold">Streams, drainageways and ponds (USGS)</h3>
            {f.water ? (!f.water.lines.length && !f.water.bodies.length ? <p className="mt-1 text-[13px]">None mapped in or along this field.</p> : (
              <ul className="mt-1 text-[13px]">
                {f.water.lines.map((l) => <li key={`l${l.kind}${l.name}`} className={`flex justify-between gap-3 py-1 ${row}`}><span>{lineLabel(l)}</span><span className="tabular-nums text-[var(--fg-muted)]">{l.along_edge_only ? 'along the edge' : `${feet(l.inside_ft)} inside`}</span></li>)}
                {f.water.bodies.map((w) => <li key={`b${w.kind}${w.name}`} className={`flex justify-between gap-3 py-1 ${row}`}><span>{lineLabel(w)}</span><span className="tabular-nums text-[var(--fg-muted)]">{w.along_edge_only ? 'along the edge' : w.inside_acres < 0.1 ? 'under 0.1 acre inside' : `${w.inside_acres} acres inside`}</span></li>)}
              </ul>
            )) : <Absent what="stream map" />}
          </div>
        </ReportSection>
      ))}

      {b.measured && <MeasuredSection m={b.measured} />}
    </ReportDoc>
  );
}
