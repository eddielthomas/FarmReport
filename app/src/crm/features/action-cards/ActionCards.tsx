// One card for each open alert on a farm: things to check, who checked them, notes,
// and what is at stake. The alert's own words come from the platform's alert list, so
// a card appears only for an alert this person may read. Most urgent first, in the same
// order as the alert list; a long list shows its first 10 and keeps the rest behind "Show all".
// Each card shows a short summary (what, how serious, where, since when, the next check)
// and opens on tap to its checks, notes and value per acre.
import * as React from 'react';
import { ChevronRight } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost, apiPut, ApiError } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability, useCatalogue } from '@crm/lib/catalogue';
import type { FarmAlert } from '@crm/lib/farm-types';
import { useAlertFeatures, useAlerts } from '@crm/components/farm/AlertList';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ShowAllZones, useEditing, useListLimit, useMarkEditing } from '@crm/components/farm/ZoneListLimit';
import { URGENT_ORDER, byUrgency } from '@crm/components/farm/alert-order';
import { Button } from '@crm/components/ui/button';
import { StakeLine } from './StakeLine';
import { day, dollars, person, type Card, type Cards, type Job, type Step } from './types';
import { nextCheck, seriousWords, toggleOpen, unsavedWords, whereWords } from './card-summary';

const muted = 'text-[12px] text-[var(--fg-muted)]';
const failed = 'text-[13px] text-[var(--risk-high)]';

// The kinds of alert that get a card (MADE_BY in the server's checklists.mjs).
const CARD_KINDS = new Set(['greenness-drop', 'below-minimum', 'frost', 'heat', 'wind', 'rain']);

export function ActionCards({ farmId }: { farmId: string }) {
  const alerts = useAlerts(farmId);
  const alertsReadable = useAlertFeatures().readable;
  const live = React.useMemo(() => (alerts.data ?? []).filter((a) => a.status === 'open' || a.status === 'ack'), [alerts.data]);
  // Asked again whenever the set of open alerts changes, so a new alert gets its card.
  const ids = live.map((a) => a.id).sort().join(',');
  const cards = useQuery({
    queryKey: ['farm', 'action-cards', farmId, ids], enabled: live.length > 0,
    queryFn: () => apiGet<Cards>(`/farm/farms/${farmId}/action-cards`),
    placeholderData: (previous) => previous,
  });
  const catalogue = useCatalogue();
  const { item, usable, loading: catalogueLoading } = useCapability('action-cards');
  const manager = useHasRole('alert:manage');
  // Buttons only once the catalogue says the cards may be changed: never while it loads or after it failed.
  const canAct = manager && usable;
  const byAlert = React.useMemo(() => new Map((cards.data?.cards ?? []).map((c) => [c.alert_id, c])), [cards.data]);
  const shown = React.useMemo(() => byUrgency(live.filter((a) => byAlert.has(a.id))), [live, byAlert]);
  // A card with a note being written, a value being entered or a change saving stays shown
  // when the list is cut short, so "Show fewer" never throws unsaved words away.
  const { editing, mark } = useEditing();
  const top = useListLimit(shown, undefined, { key: (a) => a.id, editing });
  // Each card shows a short summary and opens on tap. Which are open is kept here, not in
  // the card, so a card cut off by "Show fewer" opens again as it was when shown.
  const [open, setOpen] = React.useState<ReadonlySet<string>>(() => new Set());
  const flip = React.useCallback((id: string) => setOpen((s) => toggleOpen(s, id)), []);

  // Until the catalogue answers, nobody knows whether alerts may be read: the alert list waits for it.
  if (!alertsReadable && catalogue.isPending) return <EmptyNote>Loading…</EmptyNote>;
  if (!alertsReadable && catalogue.isError) return <p role="alert" className={failed}>Couldn't load your alerts. Reload the page to try again.</p>;
  // 402 and 403 mean this account has no alerts to read, which is not a fault.
  const noAlerts = !alertsReadable || (alerts.error instanceof ApiError && (alerts.error.status === 402 || alerts.error.status === 403));
  if (noAlerts) return <EmptyNote>Your plan does not include alerts, so there are no cards to show.</EmptyNote>;
  // A query that has not answered yet, including one still waiting to start, is not "no alerts".
  if (alerts.isPending) return <EmptyNote>Loading…</EmptyNote>;
  if (alerts.isError) return <p role="alert" className={failed}>Couldn't load your alerts. Reload the page to try again.</p>;
  if (live.length === 0) return <EmptyNote>No open alerts, so there is nothing to check right now. When an alert comes in, its card appears here with things to look at on the ground.</EmptyNote>;
  if (cards.isError) return <p role="alert" className={failed}>Couldn't load the cards for your alerts. Reload the page to try again.</p>;
  if (!cards.data) return <EmptyNote>Loading…</EmptyNote>;

  // Alerts that other features raise get no card yet; say so instead of leaving them out silently.
  const otherKinds = live.filter((a) => !CARD_KINDS.has(a.category)).length;
  return (
    <div className="space-y-3">
      <p className={`max-w-[75ch] ${muted}`}>
        Things to check on the ground for each open alert. They are checks, not instructions: they do not say what is wrong or what to apply.
        Your county extension office or crop adviser can help you decide what to do.
      </p>
      {item?.status === 'paused' && <p className={muted}>Action cards are paused. You can read what was recorded, but nothing can be changed for now.</p>}
      {manager && !catalogueLoading && catalogue.isError && (
        <p role="alert" className={failed}>Couldn't check whether you can change cards, so they are shown read-only. Reload the page to try again.</p>
      )}
      {cards.data.more && <p className={muted}>Showing cards for the 200 newest open alerts. Older open alerts have no card here.</p>}
      {otherKinds > 0 && (
        <p className={muted}>
          {otherKinds === 1 ? 'One open alert has' : `${otherKinds} open alerts have`} no card. Cards are made for greenness and weather alerts only for now.
        </p>
      )}
      {shown.length === 0
        ? (otherKinds === live.length ? null : <EmptyNote>The cards for your open alerts are not ready yet. Reload the page in a moment.</EmptyNote>)
        : (
          <div>
            <ul id={top.listId} className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {top.shown.map((a) => <CardView key={a.id} farmId={farmId} alert={a} card={byAlert.get(a.id)!} canAct={canAct} mark={mark} open={open.has(a.id)} onToggle={flip} />)}
            </ul>
            <ShowAllZones limit={top} noun="cards" order={URGENT_ORDER} />
          </div>
        )}
    </div>
  );
}

