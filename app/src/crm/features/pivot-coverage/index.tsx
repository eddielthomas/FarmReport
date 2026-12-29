// Pivot coverage: parts under a centre pivot that read warm pass after pass, for nozzle checks.
// The server decides and words every check (api/v1/farm/features/pivot-coverage); this only
// shows it, records reviews and outcomes, and never adds a claim of its own. Heat figures come
// from our science team. Not validated against field reports, and the page says so first.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleDashed } from 'lucide-react';
import { ApiError, apiDel, apiGet, apiPost, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ShowAllZones, byNeed, useEditing, useListLimit, useMarkEditing } from '@crm/components/farm/ZoneListLimit';
import { CertaintyLevel } from '@crm/features/certainty-labels/Certainty';
import type { FeatureUi } from '../registry';
import { PivotDrawing } from './PivotDrawing';
import { PivotForm, refusedWords, type PivotBody } from './PivotForm';
import { ORIGIN, day, ft, type Check, type Outcome, type Page, type Pivot } from './types';

const muted = 'text-[12px] text-[var(--fg-muted)]';
const OUTCOMES: { id: Outcome; words: string }[] = [
  { id: 'found', words: 'Fault seen on the ground' },
  { id: 'normal', words: 'Nothing wrong found' },
  { id: 'unknown', words: "Couldn't tell" },
];
const outcomeWords = (o: Outcome) => OUTCOMES.find((x) => x.id === o)?.words ?? o;
const REVIEW_REFUSED: Record<string, string> = {
  check_not_current: 'This check has changed since the page loaded. Reload to see it as it is now.',
  already_reviewed: 'Someone already reviewed this check. Reload to see their decision.',
  not_sent_to_look: 'This check was set aside, so there is no finding to record.',
  feature_not_available: 'Pivot coverage is paused, so nothing can be changed.',
};
const reviewRefused = (e: unknown) => (e instanceof ApiError && Object.hasOwn(REVIEW_REFUSED, e.message) ? REVIEW_REFUSED[e.message] : refusedWords(e));

type Say = { said: (w: string) => void; failed: (e: unknown) => void; key: readonly unknown[] };
// Worst first: pivots with checks waiting for review, then with checks, then judged, then not shown.
const pivotNeed = (p: Pivot) => [p.checks.some((c) => c.review_state !== 'reviewed') ? 0 : p.checks.length ? 1 : p.result.state === 'shown' ? 2 : 3];
// Checks waiting for review first, then those reviewed before newer passes; rings, then sectors, then single parts.
const REVIEW_RANK = { waiting: 0, reviewed_earlier: 1, reviewed: 2 } as const;
const KIND_RANK = { ring: 0, sector: 1, part: 2 } as const;
const checkNeed = (c: Check) => [REVIEW_RANK[c.review_state], KIND_RANK[c.kind]];

function NeedsChecking({ label }: { label: string }) {
  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface-sunken)] p-3 text-[13px] leading-relaxed text-[var(--fg)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{label}.</strong>
        <CertaintyLevel level="thin" />
      </div>
      <p className="mt-1">
        Every check waits for an owner or manager to review it before anyone acts on it. A warm part is a reason to look, not a diagnosis.
        Nothing here controls a pivot.
      </p>
    </div>
  );
}

