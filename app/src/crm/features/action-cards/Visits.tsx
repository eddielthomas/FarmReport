// Field visits: plan a visit to a zone, record each part of it, and set a day to look
// again. A visit that finds nothing is kept too. Server: api/v1/farm/features/action-cards/visits.mjs.
// Notes: docs/features/action-cards.md, "Field visits".
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost, apiPut, ApiError } from '@crm/lib/api';
import { useAuthStore, useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import { Button } from '@crm/components/ui/button';
import { day, person, type Job } from './types';
import {
  dueDay, today, FINDING_WORDS, ORIGIN_WORDS, STAGE_WORDS,
  type Finding, type Person, type Visit, type Visits,
} from './visit-types';

const muted = 'text-[12px] text-[var(--fg-muted)]';
const failed = 'text-[13px] text-[var(--risk-high)]';
const field = 'block w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1.5 text-[13px]';

const newId = () => crypto.randomUUID();

// What went wrong, in words.
function why(e: unknown): string {
  const code = e instanceof ApiError ? e.message : '';
  if (code === 'stale_version') return 'Someone else changed this visit since you opened it. It has been reloaded: check it and try again.';
  if (code === 'only_the_assignee') return 'Only the person the visit is given to can say they have seen it.';
  if (code === 'not_assignable') return 'That person cannot be given visits. Visits go to managers and owners of this account.';
  if (code === 'no_unflagged_zone') return 'Every zone has an open alert or an open visit, so there is no quiet zone to check at random.';
  if (code === 'not_visited_yet') return 'Mark the visit as done first.';
  if (code === 'no_finding_yet') return 'Record a finding first.';
  if (code === 'nobody_assigned') return 'Give the visit to someone first.';
  if (code === 'due_in_past') return 'Pick a day from today on.';
  if (code === 'not_found') return 'This visit or zone is no longer there. Reload the page.';
  return "That didn't save. Reload the page and try again.";
}

export function VisitsPanel({ farmId }: { farmId: string }) {
  const url = `/farm/farms/${farmId}/visits`;
  const q = useQuery({ queryKey: ['farm', 'visits', farmId], queryFn: () => apiGet<Visits>(url), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const { usable } = useCapability('action-cards');
  const canAct = useHasRole('alert:manage') && usable;
  const canExport = useHasRole('report:generate');
  const people = useQuery({ queryKey: ['farm', 'visits', farmId, 'people'], enabled: canAct && q.isSuccess, queryFn: () => apiGet<{ people: Person[] }>(`${url}/people`) });

  if (q.isPending) return <EmptyNote>Loading…</EmptyNote>;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>Field visits are not available on this farm yet.</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className={failed}>Couldn't load your field visits. Reload the page to try again.</p>;
  const d = q.data;
  return (
    <div className="space-y-3">
      <p className={`max-w-[75ch] ${muted}`}>
        Plan a visit to a zone, record what you found, and set a day to look again. A visit that finds nothing is kept too: it shows the zone was checked.
        Photos can't be added yet.
      </p>
      {canAct && <PlanVisit farmId={farmId} zones={d.zones} people={people.data?.people ?? []} />}
      {canExport && d.visits.length > 0 && <ExportButton farmId={farmId} />}
      {d.more && <p className={muted}>Showing the first 200 visits: open ones first, then the newest.</p>}
      {d.visits.length === 0
        ? <EmptyNote>No visits yet. {canAct ? 'Plan one above, or check a quiet zone at random.' : 'A manager or owner can plan one.'}</EmptyNote>
        : (
          <ul className="space-y-3">
            {d.visits.map((v) => <VisitRow key={v.id} farmId={farmId} visit={v} canAct={canAct} people={people.data?.people ?? []} noteMax={d.limits.note} actionMax={d.limits.action} />)}
          </ul>
        )}
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(d.visits.map((v) => v.origin))} />
    </div>
  );
}

function useSave(farmId: string) {
  const qc = useQueryClient();
  const [said, setSaid] = React.useState('');
  const save = useMutation({
    mutationFn: async (job: Job) => { await job.run(); return job.said; },
    onMutate: () => setSaid(''),
    onSuccess: async (words) => { await qc.invalidateQueries({ queryKey: ['farm', 'visits', farmId] }); setSaid(words); },
    // Someone else may have changed it (409): show what is there now.
    onError: () => { void qc.invalidateQueries({ queryKey: ['farm', 'visits', farmId] }); },
  });
  return { save, said };
}

function Status({ save, said }: ReturnType<typeof useSave>) {
  if (save.isPending) return <p role="status" className={muted}>Saving…</p>;
  if (save.isError) return <p role="alert" className={failed}>{why(save.error)}</p>;
  if (said) return <p role="status" className="text-[12px] font-medium">{said}</p>;
  return null;
}

function PlanVisit({ farmId, zones, people }: { farmId: string; zones: Visits['zones']; people: Person[] }) {
  const s = useSave(farmId);
  const [zone, setZone] = React.useState('');
  const [to, setTo] = React.useState('');
  // Made once per form, so pressing twice (or a retry) makes one visit.
  const [clientId, setClientId] = React.useState(newId);
  const url = `/farm/farms/${farmId}/visits`;
  const done = () => { setClientId(newId()); setZone(''); };
  const plan = (e: React.FormEvent) => {
    e.preventDefault();
    s.save.mutate({ run: () => apiPost(url, { client_id: clientId, zone_id: zone, assign_to: to || null }), said: 'Visit planned.' }, { onSuccess: done });
  };
  const random = () => s.save.mutate({ run: () => apiPost(`${url}/sample`, { client_id: clientId, assign_to: to || null }), said: 'A quiet zone was chosen at random. Its visit is in the list.' }, { onSuccess: done });
  if (zones.length === 0) return <EmptyNote>This farm has no zones yet. Draw a zone to plan visits to it.</EmptyNote>;
  return (
    <form className="space-y-2 rounded-[var(--radius-lg)] border border-[var(--border)] p-3" onSubmit={plan}>
      <div className="flex flex-wrap gap-3">
        <div className="min-w-[12rem] flex-1">
          <label htmlFor={`visit-zone-${farmId}`} className="block text-[12px]">Zone to visit</label>
          <select id={`visit-zone-${farmId}`} className={field} value={zone} onChange={(e) => setZone(e.target.value)}>
            <option value="">Choose a zone</option>
            {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
        </div>
        <div className="min-w-[12rem] flex-1">
          <label htmlFor={`visit-to-${farmId}`} className="block text-[12px]">Give it to (optional)</label>
          <select id={`visit-to-${farmId}`} className={field} value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Nobody yet</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={s.save.isPending || !zone}>Plan visit</Button>
        <Button size="sm" type="button" variant="outline" disabled={s.save.isPending} onClick={random}>Check a quiet zone at random</Button>
      </div>
      <p className={muted}>
        "At random" picks a zone with no open alert and no open visit, so quiet zones get looked at too. How it was picked is saved with the visit.
      </p>
      <Status {...s} />
    </form>
  );
}

function ExportButton({ farmId }: { farmId: string }) {
  const [state, setState] = React.useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  const go = async () => {
    setState('busy');
    try {
      const data = await apiGet<unknown>(`/farm/farms/${farmId}/visits/export`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `field-visits-${today()}.json`;
      a.click(); URL.revokeObjectURL(a.href);
      setState('done');
    } catch { setState('failed'); }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={state === 'busy'} onClick={() => void go()}>Download visits as a file</Button>
      <span className={muted}>The file leaves out people's names, notes and what was done, so it can be passed on.</span>
      {state === 'done' && <span role="status" className="text-[12px] font-medium">Downloaded.</span>}
      {state === 'failed' && <span role="alert" className={failed}>Couldn't make the file. Try again.</span>}
    </div>
  );
}

const by = (name: string | null) => person(name);

function VisitRow({ farmId, visit: v, canAct, people, noteMax, actionMax }: {
  farmId: string; visit: Visit; canAct: boolean; people: Person[]; noteMax: number; actionMax: number;
}) {
  const s = useSave(farmId);
  const me = useAuthStore((st) => st.user?.id ?? null);
  const url = `/farm/farms/${farmId}/visits/${v.id}`;
  const put = (step: string, body: Record<string, unknown>, said: string, onSuccess?: () => void) =>
    s.save.mutate({ run: () => apiPut(`${url}/${step}`, { version: v.version, ...body }), said }, { onSuccess });
  const origin = ORIGIN_WORDS[v.origin];
  const overdue = v.recheck && !v.reviewed && v.recheck.due < today();

  return (
    <li className="min-w-0 space-y-2 rounded-[var(--radius-lg)] border border-[var(--border)] p-3 break-inside-avoid">
      <div>
        <h3 className="text-[13px] font-semibold">{v.zone_name ?? 'A zone that has since been removed'}</h3>
        <p className={muted}>
          {v.kind === 'sample' ? 'Random check of a quiet zone' : 'Planned visit'}, since {day(v.created_at)}. {STAGE_WORDS[v.stage]}.
          {v.follows_id ? ' A return visit.' : ''}
        </p>
        {origin && <p className="text-[12px] font-medium">{origin}</p>}
      </div>

      <ul className="space-y-1 text-[13px]">
        <li>{v.assigned ? <>Given to {by(v.assigned.to)} by {by(v.assigned.by)}, {day(v.assigned.at)}</> : <span className={muted}>Not given to anyone</span>}</li>
        {v.acknowledged && <li>Seen by {by(v.acknowledged.by)}, {day(v.acknowledged.at)}</li>}
        <li>{v.visited ? <>Visited by {by(v.visited.by)}, {day(v.visited.at)}</> : <span className={muted}>Not visited yet</span>}</li>
        {v.finding && (
          <li>
            <span className="font-medium">Finding: {FINDING_WORDS[v.finding.value]}</span>, recorded by {by(v.finding.by)}, {day(v.finding.at)}
            {v.finding.note && <p className="whitespace-pre-wrap break-words">{v.finding.note}</p>}
          </li>
        )}
        {v.action && <li>What was done: <span className="whitespace-pre-wrap break-words">{v.action.text}</span> ({by(v.action.by)}, {day(v.action.at)})</li>}
        {v.recheck && <li>Look again by {dueDay(v.recheck.due)}{overdue ? ' (overdue)' : ''}, set by {by(v.recheck.by)}</li>}
        {v.reviewed && <li>Reviewed by {by(v.reviewed.by)}, {day(v.reviewed.at)}</li>}
      </ul>

      {canAct && (
        <details className="text-[13px]">
          <summary className="cursor-pointer text-[12px] text-[var(--fg-muted)]">Record part of this visit</summary>
          <div className="mt-2 space-y-3">
            <Assign v={v} people={people} busy={s.save.isPending} onSave={(userId) => put('assign', { user_id: userId }, userId ? 'Visit given.' : 'Visit released.')} />
            <div className="flex flex-wrap gap-2">
              {v.assigned && !v.acknowledged && v.assigned.to_id === me && (
                <Button size="sm" variant="outline" disabled={s.save.isPending} onClick={() => put('acknowledge', {}, 'Marked as seen.')}>I've seen this visit</Button>
              )}
              {!v.visited && <Button size="sm" variant="outline" disabled={s.save.isPending} onClick={() => put('visit', {}, 'Marked as visited.')}>Mark as visited today</Button>}
              {v.finding && !v.reviewed && <Button size="sm" variant="outline" disabled={s.save.isPending} onClick={() => put('review', {}, 'Marked as reviewed.')}>Mark as reviewed</Button>}
            </div>
            {v.visited && <FindingForm v={v} max={noteMax} busy={s.save.isPending} onSave={(finding, note) => put('finding', { finding, note: note || null }, 'Finding saved.')} />}
            {v.visited && <ActionForm v={v} max={actionMax} busy={s.save.isPending} onSave={(text, done) => put('action', { text }, 'Saved what was done.', done)} />}
            <RecheckForm v={v} busy={s.save.isPending} onSave={(due) => put('recheck', { due }, due ? 'Recheck day set.' : 'Recheck day removed.')} />
          </div>
        </details>
      )}
      <Status {...s} />
    </li>
  );
}

function Assign({ v, people, busy, onSave }: { v: Visit; people: Person[]; busy: boolean; onSave: (userId: string | null) => void }) {
  const [to, setTo] = React.useState(v.assigned?.to_id ?? '');
  const id = `visit-assign-${v.id}`;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="min-w-[12rem] flex-1">
        <label htmlFor={id} className="block text-[12px]">Give this visit to</label>
        <select id={id} className={field} value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Nobody</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      <Button size="sm" variant="outline" disabled={busy || to === (v.assigned?.to_id ?? '')} onClick={() => onSave(to || null)}>{to ? 'Give visit' : 'Release visit'}</Button>
    </div>
  );
}

function FindingForm({ v, max, busy, onSave }: { v: Visit; max: number; busy: boolean; onSave: (f: Finding, note: string) => void }) {
  const [f, setF] = React.useState<Finding | ''>(v.finding?.value ?? '');
  const [note, setNote] = React.useState(v.finding?.note ?? '');
  const name = `visit-finding-${v.id}`;
  return (
    <fieldset className="space-y-1">
      <legend className="text-[12px]">What did you find?</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {(['verified', 'normal', 'unknown'] as Finding[]).map((k) => (
          <label key={k} className="flex items-center gap-1.5 text-[13px]">
            <input type="radio" name={name} value={k} checked={f === k} onChange={() => setF(k)} />{FINDING_WORDS[k]}
          </label>
        ))}
      </div>
      <label htmlFor={`${name}-note`} className="block text-[12px]">Note (optional)</label>
      <textarea id={`${name}-note`} rows={2} maxLength={max} className={field} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you saw and where" />
      <Button size="sm" variant="outline" disabled={busy || !f} onClick={() => f && onSave(f, note.trim())}>Save finding</Button>
    </fieldset>
  );
}

function ActionForm({ v, max, busy, onSave }: { v: Visit; max: number; busy: boolean; onSave: (text: string, done: () => void) => void }) {
  const [text, setText] = React.useState(v.action?.text ?? '');
  const id = `visit-action-${v.id}`;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-[12px]">What was done (optional)</label>
      <textarea id={id} rows={2} maxLength={max} className={field} value={text} onChange={(e) => setText(e.target.value)} placeholder="For example: cleared a blocked emitter" />
      <Button size="sm" variant="outline" disabled={busy || !text.trim() || text.trim() === v.action?.text} onClick={() => onSave(text.trim(), () => {})}>Save what was done</Button>
    </div>
  );
}

function RecheckForm({ v, busy, onSave }: { v: Visit; busy: boolean; onSave: (due: string | null) => void }) {
  const [due, setDue] = React.useState(v.recheck?.due ?? '');
  const id = `visit-recheck-${v.id}`;
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div>
        <label htmlFor={id} className="block text-[12px]">Look again by</label>
        <input id={id} type="date" min={today()} className={field} value={due} onChange={(e) => setDue(e.target.value)} />
      </div>
      <Button size="sm" variant="outline" disabled={busy || !due || due === v.recheck?.due} onClick={() => onSave(due)}>Set recheck day</Button>
      {v.recheck && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setDue(''); onSave(null); }}>Remove recheck day</Button>}
    </div>
  );
}
