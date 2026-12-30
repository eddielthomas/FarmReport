// Repair follow-up: record a repair with its work-order times, and see whether the soil probes
// in that block respond again after it, against nearby unchanged blocks and earlier dates with
// no repair (api/v1/farm/features/irrigation-recovery). The server judges and words it.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Wrench } from 'lucide-react';
import { apiGet, apiPost, ApiError } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { EmptyNote } from '@crm/components/farm/Panel';
import { Button } from '@crm/components/ui/button';
import type { FeatureUi } from '../registry';
import { farmZone, showAt, showDay, wallToIso, wallWords } from './farm-time';

type State = 'restored' | 'not_restored' | 'too_early' | 'not_enough_data' | 'was_responding';
interface Share { responded: number; of: number }
interface Depth {
  depth_cm: number; state: State; detail: string | null; before: Share; after: Share;
  observation: string; inference: string | null; nextCheck: string | null; alternatives: string[];
}
interface Assessment {
  state: State | 'unavailable'; reason?: string; detail?: string | null; partial?: boolean; headline?: string;
  depths?: Depth[]; follow_up?: { due: string; basis: string } | null;
}
interface Repair {
  id: string; zone_id: string; zone_name: string | null; visit_id: string | null; work_order: string | null; what: string | null;
  found_at: string; fixed_at: string; origin: string; by_you: boolean; withdrawn: boolean; withdrawn_at: string | null;
  assessment: Assessment | null;
}
interface Page {
  consent: boolean; time_zone: string; zones: { id: string; name: string }[]; repairs: Repair[]; more?: boolean;
  settings: { min_before: number; min_after: number; responding: number; min_gain: number; min_placebo_dates: number; max_work_order: number; max_what: number };
}
interface Visit { id: string; zone_id: string | null; zone_name: string | null; created_at: string; origin: string }

const muted = 'text-[12px] text-[var(--fg-muted)]';
const failed = 'text-[13px] text-[var(--risk-high)]';
const field = 'block w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1.5 text-[13px]';
const newId = () => crypto.randomUUID();
const inches = (cm: number) => `${Math.round((cm / 2.54) * 10) / 10} in`;
// The line already starts with the depth: "At 11.8 in, the probes rose…" → "The probes rose…".
const withoutDepth = (s: string) => { const t = s.replace(/^At [\d.]+ in[,:] /, ''); return t.charAt(0).toUpperCase() + t.slice(1); };

const WORDS: Record<State, string> = {
  restored: 'Restored', not_restored: 'Not restored', too_early: 'Too early to tell', not_enough_data: 'Not enough data', was_responding: 'Was already responding',
};

function why(e: unknown): string {
  const code = e instanceof ApiError ? e.message : '';
  if (code === 'found_at_after_fixed_at') return 'The problem has to be found before the repair was finished.';
  if (code === 'fixed_at_is_in_the_future') return "The repair's finish time can't be in the future.";
  if (code === 'work_order_longer_than_a_year') return 'The two times are more than a year apart. Check them.';
  if (code === 'found_at_too_old') return 'That is more than ten years ago. Check the date.';
  if (code === 'visit_is_about_another_zone') return 'That field visit was to another block.';
  if (code === 'visits_not_available') return 'Field visits are not available on this farm, so a visit cannot be named.';
  if (code === 'too_many_repairs') return 'This farm has as many repairs recorded as it can hold.';
  if (code === 'client_id_used' || code === 'not_found') return 'This block or visit is no longer there. Reload the page.';
  return "That didn't save. Reload the page and try again.";
}

function Chip({ state }: { state: State }) {
  const strong = state === 'not_restored';
  return (
    <span className={`inline-block rounded-[var(--radius-sm)] border px-1.5 py-px text-[12px] font-medium ${strong ? 'border-[var(--risk-high)] text-[var(--risk-high)]' : 'border-[var(--border-strong)] text-[var(--fg)]'}`}>
      {WORDS[state]}
    </span>
  );
}

