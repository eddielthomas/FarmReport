// "Did the fix work?": what was done in a zone, and how its greenness compares before
// and after. The server decides and words every verdict (api/v1/farm/features/fix-check);
// this only shows it, and never adds a claim of its own.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck } from 'lucide-react';
import { ApiError, apiDel, apiGet, apiPost } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import type { FeatureUi } from '../registry';

interface Check { state: string; label: string; text: string }
interface Action { id: string; zone_id: string; zone_name: string | null; acted_on: string; what: string; from_alert: boolean; check: Check }
interface Page {
  zones: { id: string; name: string }[]; actions: Action[]; more: boolean; caveat: string;
  limits: { what: number; earliest: string; latest: string };
}

const REFUSED: Record<string, string> = {
  acted_on_in_future: 'That date is in the future. Choose the day the work was done.',
  acted_on_too_old: 'That date is more than two years back, which is further than we compare.',
  invalid_acted_on: 'Choose the day the work was done.',
  invalid_what: 'Say what was done, in a few words.',
  feature_not_available: 'This is paused, so nothing new can be recorded.',
};
const refused = (e: unknown) => (e instanceof ApiError && Object.hasOwn(REFUSED, e.message) ? REFUSED[e.message] : null);
const field = 'mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]';
const pad = (n: number) => String(n).padStart(2, '0');
// Today where the person is, which is where the work was done.
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', timeZone: 'UTC', ...(ymd.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }),
});

