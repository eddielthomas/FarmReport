// Water arrival clock: how long water usually takes to reach each probe after the meter starts,
// learned per block from its own rain-free waterings, and whether each watering was on time
// (api/v1/farm/features/water-arrival). The server learns, judges and words it; this only shows it.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Timer } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import { Button } from '@crm/components/ui/button';
import type { FeatureUi } from '../registry';

type Status = 'on_time' | 'early' | 'delayed' | 'waiting' | 'unknown';
interface Judged {
  probe_label: string; depth_cm: number; status: Status; detail: string | null; why?: string; lag_h: number | null;
  expected: { early_h: number; late_h: number; middle_h: number } | null; expected_by?: string;
  observation: string; inference: string | null; nextCheck: string | null;
}
interface Watering {
  id: string; zone_id: string | null; zone_name: string | null; day: string; starts_at: string; litres: number | null;
  origin: string; status: Status; depths: { depth_cm: number; probes: Judged[] }[];
}
interface Clock { state: 'learned' | 'unavailable'; middle_h?: number; early_h?: number; late_h?: number; arrivals: number; judged: number; share?: number; needed?: number; to?: string }
interface Block { zone_id: string | null; zone_name: string | null; origin: string; depths: { depth_cm: number; probes: { probe_label: string; clock: Clock }[] }[] }
interface Page {
  consent: boolean; state: string; reason?: string; blocks: Block[]; waterings: Watering[]; more?: boolean;
  settings: { min_arrivals: number; spread_k: number; arrival_share: number; max_gap_h: number; notice_days: number };
}

const muted = 'text-[12px] text-[var(--fg-muted)]';
const SHOWN = 12;
const inches = (cm: number) => `${Math.round((cm / 2.54) * 10) / 10} in`;
const gal = (l: number) => Math.round(l / 3.785411784).toLocaleString('en-US');
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
function duration(h: number | null | undefined) {
  if (h === null || h === undefined || !Number.isFinite(h)) return '';
  const m = Math.round(h * 60);
  if (m < 60) return `${m} min`;
  const hh = Math.floor(m / 60); const mm = m % 60;
  return mm ? `${hh} h ${mm} min` : `${hh} h`;
}
const usually = (c: { early_h?: number; late_h?: number }) => `${c.early_h ? `${duration(c.early_h)} to ` : 'within '}${duration(c.late_h)}`;

const WORDS: Record<Status, string> = { on_time: 'On time', early: 'Earlier than usual', delayed: 'Later than usual', waiting: 'Waiting', unknown: "Can't tell" };
const ORIGIN: Record<string, string> = { public_reference: 'Public research data, an example', simulated: 'Simulated example' };

function Chip({ status }: { status: Status }) {
  const strong = status === 'delayed';
  return (
    <span className={`inline-block rounded-[var(--radius-sm)] border px-1.5 py-px text-[12px] font-medium ${strong ? 'border-[var(--risk-high)] text-[var(--risk-high)]' : 'border-[var(--border-strong)] text-[var(--fg)]'}`}>
      {WORDS[status]}
    </span>
  );
}

