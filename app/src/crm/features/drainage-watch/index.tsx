// Drainage watch: zones whose soil stays wet longer than similar soil after rain or watering,
// ranked for a visit (api/v1/farm/features/drainage-watch). The server measures, judges and
// words every finding with provisional settings; this only shows it and adds no claim.
// Shown only to customers who can use the capability (the registry hides it otherwise).
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { CloudRain } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { Fold, sharedList } from '@crm/components/farm/Fold';
import { ShowAllZones, byNeed, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import { CopernicusCredit, CreditNote, ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import type { FeatureUi } from '../registry';

interface Result {
  state: 'shown' | 'unavailable'; reason?: string; detail?: string; say?: string; note?: string;
  observation?: string; inference?: string | null; alternatives?: string[]; nextCheck?: string | null; ageDays?: number | null; uncertainty?: string;
}
interface Soil { state: 'known' | 'none'; unit?: string | null; unit_share?: number | null; drainage?: string | null; why?: string }
interface Compared {
  day: string; kinds: string[]; rain_mm: number | null; rain_at_least: boolean;
  zone_h: number; zone_at_least: boolean; peer_h: number; peer_at_least: boolean; peers: number; ratio: number | null;
  verdict: 'slower' | 'not_slower' | 'undecided';
}
interface Unit {
  zone_id: string; origin: string; band: 'shallow' | 'deep'; depths: number[]; probes: number; soil: Soil;
  peer_basis: 'same_soil' | 'similar_soil' | null; judged: number; slower: number; flagged: boolean | null;
  result: Result; compared: Compared[];
}
interface Check {
  rank: number; zone_id: string; zone_name: string; origin: string; soil: Soil; bands: string[];
  low_ground: 'low' | 'not_low' | 'level' | 'unknown'; above_lowest_ft: number | null; level_share: number | null;
  greenness: { spells: number; compared: number; behind: number; dates: string[] } | null;
}
interface Page {
  consent: boolean; state?: string; reason?: string; detail?: string; zones: { id: string; name: string }[];
  has?: { soil: boolean; greenness: boolean }; origins?: string[]; check: Check[]; units: Unit[];
  zones_without_probes?: number; unzoned_probes?: number; gauges?: number;
  settings: { rain_event_mm: number; slower_ratio: number; slower_min_h: number; min_peers: number; min_events: number; window: number; need: number; follow_h: number; max_gap_h: number };
}

const small = 'text-[12px] text-[var(--fg-muted)]';
const inches = (cm: number) => `${Math.max(1, Math.round(cm / 2.54))} in`;
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', timeZone: 'UTC', ...(ymd.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }),
});
const hours = (h: number, atLeast: boolean) => {
  const lead = atLeast ? 'over ' : '';
  return h < 36 ? `${lead}${Math.max(1, Math.round(h))} h` : `${lead}${(Math.round((h / 24) * 10) / 10).toFixed(1)} days`;
};
const ORIGIN: Record<string, string> = {
  simulated: 'Simulated example: made-up records, never a real farm.',
  public_reference: 'Public research data, shown as an example.',
};
const LOW: Record<Check['low_ground'], (c: Check) => string> = {
  low: () => 'Yes, among the lowest zones on the farm',
  not_low: (c) => `No, about ${c.above_lowest_ft} ft above the lowest zone`,
  level: () => 'The zones are too close in height to tell',
  unknown: () => 'Not known',
};
const VERDICT: Record<Compared['verdict'], string> = { slower: 'Slower', not_slower: 'About the same or faster', undecided: 'Can\'t tell' };
const wetBy = (c: Compared) => {
  const rain = c.rain_mm === null ? null : `${c.rain_at_least ? 'at least ' : ''}${(c.rain_mm / 25.4).toFixed(2)} in of rain`;
  if (c.kinds.includes('rain') && c.kinds.includes('watering')) return `${rain ?? 'Rain'} and a watering`;
  return c.kinds.includes('rain') ? (rain ?? 'Rain') : 'A watering';
};
const soilWords = (s: Soil) => (s.state !== 'known' ? 'Not known'
  : s.unit ? `${s.unit}${s.unit_share ? ` (${Math.round(s.unit_share * 100)}% of the zone)` : ''}` : `${s.drainage} (survey drainage class)`);