function FixCheckPanel({ farmId }: { farmId: string }) {
  const key = React.useMemo(() => ['farm', 'fix-check', farmId], [farmId]);
  const qc = useQueryClient();
  const usable = useCapability('fix-check').usable;
  const canAct = useHasRole('alert:manage') && usable;
  const [said, setSaid] = React.useState('');
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/fix-check`) });
  const changed = (words: string) => { setSaid(words); return qc.invalidateQueries({ queryKey: key }); };

  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load what was done on this farm. Reload the page to try again.</p>;
  const { zones, actions, more, caveat, limits } = q.data;

  return (
    <div className="space-y-4">
      {actions.length === 0 ? (
        <EmptyNote>
          {zones.length === 0 ? 'Draw a zone first. Work is recorded zone by zone.'
            : canAct ? 'Nothing recorded yet. When you fix something in a zone, record it below. After two clear satellite passes you will see how its greenness compares with before.'
            : usable ? 'Nothing recorded yet. An owner or manager of this account can record what was done in a zone.'
            : 'Nothing was recorded here.'}
        </EmptyNote>
      ) : (
        <ul>{actions.map((a) => <Row key={a.id} a={a} farmId={farmId} canAct={canAct} changed={changed} />)}</ul>
      )}
      {more && <p className="text-[12px] text-[var(--fg-muted)]">These are the 100 newest. Older ones are kept but not shown.</p>}
      <p role="status" className={said ? 'text-[13px] text-[var(--fg)]' : 'sr-only'}>{said}</p>
      {!usable && <p className="text-[12px] text-[var(--fg-muted)]">This is paused. What you recorded stays here, and nothing new can be added.</p>}
      {canAct && zones.length > 0 && <AddForm farmId={farmId} zones={zones} limits={limits} changed={changed} />}
      {(actions.length > 0 || (canAct && zones.length > 0)) && <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">{caveat}</p>}
    </div>
  );
}

function Row({ a, farmId, canAct, changed }: { a: Action; farmId: string; canAct: boolean; changed: (words: string) => Promise<void> }) {
  const [asking, setAsking] = React.useState(false);
  const zone = a.zone_name ?? 'A zone';
  const remove = useMutation({
    mutationFn: () => apiDel(`/farm/farms/${farmId}/fix-check/${a.id}`),
    onSuccess: () => changed(`Removed what was recorded for ${zone} on ${day(a.acted_on)}.`),
  });
  return (
    <li className="border-b border-[var(--border)] py-3 first:pt-0 last:border-b-0 last:pb-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold text-[var(--fg)]">{zone}, {day(a.acted_on)}</h3>
          <p className="mt-0.5 break-words text-[13px] text-[var(--fg)]">{a.what}</p>
          {a.from_alert && <p className="mt-0.5 text-[12px] text-[var(--fg-muted)]">Recorded when an alert on this zone was closed as dealt with.</p>}
        </div>
        {canAct && !asking && (
          <Button size="md" variant="outline" className="shrink-0" aria-label={`Remove what was recorded for ${zone} on ${day(a.acted_on)}`}
            onClick={() => { remove.reset(); setAsking(true); }}>Remove</Button>
        )}
      </div>
      <p className="mt-2 max-w-[75ch] text-[13px] leading-relaxed text-[var(--fg-muted)]">
        <strong className="font-semibold text-[var(--fg)]">{a.check.label}.</strong> {a.check.text}
      </p>
      {asking && (
        <div className="mt-2.5 space-y-2">
          <p className="text-[13px] text-[var(--fg)]">Remove this from the list? Its comparison goes with it.</p>
          <div className="flex gap-2">
            <Button size="md" variant="outline" disabled={remove.isPending} onClick={() => remove.mutate()}>{remove.isPending ? 'Removing…' : 'Yes, remove it'}</Button>
            <Button size="md" variant="ghost" autoFocus disabled={remove.isPending} onClick={() => setAsking(false)}>Keep it</Button>
          </div>
          {remove.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">That wasn't removed. Reload the page and try again.</p>}
        </div>
      )}
    </li>
  );
}

function AddForm({ farmId, zones, limits, changed }: {
  farmId: string; zones: Page['zones']; limits: Page['limits']; changed: (words: string) => Promise<void>;
}) {
  const [form, setForm] = React.useState({ zone_id: zones[0].id, acted_on: localDay(), what: '' });
  // The chosen zone may have been deleted since the page loaded.
  const zoneId = zones.some((z) => z.id === form.zone_id) ? form.zone_id : zones[0].id;
  const save = useMutation({
    mutationFn: () => apiPost<Action>(`/farm/farms/${farmId}/fix-check`, { zone_id: zoneId, acted_on: form.acted_on, what: form.what }),
    onSuccess: (a) => {
      setForm((f) => ({ ...f, what: '' }));
      return changed(`Saved what you did in ${a.zone_name ?? 'the zone'} on ${day(a.acted_on)}.`);
    },
  });
  const latest = localDay() < limits.latest ? localDay() : limits.latest;
  return (
    <form className="space-y-3 border-t border-[var(--border)] pt-4" onSubmit={(e) => { e.preventDefault(); if (form.what.trim() && form.acted_on) save.mutate(); }}>
      <h3 className="text-[13px] font-semibold text-[var(--fg)]">Record what you did</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-[12px] text-[var(--fg)]">Zone
          <select className={field} value={zoneId} onChange={(e) => setForm({ ...form, zone_id: e.target.value })}>
            {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
        </label>
        <label className="block text-[12px] text-[var(--fg)]">Day it was done
          <input className={field} type="date" required min={limits.earliest} max={latest} value={form.acted_on}
            onChange={(e) => setForm({ ...form, acted_on: e.target.value })} />
        </label>
      </div>
      <label className="block text-[12px] text-[var(--fg)]">What was done
        <input className={field} type="text" required maxLength={limits.what} placeholder="For example: unblocked the sprinkler line"
          value={form.what} onChange={(e) => setForm({ ...form, what: e.target.value })} />
      </label>
      <Button size="md" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Record action'}</Button>
      {save.isError && (
        <p role="alert" className="text-[12px] text-[var(--risk-high)]">
          {refused(save.error) ?? "That didn't save. Check the day and the words, then try again."}
        </p>
      )}
    </form>
  );
}

const ui: FeatureUi = {
  name: 'fix-check',
  farmPanels: [{ id: 'fix-check', tab: 'crop', order: 200, title: 'Did the fix work?', icon: ClipboardCheck, capability: 'fix-check', reading: true, Panel: FixCheckPanel }],
};
export default ui;
