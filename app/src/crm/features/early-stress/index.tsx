// Early stress: zones where a checked heat reading came before greenness fell, or came while it
// still holds, offered for a look on the ground. The server decides and words everything
// (api/v1/farm/features/early-stress); this only shows it and records reviews and outcomes.
// It is never a prediction and never a reason to water on its own; the page says so first.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ThermometerSun } from 'lucide-react';
import { ApiError, apiGet, apiPost, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ShowAllZones, byNeed, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import { CertaintyLevel } from '@crm/features/certainty-labels/Certainty';
import type { FeatureUi } from '../registry';

type Origin = 'observed' | 'public_reference' | 'simulated';
type Outcome = 'found' | 'normal' | 'unknown';
interface Review { id: string; decision: 'inspect' | 'set_aside'; decided_at: string; through_day: string; outcome: Outcome | null; outcome_at: string | null }
interface Episode {
  start: string; end: string; peak_k: number; peak_f: number; readings: number; basis: 'peers' | 'own';
  state: 'came_before' | 'order_unclear' | 'not_first' | 'holding' | 'no_fall' | 'no_greenness';
  lead_min_days?: number; lead_max_days?: number; words: string;
}
interface Offer {
  start: string; end: string; state: 'holding' | 'came_before'; basis: 'peers' | 'own'; words: string; basis_words: string;
  review_state: 'waiting' | 'reviewed' | 'reviewed_earlier'; review: Review | null;
}
interface Zone {
  zone_id: string; zone_name: string; origin: Origin | null; episodes: Episode[]; offer: Offer | null;
  result: { state: 'shown' | 'unavailable'; reason?: string; note?: string; observation?: string; inference?: string | null; alternatives?: string[]; nextCheck?: string | null; source?: string | null };
}
interface Page {
  label: string; consent: boolean; demo: boolean;
  rule: { warm_k: number; warm_f: number; fall: number; lead_max_days: number; provisional: true };
  lead_seen: null | { came_before: { zone: string; start: string; lead_min_days: number; lead_max_days: number; basis: 'peers' | 'own' }[]; order_unclear: number; not_first: number; no_fall: number; open: number; note: string };
  zones: Zone[];
}

const muted = 'text-[12px] text-[var(--fg-muted)]';
const ORIGIN: Record<Origin, string | null> = { observed: null, public_reference: 'Example from public research data. Not your farm.', simulated: 'Simulated example. Not your farm.' };
const OUTCOMES: { id: Outcome; words: string }[] = [
  { id: 'found', words: 'Stress seen on the ground' },
  { id: 'normal', words: 'Nothing wrong found' },
  { id: 'unknown', words: "Couldn't tell" },
];
const outcomeWords = (o: Outcome) => OUTCOMES.find((x) => x.id === o)?.words ?? o;
const REFUSED: Record<string, string> = {
  offer_not_current: 'This has changed since the page loaded. Reload to see it as it is now.',
  already_reviewed: 'Someone already reviewed this. Reload to see their decision.',
  not_sent_to_look: 'This was set aside, so there is no finding to record.',
  feature_not_available: 'Early stress is paused, so nothing can be changed.',
};
const refused = (e: unknown) => (e instanceof ApiError && Object.hasOwn(REFUSED, e.message) ? REFUSED[e.message] : null);
const day = (ymd: string) => new Date(ymd.length === 10 ? `${ymd}T00:00:00Z` : ymd).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', timeZone: 'UTC', ...(ymd.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }),
});
const lead = (a: number, b: number) => (a === b ? `${b} days` : `${a} to ${b} days`);
const STATE: Record<Episode['state'], string> = {
  came_before: 'Heat came first', order_unclear: 'Order unclear', not_first: 'Greenness fell first',
  holding: 'Greenness holding so far', no_fall: 'No fall followed', no_greenness: 'Not enough greenness readings',
};
type Say = { said: (w: string) => void; failed: (e: unknown) => void };