function useSave(farmId: string) {
  const qc = useQueryClient();
  const [said, setSaid] = React.useState('');
  const save = useMutation({
    mutationFn: async (job: { run: () => Promise<unknown>; said: string }) => { await job.run(); return job.said; },
    onMutate: () => setSaid(''),
    onSuccess: async (words) => { await qc.invalidateQueries({ queryKey: ['farm', 'irrigation-recovery', farmId] }); setSaid(words); },
  });
  return { save, said };
}

function Status({ save, said }: ReturnType<typeof useSave>) {
  if (save.isPending) return <p role="status" className={muted}>Saving…</p>;
  if (save.isError) return <p role="alert" className={failed}>{why(save.error)}</p>;
  if (said) return <p role="status" className="text-[12px] font-medium">{said}</p>;
  return null;
}

function RecordRepair({ farmId, zones, limits, tz }: { farmId: string; zones: Page['zones']; limits: Page['settings']; tz: string }) {
  const s = useSave(farmId);
  const [zone, setZone] = React.useState('');
  const [found, setFound] = React.useState('');
  const [fixed, setFixed] = React.useState('');
  const [order, setOrder] = React.useState('');
  const [what, setWhat] = React.useState('');
  const [visit, setVisit] = React.useState('');
  // Made once per form, so pressing twice (or a retry) records one repair.
  const [clientId, setClientId] = React.useState(newId);
  const { usable: visitsOn } = useCapability('action-cards');
  const visits = useQuery({
    queryKey: ['farm', 'visits', farmId], enabled: visitsOn, retry: false,
    queryFn: () => apiGet<{ visits: Visit[] }>(`/farm/farms/${farmId}/visits`),
  });
  // Only the farm's own visits to this block can be named (the server checks it too).
  const forZone = (visits.data?.visits ?? []).filter((v) => v.origin === 'observed' && !!zone && (!v.zone_id || v.zone_id === zone));
  // Both times are the farm's wall clock, whatever this device's zone is.
  const foundAt = found ? wallToIso(found, tz) : null;
  const fixedAt = fixed ? wallToIso(fixed, tz) : null;
  const foundMs = foundAt && 'iso' in foundAt ? Date.parse(foundAt.iso) : NaN;
  const fixedMs = fixedAt && 'iso' in fixedAt ? Date.parse(fixedAt.iso) : NaN;
  const problem = foundAt && 'error' in foundAt ? `When the problem was found: ${wallWords(foundAt.error)}`
    : fixedAt && 'error' in fixedAt ? `When the repair was finished: ${wallWords(fixedAt.error)}`
    : !found || !fixed ? null
    : foundMs > fixedMs ? 'The problem has to be found before the repair was finished.'
    : fixedMs > Date.now() + 10 * 60_000 ? "The repair's finish time can't be in the future." : null;
  const ready = !!zone && !!found && !!fixed && !problem;
  const done = () => { setClientId(newId()); setFound(''); setFixed(''); setOrder(''); setWhat(''); setVisit(''); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    s.save.mutate({
      run: () => apiPost(`/farm/farms/${farmId}/irrigation-recovery/repairs`, {
        client_id: clientId, zone_id: zone, found_at: new Date(foundMs).toISOString(), fixed_at: new Date(fixedMs).toISOString(),
        work_order: order.trim() || null, what: what.trim() || null, visit_id: visit || null,
      }),
      said: 'Repair recorded. Its follow-up is in the list below.',
    }, { onSuccess: done });
  };
  if (!zones.length) return <EmptyNote>This farm has no blocks yet. Draw a block to record a repair on it.</EmptyNote>;
  const id = (k: string) => `repair-${k}-${farmId}`;
  return (
    <form className="space-y-2 rounded-[var(--radius-lg)] border border-[var(--border)] p-3" onSubmit={submit}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={id('zone')} className="block text-[12px]">Block repaired</label>
          <select id={id('zone')} className={field} value={zone} onChange={(e) => { setZone(e.target.value); setVisit(''); }}>
            <option value="">Choose a block</option>
            {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={id('order')} className="block text-[12px]">Work order number (optional)</label>
          <input id={id('order')} className={field} value={order} maxLength={limits.max_work_order} onChange={(e) => setOrder(e.target.value)} />
        </div>
        <div>
          <label htmlFor={id('found')} className="block text-[12px]">When the problem was found</label>
          <input id={id('found')} type="datetime-local" className={field} value={found} onChange={(e) => setFound(e.target.value)} />
        </div>
        <div>
          <label htmlFor={id('fixed')} className="block text-[12px]">When the repair was finished</label>
          <input id={id('fixed')} type="datetime-local" className={field} value={fixed} onChange={(e) => setFixed(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor={id('what')} className="block text-[12px]">What was fixed (optional)</label>
          <input id={id('what')} className={field} value={what} maxLength={limits.max_what} onChange={(e) => setWhat(e.target.value)} />
        </div>
        {visits.isSuccess && forZone.length > 0 && (
          <div className="sm:col-span-2">
            <label htmlFor={id('visit')} className="block text-[12px]">Found on a field visit (optional)</label>
            <select id={id('visit')} className={field} value={visit} onChange={(e) => setVisit(e.target.value)}>
              <option value="">No visit</option>
              {forZone.map((v) => <option key={v.id} value={v.id}>{v.zone_name ?? 'A block'}, planned {showDay(v.created_at, tz)}</option>)}
            </select>
          </div>
        )}
      </div>
      <p className={muted}>Times are on the farm's clock ({tz === 'UTC' ? 'UTC' : tz.replace(/_/g, ' ')}), whatever this device's time zone is. Waterings between the two times are left out.</p>
      {problem && <p role="alert" className={failed}>{problem}</p>}
      <Button size="sm" type="submit" disabled={s.save.isPending || !ready}>Record repair</Button>
      <Status {...s} />
    </form>
  );
}

function Withdraw({ farmId, repair }: { farmId: string; repair: Repair }) {
  const s = useSave(farmId);
  const [asking, setAsking] = React.useState(false);
  if (!asking) return <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>Withdraw this repair</Button>;
  return (
    <div className="space-y-1 rounded-[var(--radius-md)] border border-[var(--border-strong)] p-2">
      <p className="text-[13px]">Withdraw this repair? It stays in the list, marked withdrawn, and is left out of every result.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={s.save.isPending}
          onClick={() => s.save.mutate({ run: () => apiPost(`/farm/farms/${farmId}/irrigation-recovery/repairs/${repair.id}/withdraw`), said: 'Repair withdrawn.' })}>Withdraw it</Button>
        <Button size="sm" variant="ghost" disabled={s.save.isPending} onClick={() => setAsking(false)}>Keep it</Button>
      </div>
      <Status {...s} />
    </div>
  );
}

function RepairRow({ farmId, r, canAct, tz }: { farmId: string; r: Repair; canAct: boolean; tz: string }) {
  const a = r.assessment;
  return (
    <li className={`border-b border-[var(--border)] pb-3 last:border-b-0 ${r.withdrawn ? 'opacity-70' : ''}`}>
      <h3 className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[var(--fg)]">
        <span>{r.zone_name ?? 'A block'}: repair finished {showAt(r.fixed_at, tz)}</span>
        {!r.withdrawn && a && a.state !== 'unavailable' && <Chip state={a.state} />}
        {r.withdrawn && <span className={muted}>Withdrawn{r.withdrawn_at ? ` on ${showDay(r.withdrawn_at, tz)}` : ''}</span>}
      </h3>
      <p className={muted}>
        Problem found {showAt(r.found_at, tz)}.{r.work_order ? ` Work order ${r.work_order}.` : ''}{r.what ? ` ${r.what}` : ''}
      </p>
      {!r.withdrawn && a?.state === 'unavailable' && a.reason === 'no_consent' && <p className={muted}>This farm has not given its data agreement, so its probe records are not used to follow this repair up.</p>}
      {!r.withdrawn && a && a.state !== 'unavailable' && (
        <div className="mt-1 space-y-1 text-[13px]">
          <p className="text-[var(--fg)]">{a.headline}</p>
          <ul className="space-y-1">
            {(a.depths ?? []).map((d) => (
              <li key={d.depth_cm}>
                <span className="font-medium">{inches(d.depth_cm)}: {WORDS[d.state]}.</span> {withoutDepth(d.observation)}
                {d.inference && d.state !== 'restored' && d.state !== 'too_early' && <span className={`block ${muted}`}>{d.inference}</span>}
                {d.nextCheck && <span className="block text-[12px]"><strong className="font-semibold">Next check:</strong> {d.nextCheck}</span>}
              </li>
            ))}
          </ul>
          {a.follow_up && (
            <p className="text-[12px]"><strong className="font-semibold">Follow up:</strong>{' '}
              {a.state === 'not_restored' ? 'visit the block now; the response has not come back.' : `on or after ${showDay(a.follow_up.due, tz)} (${a.follow_up.basis}).`}
            </p>
          )}
        </div>
      )}
      {canAct && !r.withdrawn && <div className="mt-1"><Withdraw farmId={farmId} repair={r} /></div>}
    </li>
  );
}

function RecoveryPanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'irrigation-recovery', farmId], queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/irrigation-recovery`) });
  const { usable } = useCapability('irrigation-recovery');
  const canAct = useHasRole('alert:manage') && usable;
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className={failed}>Couldn't load your repairs. Reload the page to try again.</p>;
  const p = q.data;
  const s = p.settings;
  const tz = farmZone(p.time_zone);
  return (
    <div className="space-y-4">
      <p className={`max-w-[75ch] ${muted}`}>
        Record a repair with when the problem was found and when it was fixed. After the next rain-free waterings, this shows whether the soil probes in that block rise again,
        compared with nearby blocks that had no repair and with earlier dates when nothing was fixed.
      </p>
      {canAct && <RecordRepair farmId={farmId} zones={p.zones} limits={s} tz={tz} />}
      {!p.consent && p.repairs.length > 0 && <p className={muted}>This farm has not given its data agreement, so its probe records are not used.</p>}
      {p.repairs.length === 0
        ? <EmptyNote>No repairs recorded yet. {canAct ? 'Record one above after the work is done.' : 'A manager or owner can record one.'}</EmptyNote>
        : <ul className="space-y-3">{p.repairs.map((r) => <RepairRow key={r.id} farmId={farmId} r={r} canAct={canAct} tz={tz} />)}</ul>}
      {p.more && <p className={muted}>Showing the 200 newest repairs.</p>}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">
        A depth responds when two of its three probes rise by at least 0.3 percentage points after a rain-free watering. It needs {s.min_before} such waterings before the problem was found
        and {s.min_after} after the repair. Restored means the probes rise again after at least 2 of every 3 waterings, the share of waterings with a rise went up by at least {Math.round(s.min_gain * 100)} percentage points
        more than in the nearby blocks, and by more than on any of at least {s.min_placebo_dates} earlier dates with no repair. These are provisional settings. This does not say why a response came back or did not, and it changes nothing on the farm.
      </p>
    </div>
  );
}

const ui: FeatureUi = {
  name: 'irrigation-recovery',
  farmPanels: [{ id: 'irrigation-recovery', tab: 'water', order: 340, title: 'Did the repair work?', icon: Wrench, capability: 'irrigation-recovery', reading: true, wide: true, Panel: RecoveryPanel }],
};
export default ui;