function CardView({ farmId, alert, card, canAct, mark, open, onToggle }: {
  farmId: string; alert: FarmAlert; card: Card; canAct: boolean; mark: (id: string, on: boolean) => void;
  open: boolean; onToggle: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [said, setSaid] = React.useState('');
  const [note, setNote] = React.useState('');
  const [valueOpen, setValueOpen] = React.useState(false);
  const save = useMutation({
    mutationFn: async (job: Job) => { await job.run(); return job.said; },
    onMutate: () => setSaid(''),
    onSuccess: async (words) => { await qc.invalidateQueries({ queryKey: ['farm', 'action-cards', farmId] }); setSaid(words); },
    // The alert may have been closed by someone else: look again.
    onError: () => { void qc.invalidateQueries({ queryKey: ['farm', 'alerts'] }); void qc.invalidateQueries({ queryKey: ['farm', 'action-cards', farmId] }); },
  });
  const url = `/farm/farms/${farmId}/action-cards`;
  const setStep = (key: string, done: boolean) => save.mutate({ run: () => apiPut(`${url}/${card.alert_id}/steps/${key}`, { done }), said: done ? 'Check recorded.' : 'Check cleared.' });
  const addNote = (e: React.FormEvent) => {
    e.preventDefault();
    save.mutate({ run: () => apiPost(`${url}/${card.alert_id}/notes`, { text: note }), said: 'Note saved.' }, { onSuccess: () => setNote('') });
  };
  const code = save.error instanceof ApiError ? save.error.message : '';
  const why = code === 'alert_closed' ? 'This alert has been closed, so its card can no longer be changed.'
    : code === 'not_found' ? 'This alert or zone is no longer there. Reload the page.'
    : code === 'too_many_notes' ? 'This card already holds 50 notes, which is as many as it can take.'
    : "That didn't save. Reload the page and try again.";
  const checked = card.steps.filter((s) => s.done).length;
  useMarkEditing(mark, alert.id, note.trim() !== '' || valueOpen || save.isPending);
  const noteId = `action-card-note-${card.alert_id}`;
  const detailsId = `action-card-details-${card.alert_id}`;
  const serious = seriousWords(alert.severity, alert.category);
  const next = nextCheck(card.steps);
  const unsaved = open ? null : unsavedWords({ note, valueOpen });

  return (
    <li className="min-w-0 space-y-3 rounded-[var(--radius-lg)] border border-[var(--border)] p-3 break-inside-avoid">
      {/* The summary: what, how serious, where, since when, and the next check. The rest opens on tap. */}
      <div>
        <h3 className="text-[13px] font-semibold">
          <button type="button" aria-expanded={open} aria-controls={detailsId} onClick={() => onToggle(alert.id)}
            className="-m-1 flex w-[calc(100%+0.5rem)] items-start gap-1.5 rounded-[var(--radius-md)] p-1 text-left hover:bg-[var(--surface-sunken)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
            <ChevronRight aria-hidden className={`mt-px size-4 shrink-0 text-[var(--fg-muted)] transition-transform ${open ? 'rotate-90' : ''}`} />
            <span className="min-w-0">{alert.title}</span>
          </button>
        </h3>
        <div className="pl-[1.375rem]">
          <p className={`tabular-nums ${muted}`}>
            {serious && <span className="font-medium text-[var(--risk-high)]">{serious}, </span>}
            {whereWords(alert.zone_name, card.no_stake)}, since {day(alert.created_at)}. {checked} of {card.steps.length} checked
            {card.stake && <>, {dollars(card.stake.usd)} at stake by your figure</>}.
          </p>
          {/* Open, the checks themselves are right below, so the next one is not said twice. */}
          {!open && (next ? <p className="mt-0.5 text-[13px]"><span className="font-medium">Next check:</span> {next}</p>
            : card.steps.length > 0 && <p className="mt-0.5 text-[13px]">Every check is done.</p>)}
          {unsaved && <p className="mt-0.5 text-[12px] font-medium">{unsaved}. Open the card to finish.</p>}
        </div>
      </div>

      {/* Shut, the details stay in the page (only hidden), so a note being typed or a value being entered is kept. */}
      <div id={detailsId} hidden={!open} className="space-y-3">
        <p className={muted}>{card.about}</p>

        <div>
          <p className="text-[12px] font-medium tabular-nums">{checked} of {card.steps.length} checked</p>
          <ul className="mt-1 divide-y divide-[var(--border)]">
            {card.steps.map((s) => <StepRow key={s.key} id={`action-card-${card.alert_id}-${s.key}`} step={s} canAct={canAct} busy={save.isPending} onSet={(done) => setStep(s.key, done)} />)}
          </ul>
        </div>

        <section>
          <h4 className="text-[12px] font-semibold">Notes</h4>
          {card.notes.length === 0 ? <p className={muted}>No notes yet.</p> : (
            <ul className="mt-1 space-y-2">
              {card.notes.map((n) => (
                <li key={n.id}>
                  <p className="whitespace-pre-wrap break-words text-[13px]">{n.text}</p>
                  <p className={muted}>Written by {person(n.by)}, {day(n.at)}</p>
                </li>
              ))}
            </ul>
          )}
          {canAct && (
            <form className="mt-2 space-y-2" onSubmit={addNote}>
              <label htmlFor={noteId} className="block text-[12px]">Add a note</label>
              <textarea id={noteId} value={note} maxLength={1000} rows={2} onChange={(e) => setNote(e.target.value)} placeholder="What you saw, where, and what you did"
                className="block w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1.5 text-[13px]" />
              <Button size="sm" type="submit" variant="outline" disabled={save.isPending || !note.trim()}>Save note</Button>
            </form>
          )}
        </section>

        <StakeLine card={card} zoneName={alert.zone_name} canAct={canAct} busy={save.isPending} onEditing={setValueOpen}
          onSave={(body, words, done) => save.mutate({ run: () => apiPut(`${url}/value`, body), said: words }, { onSuccess: done })} />

        <details className="text-[12px]">
          <summary className="cursor-pointer text-[var(--fg-muted)]">Where these checks come from</summary>
          <p className={`mt-1 ${muted}`}>We wrote them from published university extension guidance. The universities have not reviewed them and do not endorse Report.Farm.</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {card.sources.map((s) => (
              <li key={s.url} className="break-words"><a className="underline underline-offset-2" href={s.url} target="_blank" rel="noreferrer">{s.title}</a>, {s.publisher}</li>
            ))}
          </ul>
        </details>
      </div>

      {/* Outside the details, so a save's result is seen whether the card is open or shut. */}
      {save.isPending && <p role="status" className={muted}>Saving…</p>}
      {said && !save.isPending && !save.isError && <p role="status" className="text-[12px] font-medium">{said}</p>}
      {save.isError && <p role="alert" className={failed}>{why}</p>}
    </li>
  );
}

function StepRow({ id, step, canAct, busy, onSet }: { id: string; step: Step; canAct: boolean; busy: boolean; onSet: (done: boolean) => void }) {
  // Unticking throws away who did it and when, so it asks first.
  const [clearing, setClearing] = React.useState(false);
  React.useEffect(() => { if (!step.done) setClearing(false); }, [step.done]);
  const record = step.done && <p className={muted}>Done by {person(step.done.by)}, {day(step.done.at)}</p>;
  if (!canAct) {
    return (
      <li className="flex items-start gap-2.5 py-1.5">
        <span className="w-10 shrink-0 pt-px text-[12px] font-medium">{step.done ? 'Done' : 'To do'}</span>
        <div className="min-w-0"><p className="text-[13px]">{step.text}</p>{record}</div>
      </li>
    );
  }
  return (
    <li className="flex items-start gap-2.5 py-1.5">
      <input id={id} type="checkbox" className="mt-0.5 size-4 shrink-0" checked={!!step.done} disabled={busy}
        onChange={(e) => (e.target.checked ? onSet(true) : setClearing(true))} />
      <div className="min-w-0">
        <label htmlFor={id} className="text-[13px]">{step.text}</label>
        {record}
        {clearing && step.done && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span className="text-[12px]">Clear this check and its record?</span>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onSet(false)}>Clear the check</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setClearing(false)}>Keep it</Button>
          </div>
        )}
      </div>
    </li>
  );
}