function EarlyStressPanel({ farmId }: { farmId: string }) {
  const key = React.useMemo(() => ['farm', 'early-stress', farmId] as const, [farmId]);
  const qc = useQueryClient();
  const usable = useCapability('early-stress').usable;
  const canReview = useHasRole('alert:manage') && usable;
  const [said, setSaid] = React.useState('');
  const [problem, setProblem] = React.useState('');
  const q = useQuery({
    queryKey: key,
    queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/early-stress`),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const top = useZoneLimit(React.useMemo(() => byNeed(q.data?.zones ?? [], (z) => [z.offer ? 0 : z.result.state === 'shown' ? 1 : 2], (z) => z.zone_name), [q.data]));
  const say: Say = {
    said: (w) => { setProblem(''); setSaid(w); void qc.invalidateQueries({ queryKey: key }); },
    failed: (e) => { setSaid(''); setProblem(refused(e) ?? "Couldn't save that. Try again in a moment."); },
  };
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>Early stress is not available for this farm yet.</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load early stress. Reload the page to try again.</p>;
  const { label, consent, zones, lead_seen: seen, rule } = q.data;

  return (
    <div className="space-y-4">
      <div className="rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface-sunken)] p-3 text-[13px] leading-relaxed text-[var(--fg)]">
        <div className="flex flex-wrap items-center justify-between gap-2"><strong>{label}.</strong><CertaintyLevel level="thin" /></div>
        <p className="mt-1">
          This offers zones for a look on the ground. It does not tell what greenness does next, and it is never a reason to change watering on its own.
          Every offer waits for an owner or manager to review it.
        </p>
      </div>
      {zones.length === 0 && <EmptyNote>Draw a zone first. Early stress is looked at zone by zone.</EmptyNote>}
      {!consent && zones.length > 0 && (
        <EmptyNote>This farm has not agreed to its own records being used, so no heat figures are read here. An account owner can give the agreement under Data agreement.</EmptyNote>
      )}
      {consent && zones.length > 0 && zones.every((z) => z.result.state === 'unavailable') && (
        <p className="text-[13px] text-[var(--fg)]">
          Nothing to show yet: no zone has a checked heat figure to compare with its greenness. A missing figure is not an all-clear.
        </p>
      )}
      {consent && zones.length > 0 && (
        <div>
          <ul id={top.listId}>{top.shown.map((z) => <ZoneRow key={z.zone_id} farmId={farmId} z={z} canReview={canReview} say={say} />)}</ul>
          <ShowAllZones limit={top} order="those offered for a look first" />
        </div>
      )}
      {seen && (seen.came_before.length > 0 || seen.not_first + seen.no_fall + seen.order_unclear > 0) && (
        <section aria-label="Lead times seen so far" className="space-y-1 text-[13px] text-[var(--fg)]">
          <h3 className="text-[13px] font-semibold">Seen so far on this farm</h3>
          {seen.came_before.length > 0 ? (
            <ul className="list-disc pl-5 tabular-nums">
              {seen.came_before.map((x) => (
                <li key={`${x.zone}:${x.start}`}>{x.zone}, heat on {day(x.start)}: came {lead(x.lead_min_days, x.lead_max_days)} before the fall was seen{x.basis === 'own' ? ' (not stage-adjusted)' : ''}.</li>
              ))}
            </ul>
          ) : <p>No warm spell has yet been followed by a fall in greenness.</p>}
          <p className={muted}>
            Also: {seen.not_first} {seen.not_first === 1 ? 'time' : 'times'} greenness fell first; {seen.no_fall} {seen.no_fall === 1 ? 'time' : 'times'} no fall followed
            {seen.order_unclear ? `; ${seen.order_unclear} unclear` : ''}. {seen.note}
          </p>
        </section>
      )}
      <p role="status" className={said ? 'text-[13px] text-[var(--fg)]' : 'sr-only'}>{said}</p>
      {problem && <p role="alert" className="text-[13px] text-[var(--risk-high)]">{problem}</p>}
      {!usable && <p className={muted}>Early stress is paused. What is here stays readable; nothing can be changed.</p>}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">
        Heat figures are worked out and checked by our science team, not by this page. A zone counts as warm at {rule.warm_k} K ({rule.warm_f.toFixed(1)} °F) or more above its
        neighbours, and by more than the figure's uncertainty. Greenness counts as fallen after two clear passes in a row at least {rule.fall.toFixed(2)} lower, within {rule.lead_max_days} days.
        These are provisional starting points, not tested thresholds.
      </p>
    </div>
  );
}

function ZoneRow({ farmId, z, canReview, say }: { farmId: string; z: Zone; canReview: boolean; say: Say }) {
  const o = z.offer;
  const review = useMutation({
    mutationFn: (decision: 'inspect' | 'set_aside') => apiPost(`/farm/farms/${farmId}/early-stress/reviews`, { zone_id: z.zone_id, episode_start: o?.start, through_day: o?.end, state: o?.state, decision }),
    onSuccess: (_r, d) => say.said(d === 'inspect' ? `Reviewed: ${z.zone_name} is to be inspected.` : `Reviewed: ${z.zone_name} set aside.`),
    onError: say.failed,
  });
  const outcome = useMutation({
    mutationFn: (x: Outcome) => apiPut(`/farm/farms/${farmId}/early-stress/reviews/${o?.review?.id}/outcome`, { outcome: x }),
    onSuccess: (_r, x) => say.said(`Recorded for ${z.zone_name}: ${outcomeWords(x).toLowerCase()}.`),
    onError: say.failed,
  });
  const origin = z.origin ? ORIGIN[z.origin] : null;
  const rv = o?.review ?? null;
  const busy = review.isPending || outcome.isPending;
  return (
    <li className="break-inside-avoid border-b border-[var(--border)] py-3 first:pt-0 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-[14px] font-medium text-[var(--fg)]">{z.zone_name}</span>
        <span className={muted}>{o ? 'Offered for a look' : z.result.state === 'shown' ? 'Nothing to inspect now' : 'Not shown'}</span>
      </div>
      {origin && <p className="mt-1 text-[12px] font-medium text-[var(--fg)]">{origin}</p>}
      {z.result.state === 'unavailable' ? (
        <p className="mt-1 text-[13px] text-[var(--fg-muted)]">{z.result.note}</p>
      ) : (
        <div className="mt-1 space-y-1 text-[13px] text-[var(--fg)]">
          <p className="tabular-nums">{z.result.observation}</p>
          {z.result.inference && <p>{z.result.inference}</p>}
          {o && <p className={muted}>Greenness {o.basis_words}.</p>}
          {z.result.nextCheck && o && <p><span className="font-medium">Next:</span> {z.result.nextCheck}</p>}
        </div>
      )}
      {o && (
        <p className="mt-1.5 text-[12px] text-[var(--fg)]">
          {o.review_state === 'waiting' && 'Waiting for review by an owner or manager.'}
          {rv && o.review_state === 'reviewed' && (rv.decision === 'inspect' ? `Reviewed ${day(rv.decided_at)}: to be inspected.` : `Reviewed ${day(rv.decided_at)}: set aside.`)}
          {rv && o.review_state === 'reviewed_earlier' && `Reviewed ${day(rv.decided_at)} before newer heat readings. It can be reviewed again.`}
          {rv?.outcome && ` Found: ${outcomeWords(rv.outcome).toLowerCase()}.`}
        </p>
      )}
      {o && canReview && o.review_state !== 'reviewed' && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" type="button" disabled={busy} onClick={() => review.mutate('inspect')}>Inspect it</Button>
          <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => review.mutate('set_aside')}>Set aside</Button>
        </div>
      )}
      {o && canReview && rv?.decision === 'inspect' && o.review_state === 'reviewed' && (
        <fieldset className="mt-2">
          <legend className="text-[12px] text-[var(--fg)]">After the look: what was found?</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {OUTCOMES.map((x) => (
              <Button key={x.id} size="sm" type="button" variant={rv.outcome === x.id ? 'default' : 'outline'} aria-pressed={rv.outcome === x.id} disabled={busy}
                onClick={() => outcome.mutate(x.id)}>{x.words}</Button>
            ))}
          </div>
        </fieldset>
      )}
      {z.episodes.length > 0 && (
        <details className="mt-1.5 text-[12px] text-[var(--fg-muted)]">
          <summary className="cursor-pointer">Warm spells in this zone ({z.episodes.length})</summary>
          <ul className="mt-1 space-y-1">
            {z.episodes.map((e) => <li key={e.start}><span className="font-medium text-[var(--fg)]">{STATE[e.state]}.</span> {e.words}</li>)}
          </ul>
        </details>
      )}
      {o && !!z.result.alternatives?.length && (
        <details className="mt-1 text-[12px] text-[var(--fg-muted)]">
          <summary className="cursor-pointer">What else could explain it</summary>
          <ul className="mt-1 list-disc pl-5">{z.result.alternatives.map((a) => <li key={a}>{a}</li>)}</ul>
        </details>
      )}
    </li>
  );
}

const ui: FeatureUi = {
  name: 'early-stress',
  farmPanels: [{ id: 'early-stress', tab: 'crop', order: 330, title: 'Early stress', icon: ThermometerSun, capability: 'early-stress', reading: true, Panel: EarlyStressPanel }],
};
export default ui;