function Compares({ list, name }: { list: Compared[]; name: string }) {
  return (
    <div className="mt-1 overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)]">
      <table className="w-full min-w-[440px] text-left text-[13px] tabular-nums">
        <caption className="sr-only">Hours to dry half-way back in {name}, beside zones on similar soil</caption>
        <thead className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]"><tr className="whitespace-nowrap">
          <th className="px-2 py-1 font-normal">Date</th><th className="px-2 py-1 font-normal">What wet it</th>
          <th className="px-2 py-1 text-right font-normal">This zone</th><th className="px-2 py-1 text-right font-normal">Similar soil (middle)</th>
          <th className="px-2 py-1 font-normal">Result</th>
        </tr></thead>
        <tbody>{list.map((c) => (
          <tr key={`${c.day}-${c.kinds.join()}`} className="whitespace-nowrap border-t border-[var(--border)]">
            <td className="px-2 py-1">{day(c.day)}</td><td className="px-2 py-1">{wetBy(c)}</td>
            <td className="px-2 py-1 text-right">{hours(c.zone_h, c.zone_at_least)}</td>
            <td className="px-2 py-1 text-right">{hours(c.peer_h, c.peer_at_least)} ({c.peers} zones)</td>
            <td className="px-2 py-1">{VERDICT[c.verdict]}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Alternatives({ list }: { list: string[] }) {
  return <ul className="list-disc pl-5">{list.map((a) => <li key={a} className={small}>{a}</li>)}</ul>;
}

function CheckItem({ c, units, has, sharedAlternatives, mixed }: { c: Check; units: Unit[]; has: Page['has']; sharedAlternatives: boolean; mixed: boolean }) {
  const flagged = units.filter((u) => u.zone_id === c.zone_id && u.origin === c.origin && u.flagged);
  const first = flagged[0]?.result;
  const newest = flagged.flatMap((u) => u.compared).sort((a, b) => b.day.localeCompare(a.day))[0] ?? null;
  const g = c.greenness;
  const green = !has?.greenness ? 'Not used: crop health is not available on this account'
    : !g || !g.spells ? 'Not known'
    : !g.compared ? 'No clear satellite reading of this zone and its comparison zones in the 5 to 30 days after'
    : `Behind the similar-soil zones by 0.10 or more after ${g.behind} of ${g.compared} slow-drying ${g.compared === 1 ? 'spell' : 'spells'}${g.compared < g.spells ? ` (${g.spells - g.compared} with no clear reading to compare)` : ''}`;
  return (
    <li className="border-b border-[var(--border)] py-3 last:border-b-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h4 className="text-[14px] font-semibold text-[var(--fg)]">{c.rank}. {c.zone_name}</h4>
        <span className="text-[13px] font-medium text-[var(--risk-high)]">Stays wet longer</span>
      </div>
      {mixed && Object.hasOwn(ORIGIN, c.origin) && <p className="text-[12px] font-medium text-[var(--fg)]">{ORIGIN[c.origin]}</p>}
      <div className="mt-1 space-y-1">
        {flagged.map((u) => <p key={u.band} className="text-[13px] text-[var(--fg)]">{u.result.observation}</p>)}
        {first?.inference && <p className={small}>{first.inference}</p>}
      </div>
      <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-[13px] sm:grid-cols-[max-content_1fr]">
        <dt className="text-[var(--fg-muted)]">Soil</dt><dd className="text-[var(--fg)]">{soilWords(c.soil)}</dd>
        <dt className="text-[var(--fg-muted)]">Low ground</dt><dd className="text-[var(--fg)]">{LOW[c.low_ground](c)}</dd>
        {c.level_share !== null && <><dt className="text-[var(--fg-muted)]">Nearly level</dt><dd className="text-[var(--fg)] tabular-nums">{Math.round(c.level_share * 100)}% of the zone has under 2% slope</dd></>}
        <dt className="text-[var(--fg-muted)]">Crop greenness</dt><dd className="text-[var(--fg)]">{green}</dd>
        {newest && <><dt className="text-[var(--fg-muted)]">Newest comparison</dt><dd className="text-[var(--fg)] tabular-nums">{day(newest.day)}{typeof first?.ageDays === 'number' && `, ${first.ageDays === 0 ? 'today' : first.ageDays === 1 ? '1 day ago' : `${first.ageDays} days ago`}`}</dd></>}
      </dl>
      {first?.uncertainty && <p className={`mt-1 ${small}`}><span className="font-medium text-[var(--fg)]">How sure:</span> {first.uncertainty}</p>}
      {first?.nextCheck && <p className="mt-2 text-[13px] text-[var(--fg)]"><strong className="font-semibold">Check in person:</strong> {first.nextCheck}</p>}
      <div className="mt-1 space-y-1">
        {flagged.map((u) => (
          <Fold key={u.band} what={`the ${u.compared.length} comparisons at ${u.depths.map(inches).join(' and ')}`} about={c.zone_name}>
            <Compares list={u.compared} name={c.zone_name} />
          </Fold>
        ))}
        {!sharedAlternatives && !!first?.alternatives?.length && <Fold what="what else could explain it" about={c.zone_name}><Alternatives list={first.alternatives} /></Fold>}
      </div>
    </li>
  );
}

const zoneStatus = (u: Unit) => (u.flagged === true ? 'Stays wet longer' : u.flagged === false ? 'Dries about as fast as similar soil' : 'Not judged yet');

function DrainagePanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'drainage-watch', farmId], queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/drainage-watch`) });
  const others = React.useMemo(() => (q.data?.units ?? []).filter((u) => !u.flagged), [q.data]);
  const names = React.useMemo(() => new Map((q.data?.zones ?? []).map((z) => [z.id, z.name])), [q.data]);
  const top = useZoneLimit(React.useMemo(() => byNeed(others, (u) => [u.flagged === false ? 0 : 1, u.band === 'shallow' ? 0 : 1], (u) => names.get(u.zone_id)), [others, names]));
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load drainage watch. Reload the page to try again.</p>;
  const p = q.data;
  if (p.reason === 'no_consent') return <EmptyNote>This farm has not given its data agreement, so its probe and rain gauge records are not used.</EmptyNote>;
  if (p.reason === 'no_instrument') return <EmptyNote>No soil probe records yet. Bring in probe and rain gauge records for at least three zones on the same soil, and each rain or watering is compared here.</EmptyNote>;
  if (!p.units.length) return <EmptyNote>None of this farm's soil probes is in a zone, so no zone can be compared. Give each probe its zone in the records you bring in.</EmptyNote>;
  const name = (id: string) => names.get(id) ?? 'A zone';
  const flaggedUnits = p.units.filter((u) => u.flagged);
  const alternatives = sharedList(flaggedUnits, (u) => u.result.alternatives, 2, true);
  const judged = p.units.some((u) => u.flagged !== null);
  const greenDates = p.check.flatMap((c) => c.greenness?.dates ?? []);
  const s = p.settings;
  const mixed = (p.origins ?? []).length > 1;
  return (
    <div className="space-y-4">
      {(p.origins ?? []).filter((o) => Object.hasOwn(ORIGIN, o)).map((o) => <p key={o} className="text-[12px] font-medium text-[var(--fg)]">{ORIGIN[o]}</p>)}
      {p.check.length > 0 ? (
        <section aria-labelledby={`dw-check-${farmId}`}>
          <h3 id={`dw-check-${farmId}`} className="text-[14px] font-semibold text-[var(--fg)]">
            Check {p.check.length === 1 ? 'this area' : `these ${p.check.length} areas`} in person
          </h3>
          <p className={small}>Most often slower first. A place on this list is a reason to look, not a finding of what is wrong.</p>
          <ol className="mt-1">{p.check.map((c) => <CheckItem key={`${c.origin}-${c.zone_id}`} c={c} units={p.units} has={p.has} sharedAlternatives={!!alternatives} mixed={mixed} />)}</ol>
          {alternatives && <Fold what="what else could explain these" className="mt-1"><Alternatives list={alternatives} /></Fold>}
        </section>
      ) : (
        <p className="text-[13px] text-[var(--fg)]">
          {judged ? 'No zone stands out: none took longer to dry than similar soil again and again.' : 'Nothing can be compared yet. Each zone below says what is missing.'}
        </p>
      )}
      {others.length > 0 && (
        <section aria-labelledby={`dw-others-${farmId}`}>
          <h3 id={`dw-others-${farmId}`} className="text-[13px] font-semibold text-[var(--fg)]">{p.check.length ? 'Other zones and depths' : 'Zones and depths'}</h3>
          <ul id={top.listId}>{top.shown.map((u) => (
            <li key={`${u.origin}-${u.zone_id}-${u.band}`} className="border-b border-[var(--border)] py-2 last:border-b-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="text-[13px] font-medium text-[var(--fg)]">{name(u.zone_id)}, {u.depths.map(inches).join(' and ')}</span>
                <span className="text-[13px] text-[var(--fg-muted)]">{zoneStatus(u)}</span>
              </div>
              {mixed && Object.hasOwn(ORIGIN, u.origin) && <p className="text-[12px] font-medium text-[var(--fg)]">{ORIGIN[u.origin]}</p>}
              <p className={small}>{u.result.state === 'shown' ? u.result.observation : (u.result.say ?? u.result.note)}</p>
            </li>
          ))}</ul>
          <ShowAllZones limit={top} noun="zones and depths" order="those compared first" />
        </section>
      )}
      {(!!p.zones_without_probes || !!p.unzoned_probes || p.gauges === 0) && (
        <ul className="list-disc space-y-0.5 pl-5">
          {!!p.zones_without_probes && <li className={small}>{p.zones_without_probes} {p.zones_without_probes === 1 ? 'zone has' : 'zones have'} no soil probes, so {p.zones_without_probes === 1 ? 'it is' : 'they are'} not judged.</li>}
          {!!p.unzoned_probes && <li className={small}>{p.unzoned_probes} {p.unzoned_probes === 1 ? 'probe has' : 'probes have'} no zone and {p.unzoned_probes === 1 ? 'is' : 'are'} left out.</li>}
          {p.gauges === 0 && <li className={small}>No rain gauge records, so only waterings are compared. Rain the probes saw but no record shows still stops a comparison.</li>}
        </ul>
      )}
      <Fold what="how this works">
        <div className="max-w-[75ch] space-y-1">
          <p className={small}>
            After each rain of {(s.rain_event_mm / 25.4).toFixed(2)} in or more on your own gauge, and each watering, we follow every probe from its highest
            reading until it is half-way back to where it started, for up to {Math.round(s.follow_h / 24)} days. A zone is compared with at
            least {s.min_peers} other zones whose probes sit at the same depth on the same soil, or failing that on soil of the same drainage
            class in the USDA soil survey. A comparison counts as slower when the zone took {s.slower_ratio} times as long as the middle of those
            zones and at least {s.slower_min_h} hours more. A zone is listed when it was slower in at least {s.need} of its last {s.window} comparisons,
            and in two thirds of them; with fewer than {s.min_events} there is no answer yet.
          </p>
          <p className={small}>
            If the soil is wetted again first, or a week passes, the time is given as "over" so many hours. A probe record that stops for more
            than {s.max_gap_h} hours breaks that comparison: missing readings are never counted as dry soil. Low ground is each zone's middle height
            on the USGS elevation map, within 10 ft of the lowest zone; greenness is from satellite passes 5 to 30 days after. Neither changes the list.
          </p>
          <p className={small}>
            These are provisional settings, not yet checked on a farm. This does not say why soil stays wet: it never decides that tile lines,
            ditches or compaction are at fault, and it changes nothing on its own. Look in person before acting.
          </p>
        </div>
      </Fold>
      {p.has?.soil && <CreditNote>Soil: Soil Survey Staff, NRCS, USDA, Soil Survey Geographic (SSURGO) Database. Heights: USGS 3D Elevation Program.</CreditNote>}
      <CopernicusCredit dates={greenDates} />
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(p.origins ?? [])} />
    </div>
  );
}

const ui: FeatureUi = {
  name: 'drainage-watch',
  farmPanels: [{ id: 'drainage-watch', tab: 'water', order: 325, title: 'Drainage watch: soil that stays wet longer', icon: CloudRain, capability: 'drainage-watch', reading: true, wide: true, Panel: DrainagePanel }],
};
export default ui;