function Clocks({ blocks, zoneOf }: { blocks: Block[]; zoneOf: (b: Block) => string }) {
  return (
    <div className="space-y-3">
      {blocks.map((b) => (
        <div key={`${b.origin}-${b.zone_id ?? 'farm'}`} className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)]">
          <table className="w-full min-w-[420px] text-left text-[13px]">
            <caption className="px-2 py-1.5 text-left text-[12px] text-[var(--fg-muted)]">
              {zoneOf(b)}: usual time from the meter starting to each probe rising{Object.hasOwn(ORIGIN, b.origin) ? ` (${ORIGIN[b.origin]})` : ''}
            </caption>
            <thead className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]"><tr>
              <th className="px-2 py-1.5 font-medium">Probe</th><th className="px-2 py-1.5 font-medium">Usually</th><th className="px-2 py-1.5 text-right font-medium">Rose after</th>
            </tr></thead>
            <tbody>{b.depths.flatMap((d) => d.probes.map((p) => (
              <tr key={`${d.depth_cm}-${p.probe_label}`} className="border-t border-[var(--border)] tabular-nums">
                <td className="px-2 py-1.5">{p.probe_label} at {inches(d.depth_cm)}</td>
                <td className="whitespace-nowrap px-2 py-1.5">
                  {p.clock.state === 'learned'
                    ? <>{usually(p.clock)} <span className={muted}>(middle {duration(p.clock.middle_h)})</span></>
                    : <span className={muted}>Still learning: {p.clock.arrivals} of {p.clock.needed} rain-free arrivals needed</span>}
                </td>
                <td className="whitespace-nowrap px-2 py-1.5 text-right">{p.clock.judged ? `${p.clock.arrivals} of ${p.clock.judged} waterings` : 'None yet'}</td>
              </tr>
            )))}</tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

// One probe in a line: its time, and its usual window when it was early or late.
function probeWords(p: Judged) {
  const usual = p.expected ? `usually ${usually(p.expected)}` : '';
  if (p.status === 'waiting') return `${p.probe_label} (${p.expected ? `expected ${usually(p.expected)}` : 'expected soon'})`;
  if (p.status === 'unknown') return p.lag_h !== null ? `${p.probe_label} ${duration(p.lag_h)}` : p.probe_label;
  if (p.lag_h === null) return `${p.probe_label} no rise (${usual})`;
  return p.status === 'on_time' ? `${p.probe_label} ${duration(p.lag_h)}` : `${p.probe_label} ${duration(p.lag_h)} (${usual})`;
}

// A watering: per depth, one line for each status with the probes in it; a reason once.
function WateringRow({ w }: { w: Watering }) {
  const checks = [...new Set(w.depths.flatMap((d) => d.probes.map((p) => p.nextCheck)).filter((x): x is string => !!x))];
  const lines = w.depths.flatMap((d) => {
    const groups = new Map<string, Judged[]>();
    for (const p of d.probes) {
      const k = `${p.status}|${p.detail ?? ''}`;
      groups.set(k, [...(groups.get(k) ?? []), p]);
    }
    return [...groups.values()].map((ps) => ({ key: `${d.depth_cm}|${ps[0].status}|${ps[0].detail ?? ''}`, depth: d.depth_cm, status: ps[0].status, probes: ps, why: ps[0].why ?? null }));
  });
  return (
    <li className="border-b border-[var(--border)] pb-3 last:border-b-0">
      <h3 className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[var(--fg)]">
        <span>Watering, {day(w.day)}</span><Chip status={w.status} />
      </h3>
      <p className={muted}>
        {w.zone_name ?? 'The farm (no blocks drawn)'}{w.litres !== null ? `, ${gal(w.litres)} gallons metered` : ', meter total not known'}.
      </p>
      {Object.hasOwn(ORIGIN, w.origin) && <p className="text-[12px] font-medium text-[var(--fg)]">{ORIGIN[w.origin]}</p>}
      <ul className="mt-1 space-y-1 text-[13px] tabular-nums">
        {lines.map((l) => (
          <li key={l.key}>
            <span className={`font-medium ${l.status === 'delayed' ? 'text-[var(--risk-high)]' : ''}`}>{WORDS[l.status]}</span> at {inches(l.depth)}: {l.probes.map(probeWords).join(', ')}.
            {l.why && <span className={`block ${muted}`}>{l.why}</span>}
          </li>
        ))}
      </ul>
      {checks.map((c) => <p key={c} className="mt-1 text-[12px] text-[var(--fg)]"><strong className="font-semibold">Next check:</strong> {c}</p>)}
    </li>
  );
}

function ArrivalPanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'water-arrival', farmId], queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/water-arrival`) });
  const [all, setAll] = React.useState(false);
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the water arrival times. Reload the page to try again.</p>;
  const p = q.data;
  if (p.reason === 'no_consent') return <EmptyNote>This farm has not given its data agreement, so its meter and probe records are not used.</EmptyNote>;
  if (!p.waterings.length) return <EmptyNote>No waterings yet. Bring in a water meter record, a rain gauge and soil probe records for the same block, and each watering appears here.</EmptyNote>;
  const zoneOf = (b: Block) => b.zone_name ?? (b.zone_id ? 'A block' : 'The farm (no blocks drawn)');
  const shown = all ? p.waterings : p.waterings.slice(0, SHOWN);
  const s = p.settings;
  return (
    <div className="space-y-4">
      <p className={`max-w-[75ch] ${muted}`}>
        How long water usually takes to reach each probe after the meter starts, learned from each block's own rain-free waterings.
        Each watering is compared only with the ones before it.
      </p>
      <Clocks blocks={p.blocks} zoneOf={zoneOf} />
      <section aria-label="Recent waterings" className="space-y-2">
        <h3 className="text-[13px] font-semibold text-[var(--fg)]">Recent waterings</h3>
        <ul className="space-y-3">{shown.map((w) => <WateringRow key={w.id} w={w} />)}</ul>
        {!all && p.waterings.length > SHOWN && <Button size="sm" variant="outline" onClick={() => setAll(true)}>Show all {p.waterings.length} waterings</Button>}
        {p.more && <p className={muted}>These are the 100 newest. Older ones are kept but not shown.</p>}
      </section>
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">
        A probe gets a usual time once it has risen after {s.min_arrivals} rain-free waterings with a timed meter start and no gap in its readings over {s.max_gap_h} hours.
        The usual time is the middle of those arrivals, plus or minus {s.spread_k} robust spreads, and never less than half an hour either side.
        A missing rise counts as late only for a probe that rose after at least {Math.round(s.arrival_share * 5)} of every 5 waterings.
        These are provisional settings. It does not allow for how much water was given.
        A late or missing rise is a reason to check, not a diagnosis: the probe may sit outside the wetted patch, the flow may have been low, or the valve may have opened late.
        Late waterings of the last {s.notice_days} days raise an alert.
      </p>
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(p.waterings.map((w) => w.origin))} />
    </div>
  );
}

const ui: FeatureUi = {
  name: 'water-arrival',
  farmPanels: [{ id: 'water-arrival', tab: 'water', order: 330, title: 'When does water reach the probes?', icon: Timer, capability: 'water-arrival', reading: true, wide: true, Panel: ArrivalPanel }],
};
export default ui;