function PivotCoveragePanel({ farmId }: { farmId: string }) {
  const key = React.useMemo(() => ['farm', 'pivot-coverage', farmId] as const, [farmId]);
  const qc = useQueryClient();
  const usable = useCapability('pivot-coverage').usable;
  const canSetup = useHasRole('farm:onboard') && usable;
  const canReview = useHasRole('alert:manage') && usable;
  const [said, setSaid] = React.useState('');
  const [problem, setProblem] = React.useState('');
  const [adding, setAdding] = React.useState(false);
  const q = useQuery({
    queryKey: key,
    queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/pivot-coverage`),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const { editing, mark } = useEditing();
  const top = useListLimit(React.useMemo(() => byNeed(q.data?.pivots ?? [], pivotNeed, (p) => p.name), [q.data]), undefined, { key: (p) => p.id, editing });
  const say: Say = {
    key,
    said: (w) => { setProblem(''); setSaid(w); void qc.invalidateQueries({ queryKey: key }); },
    failed: (e) => { setSaid(''); setProblem(reviewRefused(e) ?? "Couldn't save that. Try again in a moment."); },
  };
  const add = useMutation({
    mutationFn: (b: PivotBody) => apiPost<Pivot>(`/farm/farms/${farmId}/pivot-coverage/pivots`, b),
    onSuccess: (p) => { setAdding(false); say.said(`Added ${p.name}.`); },
    onError: say.failed,
  });

  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>Pivot coverage is not available for this farm yet.</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load pivot coverage. Reload the page to try again.</p>;
  const page = q.data;

  return (
    <div className="space-y-4">
      <NeedsChecking label={page.label} />
      {!page.consent && (
        <EmptyNote>This farm has not agreed to its own records being used, so no heat figures are read here. An account owner can give the agreement under Data agreement.</EmptyNote>
      )}
      {page.pivots.length === 0 ? (
        <EmptyNote>
          {canSetup ? 'No pivot is described yet. Add one below: where it is, and where its towers stand.' : 'No pivot is described yet. An owner or manager can add one.'}
        </EmptyNote>
      ) : (
        <div>
          <ul id={top.listId} className="space-y-5">{top.shown.map((p) => <PivotCard key={p.id} farmId={farmId} page={page} pivot={p} canSetup={canSetup} canReview={canReview} say={say} mark={mark} />)}</ul>
          <ShowAllZones limit={top} noun="pivots" order="those with checks to review first" />
        </div>
      )}
      <p role="status" className={said ? 'text-[13px] text-[var(--fg)]' : 'sr-only'}>{said}</p>
      {problem && <p role="alert" className="text-[13px] text-[var(--risk-high)]">{problem}</p>}
      {!usable && <p className={muted}>Pivot coverage is paused. What is here stays readable; nothing can be changed.</p>}
      {canSetup && (adding
        ? <PivotForm farmId={farmId} page={page} saving={add.isPending} onSave={(b) => add.mutate(b)} onCancel={() => setAdding(false)} />
        : page.pivots.length < 50 && <Button size="sm" variant="outline" type="button" onClick={() => { setSaid(''); setAdding(true); }}>Describe a pivot</Button>)}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">
        Heat figures are worked out and checked by our science team from satellite thermal images, not by this page. Each part is compared with the rest of the same pivot on the
        same pass. A part is marked when it read at least {page.rule.warm_k} K ({page.rule.warm_f.toFixed(1)} °F) warmer in at least {page.rule.need} of its
        last {page.rule.count} passes within {page.rule.window_days} days. These are provisional starting points, not tested thresholds.
      </p>
    </div>
  );
}

function PivotCard({ farmId, page, pivot: p, canSetup, canReview, say, mark }: {
  farmId: string; page: Page; pivot: Pivot; canSetup: boolean; canReview: boolean; say: Say; mark: (id: string, on: boolean) => void;
}) {
  const [editing, setEditing] = React.useState(false);
  const [removing, setRemoving] = React.useState(false);
  const checks = useListLimit(React.useMemo(() => byNeed(p.checks, checkNeed, (c) => c.title), [p.checks]));
  const url = `/farm/farms/${farmId}/pivot-coverage/pivots/${p.id}`;
  const change = useMutation({
    mutationFn: (b: PivotBody) => apiPut<Pivot & { changed: boolean }>(url, b),
    onSuccess: (r) => { setEditing(false); say.said(r.changed ? `Saved ${r.name}.` : 'Nothing changed.'); },
    onError: say.failed,
  });
  const remove = useMutation({
    mutationFn: () => apiDel(url),
    onSuccess: () => say.said(`Removed ${p.name}. Its reviews are kept as a record.`),
    onError: say.failed,
  });
  // A pivot being changed or removed stays shown when the list is cut short.
  useMarkEditing(mark, p.id, editing || removing || change.isPending);
  const origin = p.origin ? ORIGIN[p.origin] : null;
  const where = p.source === 'twin'
    ? (p.twin?.missing ? 'Its Twin Studio drawing is gone or is not a circle.' : `Shape from the Twin Studio pivot ${p.twin?.name ?? ''}`.trim())
    : 'Centre and radius entered here';
  const r = p.result;
  return (
    <li className="space-y-3 border-b border-[var(--border)] pb-5 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-[14px] font-semibold text-[var(--fg)] [overflow-wrap:anywhere]">{p.name}</h3>
        <span className={muted}>
          {p.radius_m ? `${ft(p.radius_m).toLocaleString('en-US')} ft radius · ` : ''}{p.towers_m.length} {p.towers_m.length === 1 ? 'tower' : 'towers'}
          {p.arc_from_deg !== null ? ` · ${Math.round(p.arc_from_deg)}° to ${Math.round(p.arc_to_deg ?? 0)}°` : ' · full circle'}
          {p.zone_name ? ` · ${p.zone_name}` : ''}
        </span>
      </div>
      <p className={muted}>{where}.</p>
      {origin && <p className="text-[12px] font-medium text-[var(--fg)]">{origin}</p>}
      {r.state === 'unavailable' ? (
        <p className="text-[13px] text-[var(--fg-muted)]">{r.note}</p>
      ) : (
        <div className="space-y-1 text-[13px] text-[var(--fg)]">
          <p>{r.observation}</p>
          {r.inference && <p>{r.inference}</p>}
          {r.nextCheck && <p><span className="font-medium">Next:</span> {r.nextCheck}</p>}
        </div>
      )}
      {p.parts.length > 0 && p.radius_m && <PivotDrawing parts={p.parts} radiusM={p.radius_m} name={p.name} />}
      {p.checks.length > 0 && (
        <div>
          <h4 className="text-[13px] font-semibold text-[var(--fg)]">Check these on the ground</h4>
          <ul id={checks.listId} className="mt-1">{checks.shown.map((c) => <CheckRow key={c.key} farmId={farmId} pivotId={p.id} c={c} canReview={canReview} say={say} />)}</ul>
          <ShowAllZones limit={checks} noun="checks" order="those waiting for review first" />
        </div>
      )}
      {p.held.length > 0 && (
        <p className={muted}>
          {p.held.length} {p.held.length === 1 ? 'part was' : 'parts were'} held back: the arm stood in much the same place at every warm pass, so the order it watered in could explain it.
        </p>
      )}
      {r.state === 'shown' && !!r.alternatives?.length && (
        <details className="text-[12px] text-[var(--fg-muted)]">
          <summary className="cursor-pointer">What else could explain a warm part</summary>
          <ul className="mt-1 list-disc pl-5">{r.alternatives.map((a) => <li key={a}>{a}</li>)}</ul>
        </details>
      )}
      {canSetup && !editing && !removing && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" type="button" onClick={() => setEditing(true)}>Change {p.name}</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setRemoving(true)}>Remove</Button>
        </div>
      )}
      {editing && <PivotForm farmId={farmId} page={page} pivot={p} saving={change.isPending} onSave={(b) => change.mutate(b)} onCancel={() => setEditing(false)} />}
      {removing && (
        <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--border-strong)] p-3 text-[13px]">
          <p>Remove {p.name}? Its description goes; any reviews and findings are kept as a record.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="destructive" type="button" disabled={remove.isPending} onClick={() => remove.mutate()}>Remove {p.name}</Button>
            <Button size="sm" variant="outline" type="button" onClick={() => setRemoving(false)}>Keep it</Button>
          </div>
        </div>
      )}
    </li>
  );
}

function CheckRow({ farmId, pivotId, c, canReview, say }: { farmId: string; pivotId: string; c: Check; canReview: boolean; say: Say }) {
  const review = useMutation({
    mutationFn: (decision: 'inspect' | 'set_aside') => apiPost(`/farm/farms/${farmId}/pivot-coverage/pivots/${pivotId}/reviews`, { check_key: c.key, through_day: c.through, decision }),
    onSuccess: (_r, d) => say.said(d === 'inspect' ? `Reviewed: ${c.title} is to be inspected.` : `Reviewed: ${c.title} set aside.`),
    onError: say.failed,
  });
  const outcome = useMutation({
    mutationFn: (o: Outcome) => apiPut(`/farm/farms/${farmId}/pivot-coverage/reviews/${c.review?.id}/outcome`, { outcome: o }),
    onSuccess: (_r, o) => say.said(`Recorded for ${c.title}: ${outcomeWords(o).toLowerCase()}.`),
    onError: say.failed,
  });
  const rv = c.review;
  const busy = review.isPending || outcome.isPending;
  const canDecide = canReview && c.review_state !== 'reviewed';
  return (
    <li className="break-inside-avoid border-b border-[var(--border)] py-3 last:border-b-0">
      <p className="text-[13px] font-medium text-[var(--fg)]">{c.title}</p>
      <p className="mt-0.5 text-[13px] text-[var(--fg)]">{c.observation}</p>
      <p className="mt-0.5 text-[13px] text-[var(--fg)]"><span className="font-medium">Check:</span> {c.check}</p>
      <details className="mt-1 text-[12px] text-[var(--fg-muted)]">
        <summary className="cursor-pointer">The passes behind it</summary>
        <div className="mt-1 max-w-full overflow-x-auto">
          <table className="min-w-[26rem] text-left align-top tabular-nums">
            <caption className="sr-only">Each part, and how much warmer than the rest of the pivot it read on each pass</caption>
            <thead><tr><th className="pr-3 font-medium">Part</th><th className="pr-3 font-medium">Warm in</th><th className="font-medium">Warmer than the rest, pass by pass</th></tr></thead>
            <tbody>
              {c.parts.map((pt) => (
                <tr key={`${pt.ring}:${pt.sector}`} className="align-top">
                  <td className="whitespace-nowrap pr-3">Ring {pt.ring}, sector {pt.sector}</td>
                  <td className="whitespace-nowrap pr-3">{pt.warm} of {pt.of}</td>
                  <td>{pt.passes.map((ps) => `${day(ps.day)}: ${ps.excess_f > 0 ? '+' : ''}${ps.excess_f.toFixed(1)} °F${ps.warm ? '' : ' (not warm)'}`).join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="mt-1.5 text-[12px] text-[var(--fg)]">
        {c.review_state === 'waiting' && 'Waiting for review by an owner or manager.'}
        {rv && c.review_state === 'reviewed' && (rv.decision === 'inspect' ? `Reviewed ${day(rv.decided_at)}: to be inspected.` : `Reviewed ${day(rv.decided_at)}: set aside.`)}
        {rv && c.review_state === 'reviewed_earlier' && `Reviewed ${day(rv.decided_at)} (${rv.decision === 'inspect' ? 'to be inspected' : 'set aside'}), before newer passes. It can be reviewed again.`}
        {rv?.outcome && ` Found: ${outcomeWords(rv.outcome).toLowerCase()}.`}
      </p>
      {canDecide && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" type="button" disabled={busy} onClick={() => review.mutate('inspect')}>Inspect it</Button>
          <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => review.mutate('set_aside')}>Set aside</Button>
        </div>
      )}
      {canReview && rv && rv.decision === 'inspect' && c.review_state === 'reviewed' && (
        <fieldset className="mt-2">
          <legend className="text-[12px] text-[var(--fg)]">After the look: what was found?</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {OUTCOMES.map((o) => (
              <Button key={o.id} size="sm" type="button" variant={rv.outcome === o.id ? 'default' : 'outline'} aria-pressed={rv.outcome === o.id} disabled={busy}
                onClick={() => outcome.mutate(o.id)}>{o.words}</Button>
            ))}
          </div>
        </fieldset>
      )}
    </li>
  );
}

const ui: FeatureUi = {
  name: 'pivot-coverage',
  farmPanels: [{ id: 'pivot-coverage', tab: 'water', order: 320, title: 'Pivot coverage', icon: CircleDashed, capability: 'pivot-coverage', reading: true, Panel: PivotCoveragePanel }],
};
export default ui;
