// Sensor disagreement: an electrical soil-moisture estimate beside a soil probe in the same
// place. The server decides and words every comparison (api/v1/farm/features/sensor-disagreement);
// this shows it, keeps both raw readings on screen, and lets managers pair a probe with a zone.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitCompare } from 'lucide-react';
import { ApiError, apiDel, apiGet, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import { ShowAllZones, byNeed, useEditing, useMarkEditing, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import type { FeatureUi } from '../registry';

interface Pair { probe_id: string; probe_label: string; probe_depth_cm: number | null; estimate_depth_cm: number; support_note: string; origin: string }
interface Comparison {
  state: 'shown' | 'unavailable'; reason?: string; note?: string; detail?: string; detail_note?: string;
  local_day?: string | null; origin?: string | null; flagged?: boolean;
  observation?: string; inference?: string | null; alternatives?: string[]; nextCheck?: string | null;
  support?: { pairing: string; depth_cm: number; hours_apart: number; estimate_uncertainty: number | null; note: string };
  estimate_theta?: number; probe_theta?: number; difference_points?: number;
  estimate_inches_per_foot?: number; probe_inches_per_foot?: number;
}
interface Zone extends Comparison { zone_id: string; zone_name: string; pair: Pair | null; comparisons: Comparison[] }
interface Probe { id: string; label: string; depth_cm: number; zone_id: string | null; origin: string }
interface Page { consent: boolean; demo: boolean; caveat: string; threshold: { points: number; provisional: boolean }; probes: Probe[]; zones: Zone[] }

const ORIGIN: Record<string, string> = { public_reference: 'Public research example', simulated: 'Simulated example' };
const originWords = (o: string | null | undefined) => (o && Object.hasOwn(ORIGIN, o) ? ORIGIN[o] : null);
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const field = 'mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]';
const why = (c: Comparison) => c.detail_note ?? c.note ?? 'Nothing to compare.';

function DisagreementPanel({ farmId }: { farmId: string }) {
  const manages = useHasRole('farm:onboard');
  const usable = useCapability('sensor-disagreement').usable;
  const q = useQuery({
    queryKey: ['farm', 'sensor-disagreement', farmId],
    queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/sensor-disagreement`),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  // Worst first: the sensors disagree, then compared, then nothing to compare.
  // A zone whose pairing is being changed stays shown when the list is cut short, and one just saved stays shown if it moves.
  const { editing, mark } = useEditing();
  const top = useZoneLimit(React.useMemo(() => byNeed(q.data?.zones ?? [], (z) => [z.state !== 'shown' ? 2 : z.flagged ? 0 : 1], (z) => z.zone_name), [q.data]),
    undefined, { key: (z) => z.zone_id, editing });
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>Sensor comparisons are not available for this farm yet.</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the sensor comparisons. Reload the page to try again.</p>;
  const { consent, zones, caveat, probes } = q.data;
  if (zones.length === 0) return <EmptyNote>Draw a zone first. Sensors are compared zone by zone.</EmptyNote>;
  if (!consent) {
    return <EmptyNote>This farm has not agreed to its own records being used, so nothing is compared here. An account owner can give the agreement under Data agreement.</EmptyNote>;
  }
  const shown = zones.filter((z) => z.state === 'shown');
  return (
    <div className="space-y-3">
      {shown.length === 0 && (
        <p className="text-[13px] text-[var(--fg)]">
          No zone has a probe reading and a checked electrical estimate to compare yet. That is not an all-clear: it means nothing could be compared.
        </p>
      )}
      <div>
        <ul id={top.listId}>{top.shown.map((z) => <Row key={z.zone_id} z={z} farmId={farmId} probes={probes} canPair={manages && usable} mark={mark} pin={top.pin} />)}</ul>
        <ShowAllZones limit={top} order="those where the sensors disagree first" />
      </div>
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">{caveat}</p>
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(zones.flatMap((z) => [z.origin, z.pair?.origin]))} />
    </div>
  );
}

function Readings({ c }: { c: Comparison }) {
  if (c.estimate_theta == null || c.probe_theta == null) return null;
  return (
    <div className="max-w-full overflow-x-auto">
      <table className="mt-1 w-full min-w-[300px] text-left text-[12px] tabular-nums">
        <thead className="text-[var(--fg-muted)]"><tr><th className="py-1 pr-3 font-normal">Reading</th><th className="py-1 pr-3 font-normal">Water by volume</th><th className="py-1 font-normal">Inches per foot of soil</th></tr></thead>
        <tbody className="text-[var(--fg)]">
          <tr><td className="py-1 pr-3">Electrical estimate</td><td className="py-1 pr-3">{pct(c.estimate_theta)}</td><td className="py-1">{c.estimate_inches_per_foot}</td></tr>
          <tr><td className="py-1 pr-3">Soil probe</td><td className="py-1 pr-3">{pct(c.probe_theta)}</td><td className="py-1">{c.probe_inches_per_foot}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

type Keep = { mark: (id: string, on: boolean) => void; pin: (id: string) => void };

function Row({ z, farmId, probes, canPair, mark, pin }: { z: Zone; farmId: string; probes: Probe[]; canPair: boolean } & Keep) {
  const origin = originWords(z.origin) ?? originWords(z.pair?.origin);
  const status = z.state === 'unavailable' ? 'Not compared' : z.flagged ? 'Sensors disagree' : 'Sensors agree';
  return (
    <li className="break-words border-b border-[var(--border)] py-3 first:pt-0 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-[14px] font-medium text-[var(--fg)]">{z.zone_name}</span>
        <span className={`text-[12px] ${z.flagged ? 'font-medium text-[var(--fg)]' : 'text-[var(--fg-muted)]'}`}>{status}</span>
      </div>
      {origin && <p className="mt-1 text-[12px] font-medium text-[var(--fg)]">{origin}: not this farm's own record.</p>}
      {z.state === 'unavailable' ? (
        <p className="mt-1 text-[13px] text-[var(--fg-muted)]">{why(z)}</p>
      ) : (
        <div className="mt-1 space-y-1 text-[13px] text-[var(--fg)]">
          <p className="tabular-nums">{z.observation}</p>
          <Readings c={z} />
          {z.inference && <p>{z.inference}</p>}
          {z.nextCheck && <p><span className="font-medium">Next check:</span> {z.nextCheck}</p>}
          {z.support && <p className="text-[12px] text-[var(--fg-muted)]">{z.support.note} Readings {z.support.hours_apart} hours apart. Pairing: {z.support.pairing}</p>}
          {!!z.alternatives?.length && (
            <details className="text-[12px] text-[var(--fg-muted)]">
              <summary className="cursor-pointer">What else could explain it</summary>
              <ul className="mt-1 list-disc pl-5">{z.alternatives.map((a) => <li key={a}>{a}</li>)}</ul>
            </details>
          )}
        </div>
      )}
      {z.comparisons.length > 1 && (
        <details className="mt-1 text-[12px] text-[var(--fg-muted)]">
          <summary className="cursor-pointer">Earlier days ({z.comparisons.length - 1})</summary>
          <ul className="mt-1 space-y-1 tabular-nums">
            {z.comparisons.slice(1).map((c, i) => (
              <li key={`${c.local_day ?? 'none'}-${i}`}>
                {c.local_day ? day(c.local_day) : 'No day given'}:{' '}
                {c.state === 'shown' ? `estimate ${pct(c.estimate_theta ?? 0)}, probe ${pct(c.probe_theta ?? 0)}, ${Math.abs(c.difference_points ?? 0).toFixed(1)} points apart${c.flagged ? ', sensors disagree' : ''}` : why(c)}
              </li>
            ))}
          </ul>
        </details>
      )}
      <Pairing z={z} farmId={farmId} probes={probes} canPair={canPair} mark={mark} pin={pin} />
    </li>
  );
}

const REFUSED: Record<string, string> = {
  depth_not_matched: 'That probe is not at the depth you gave. Pick a probe at the depth the estimate stands for.',
  not_a_probe: 'That is not a soil probe.', unknown_probe: 'That probe is not on this farm.',
  probe_in_another_zone: 'That probe is in another zone.', invalid_support_note: 'Say in a few words why the probe measures the same soil.',
  invalid_estimate_depth_cm: 'Give the depth in whole centimeters.', no_consent: 'The farm has not agreed to its own records being used.',
  feature_not_available: 'This is paused, so nothing can be changed.',
};

function Pairing({ z, farmId, probes, canPair, mark, pin }: { z: Zone; farmId: string; probes: Probe[]; canPair: boolean } & Keep) {
  const qc = useQueryClient();
  const options = probes.filter((p) => !p.zone_id || p.zone_id === z.zone_id);
  const [editing, setEditing] = React.useState(false);
  const [asking, setAsking] = React.useState(false);
  const [probeId, setProbeId] = React.useState(z.pair?.probe_id ?? options[0]?.id ?? '');
  const [note, setNote] = React.useState(z.pair?.support_note ?? '');
  const [said, setSaid] = React.useState('');
  const url = `/farm/farms/${farmId}/sensor-disagreement/zones/${z.zone_id}/pair`;
  const chosen = options.find((p) => p.id === probeId);
  const done = (w: string) => { pin(z.zone_id); setSaid(w); setEditing(false); setAsking(false); return qc.invalidateQueries({ queryKey: ['farm', 'sensor-disagreement', farmId] }); };
  // The depth the estimate stands for is the chosen probe's: the server refuses any other.
  const save = useMutation({ mutationFn: () => apiPut(url, { probe_id: probeId, estimate_depth_cm: chosen?.depth_cm, support_note: note }), onSuccess: () => done('Saved the pairing.') });
  const clear = useMutation({ mutationFn: () => apiDel(url), onSuccess: () => done('Took the pairing away.') });
  const err = save.error ?? clear.error;
  useMarkEditing(mark, z.zone_id, editing || asking || save.isPending || clear.isPending);
  return (
    <div className="mt-2 text-[12px]">
      {z.pair && <p className="text-[var(--fg-muted)]">Paired with {z.pair.probe_label} at {z.pair.estimate_depth_cm} cm (about {(z.pair.estimate_depth_cm / 2.54).toFixed(0)} inches).</p>}
      <p role="status" className={said ? 'text-[var(--fg)]' : 'sr-only'}>{said}</p>
      {canPair && !editing && (
        <div className="mt-1 flex flex-wrap gap-2">
          {options.length > 0 && <Button size="md" variant="ghost" onClick={() => { save.reset(); setEditing(true); }}>{z.pair ? 'Change paired probe' : 'Pair a soil probe'}</Button>}
          {z.pair && !asking && <Button size="md" variant="ghost" onClick={() => setAsking(true)}>Remove pairing</Button>}
          {z.pair && asking && (
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-[var(--fg)]">Stop comparing this zone?</span>
              <Button size="md" variant="outline" disabled={clear.isPending} onClick={() => clear.mutate()}>Yes, remove it</Button>
              <Button size="md" variant="ghost" onClick={() => setAsking(false)}>Keep it</Button>
            </span>
          )}
          {options.length === 0 && !z.pair && <p className="text-[var(--fg-muted)]">Bring in soil probe records under Farm instruments to pair one with this zone.</p>}
        </div>
      )}
      {canPair && editing && (
        <form className="mt-2 grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <label className="block text-[12px] text-[var(--fg)]">Soil probe
            <select className={field} required value={probeId} onChange={(e) => setProbeId(e.target.value)}>
              {options.map((p) => <option key={p.id} value={p.id}>{p.label}, {p.depth_cm} cm{originWords(p.origin) ? ` (${originWords(p.origin)})` : ''}</option>)}
            </select>
          </label>
          <label className="block text-[12px] text-[var(--fg)]">Why it measures the same soil
            <input className={field} type="text" required minLength={3} maxLength={300} placeholder="For example: probe sits on the electrical survey line" value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <p className="text-[12px] text-[var(--fg-muted)] sm:col-span-2">Pair a probe only at the depth the electrical estimate stands for. Ask our science team if you are not sure.</p>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button size="md" type="submit" disabled={save.isPending || !chosen}>{save.isPending ? 'Saving…' : 'Save pairing'}</Button>
            <Button size="md" variant="ghost" type="button" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </form>
      )}
      {(save.isError || clear.isError) && (
        <p role="alert" className="text-[12px] text-[var(--risk-high)]">
          {(err instanceof ApiError && Object.hasOwn(REFUSED, err.message) ? REFUSED[err.message] : null) ?? "That didn't save. Try again."}
        </p>
      )}
    </div>
  );
}

const ui: FeatureUi = {
  name: 'sensor-disagreement',
  farmPanels: [{ id: 'sensor-disagreement', tab: 'water', order: 335, title: 'Do the soil sensors agree?', icon: GitCompare, capability: 'sensor-disagreement', reading: true, Panel: DisagreementPanel }],
};
export default ui;
