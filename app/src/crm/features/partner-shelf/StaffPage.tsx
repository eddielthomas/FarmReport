// /operations.html?view=partner-shelf: staff add, change and remove the offers.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { ApiError, apiDel, apiGet, apiPost, apiPut } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { Input } from '@crm/components/ui/input';
import { EmptyNote } from '@crm/components/farm/Panel';

interface Rules { crops?: string[]; alerts?: string[]; drainage?: string[]; states?: string[] }
interface StaffOffer {
  id: string; name: string; summary: string; url: string; paid: boolean; rules: Rules;
  /** The rules in words, from the server. */
  shown_to: string;
  clicks: number; clicks_30d: number; created_at: string; updated_at: string;
  /** Only on the answer to a change: the link was changed, so its count started again. */
  link_changed?: boolean;
}
/** The shelf's switch on the control page. Null when it cannot be read. */
type Switch = 'planned' | 'testing' | 'on' | 'paused' | 'retired' | null;
interface Listing {
  offers: StaffOffer[];
  state: Switch;
  choices: { alerts: { id: string; label: string }[]; drainage: string[]; states: { code: string; name: string }[] };
  limits: { name: number; summary: number; offers: number; shown: number };
}
interface Draft { id: string | null; name: string; summary: string; url: string; paid: '' | 'yes' | 'no'; crops: string; alerts: string[]; drainage: string[]; states: string }

const PATH = '/farm/partner-shelf/offers';
const KEY = ['farm', 'partner-shelf', 'offers'];
const EMPTY: Draft = { id: null, name: '', summary: '', url: '', paid: '', crops: '', alerts: [], drainage: [], states: '' };

const MESSAGES: Record<string, string> = {
  invalid_name: 'Enter a name, up to 80 characters.',
  invalid_summary: 'Enter a description on one line, up to 160 characters.',
  invalid_link: 'The link must be a full https address, such as https://example.com/page.',
  paid_not_said: 'Say whether this is a paid placement.',
  rules_required: 'Choose at least one rule, so customers can be told why they see the offer.',
  invalid_crops: 'Check the crops: words only, separated by commas.',
  invalid_alerts: 'Check the alerts you chose and try again.',
  invalid_drainage: 'Check the soil drainage you chose and try again.',
  invalid_states: 'Check the states: two-letter codes such as IA, separated by commas.',
  name_taken: 'There is already an offer with that name.',
  too_many_offers: 'The list is full. Remove an offer first.',
  operator_required: 'Only Report.Farm staff can change the partner shelf.',
  not_found: 'That offer is no longer in the list. Reload the page.',
};
const explain = (e: unknown) => (e instanceof ApiError && MESSAGES[e.message]) || 'That did not work. Nothing was changed. Try again.';

const parts = (text: string) => text.split(',').map((s) => s.trim()).filter(Boolean);
const toDraft = (o: StaffOffer): Draft => ({
  id: o.id, name: o.name, summary: o.summary, url: o.url, paid: o.paid ? 'yes' : 'no',
  crops: (o.rules.crops ?? []).join(', '), alerts: o.rules.alerts ?? [], drainage: o.rules.drainage ?? [], states: (o.rules.states ?? []).join(', '),
});
// Left out when not chosen, so the server refuses it instead of guessing.
function toBody(d: Draft) {
  const rules: Rules = {};
  if (parts(d.crops).length) rules.crops = parts(d.crops);
  if (d.alerts.length) rules.alerts = d.alerts;
  if (d.drainage.length) rules.drainage = d.drainage;
  if (parts(d.states).length) rules.states = parts(d.states);
  return { name: d.name, summary: d.summary, url: d.url, paid: d.paid === '' ? undefined : d.paid === 'yes', rules };
}
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const times = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'time' : 'times'}`;
const label = 'block text-[12px] font-medium text-[var(--fg)]';
const hint = 'mt-1 text-[12px] text-[var(--fg-muted)]';
const box = 'rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)]';

// What customers see now, in words, from the switch itself. Staff accounts may use the
// shelf while it is in testing, so what staff can see says nothing about customers.
const SWITCH: Record<string, { banner: string | null; added: string }> = {
  on: { banner: null, added: 'Customers whose farms fit see it from now on.' },
  testing: {
    banner: 'The partner shelf is in testing: only the test accounts chosen on the control page see these offers. Other customers see nothing yet.',
    added: 'Only test accounts whose farms fit see it while the shelf is in testing.',
  },
  paused: {
    banner: 'The partner shelf is paused: customers see no offers until it is resumed on the control page. You can still change the list.',
    added: 'Customers will see it once the shelf is resumed.',
  },
};
const NOT_ON = {
  banner: 'The partner shelf is not switched on, so customers do not see these offers yet. You can fill the list now and switch it on from the control page.',
  added: 'Customers will see it once the shelf is switched on.',
};
const UNKNOWN = { banner: 'We could not tell whether the partner shelf is switched on. Check the control page to see whether customers see these offers.', added: 'Check the control page to see whether customers see it.' };
const switchWords = (s: Switch | undefined) => (s === undefined ? null : s === null ? UNKNOWN : Object.hasOwn(SWITCH, s) ? SWITCH[s] : NOT_ON);

export function StaffPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => apiGet<Listing>(PATH) });
  const [draft, setDraft] = React.useState<Draft>(EMPTY);
  const [note, setNote] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [removing, setRemoving] = React.useState<string | null>(null);
  const form = React.useRef<HTMLFormElement>(null);

  const done = (text: string) => { setNote({ ok: true, text }); setRemoving(null); void qc.invalidateQueries({ queryKey: KEY }); };
  const failed = (e: unknown) => setNote({ ok: false, text: explain(e) });
  const save = useMutation({
    mutationFn: (d: Draft) => (d.id ? apiPut<StaffOffer>(`${PATH}/${d.id}`, toBody(d)) : apiPost<StaffOffer>(PATH, toBody(d))),
    onSuccess: (o, d) => {
      setDraft(EMPTY);
      done(d.id
        ? `"${o.name}" was changed.${o.link_changed ? ' Its link is new, so its count of openings starts again from zero.' : ''}`
        : `"${o.name}" was added. ${switchWords(q.data?.state)?.added ?? ''}`.trim());
    },
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: (o: StaffOffer) => apiDel(`${PATH}/${o.id}`),
    onSuccess: (_r, o) => { if (draft.id === o.id) setDraft(EMPTY); done(`"${o.name}" was removed.`); },
    onError: failed,
  });
  const busy = save.isPending || remove.isPending;
  const list = q.data;
  const now = switchWords(list?.state);
  const set = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));
  const toggle = (key: 'alerts' | 'drainage', value: string, on: boolean) =>
    setDraft((d) => ({ ...d, [key]: on ? [...d[key], value] : d[key].filter((x) => x !== value) }));
  const edit = (o: StaffOffer) => { setNote(null); setRemoving(null); setDraft(toDraft(o)); form.current?.scrollIntoView({ block: 'start' }); };

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[960px] px-5 py-6 sm:px-8">
        <nav className="flex items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:underline">Farms</a><ChevronRight className="size-3" aria-hidden /><span>Partner shelf</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Partner shelf</h1>
        <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">
          Offers from other companies. A customer sees an offer on their start page only when it fits one of their farms, with the reason,
          and at most {list?.limits.shown ?? 3} at a time, in the order of the list below. Paid placements are labelled and are not moved up. Partners are told nothing about customers.
        </p>
        {now?.banner && (
          <p className="mt-3 rounded-[var(--radius-lg)] border border-[var(--border-strong)] px-4 py-3 text-[13px]">{now.banner}</p>
        )}

        <div aria-live="polite">
          {note && <p role={note.ok ? undefined : 'alert'} className={`mt-5 rounded-[var(--radius-lg)] border px-4 py-3 text-[13px] ${note.ok ? 'border-[var(--border-strong)]' : 'border-[var(--risk-high)] text-[var(--risk-high)]'}`}>{note.text}</p>}
        </div>

        <form ref={form} className={`mt-6 scroll-mt-4 p-5 ${box}`} onSubmit={(e) => { e.preventDefault(); if (!busy) save.mutate(draft); }}>
          <h2 className="text-[14px] font-semibold">{draft.id ? 'Change this offer' : 'Add an offer'}</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div><label className={label} htmlFor="ps-name">Name of the product or service</label>
              <Input id="ps-name" className="mt-1" required maxLength={list?.limits.name ?? 80} autoComplete="off" value={draft.name} onChange={(e) => set({ name: e.target.value })} /></div>
            <div><label className={label} htmlFor="ps-url">Link</label>
              <Input id="ps-url" className="mt-1" type="url" required inputMode="url" placeholder="https://" autoComplete="off" value={draft.url} onChange={(e) => set({ url: e.target.value })} />
              <p className={hint}>Must start with https. Customers get exactly this link; nothing about them is added to it.{draft.id ? ' Changing the link starts its count of openings again from zero.' : ''}</p></div>
            <div className="sm:col-span-2"><label className={label} htmlFor="ps-summary">What it is, in one line</label>
              <Input id="ps-summary" className="mt-1" required maxLength={list?.limits.summary ?? 160} autoComplete="off" value={draft.summary} onChange={(e) => set({ summary: e.target.value })} /></div>
          </div>

          <fieldset className="mt-4">
            <legend className={label}>Is this a paid placement?</legend>
            <div className="mt-1 flex flex-wrap gap-x-6 gap-y-2 text-[13px]">
              <label className="flex items-center gap-2"><input type="radio" name="ps-paid" className="size-4" required checked={draft.paid === 'yes'} onChange={() => set({ paid: 'yes' })} />Yes, the company pays to be shown</label>
              <label className="flex items-center gap-2"><input type="radio" name="ps-paid" className="size-4" required checked={draft.paid === 'no'} onChange={() => set({ paid: 'no' })} />No</label>
            </div>
            <p className={hint}>Customers see the words "Paid placement" on a paid one.</p>
          </fieldset>

          <h3 className="mt-6 text-[13px] font-semibold">Which farms it is for</h3>
          <p className={hint}>Choose at least one rule. A farm must meet every rule you fill in; within a rule, any one choice is enough. A farm we know too little about is never shown the offer.</p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div><label className={label} htmlFor="ps-crops">Lists one of these crops</label>
              <Input id="ps-crops" className="mt-1" placeholder="corn, soybeans" autoComplete="off" value={draft.crops} onChange={(e) => set({ crops: e.target.value })} />
              <p className={hint}>Separate with commas. Compared with the crops the customer listed for the farm, ignoring capitals and a final "s". Enter both forms of words like potato, potatoes.</p></div>
            <div><label className={label} htmlFor="ps-states">Is in one of these states</label>
              <Input id="ps-states" className="mt-1" placeholder="IA, NE" autoComplete="off" value={draft.states} onChange={(e) => set({ states: e.target.value })} />
              <p className={hint}>Two-letter codes, separated by commas. Worked out from the middle of the farm on a simplified map, so a farm within about a mile of a state line can be placed next door.</p></div>
            <fieldset><legend className={label}>Has one of these alerts open now</legend>
              <div className="mt-1 space-y-1.5 text-[13px]">
                {(list?.choices.alerts ?? []).map((a) => (
                  <label key={a.id} className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={draft.alerts.includes(a.id)} onChange={(e) => toggle('alerts', a.id, e.target.checked)} />{a.label}</label>))}
              </div>
            </fieldset>
            <fieldset><legend className={label}>Has a field with this soil drainage</legend>
              <div className="mt-1 space-y-1.5 text-[13px]">
                {(list?.choices.drainage ?? []).map((d) => (
                  <label key={d} className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={draft.drainage.includes(d)} onChange={(e) => toggle('drainage', d, e.target.checked)} />{d}</label>))}
              </div>
              <p className={hint}>Met when the classes you tick cover a quarter or more of one field in the USDA soil survey. United States only.</p>
            </fieldset>
          </div>

          <div className="mt-5 flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !list}>{save.isPending ? 'Saving…' : draft.id ? 'Save changes' : 'Add offer'}</Button>
            {draft.id && <Button type="button" variant="ghost" disabled={busy} onClick={() => setDraft(EMPTY)}>Cancel</Button>}
          </div>
        </form>

        <h2 className="mt-8 text-[14px] font-semibold">Offers in the list</h2>
        {q.isLoading && <p className="mt-3 text-[13px] text-[var(--fg-muted)]">Loading…</p>}
        {q.isError && <p role="alert" className="mt-3 text-[13px] text-[var(--risk-high)]">Couldn't load the list. Reload the page to try again.</p>}
        {list && list.offers.length === 0 && <div className="mt-3"><EmptyNote>No offers yet, so customers see nothing. Add the first one above.</EmptyNote></div>}
        {list && list.offers.length > 0 && (
          <>
            <ul className={`mt-3 px-5 ${box}`}>
              {list.offers.map((o) => (
                <li key={o.id} className="border-t border-[var(--border)] py-4 first:border-t-0">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="break-words text-[14px] font-semibold">{o.name}
                        <span className="ml-2 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-1.5 py-0.5 text-[12px] font-medium">{o.paid ? 'Paid placement' : 'Not paid'}</span>
                      </div>
                      <p className="mt-1 break-words text-[13px]">{o.summary}</p>
                      <p className="mt-1 break-all text-[12px] text-[var(--fg-muted)]">{o.url}</p>
                      <p className="mt-2 text-[13px]"><span className="font-medium">Shown to: </span>{o.shown_to}</p>
                      <p className="mt-1 text-[12px] tabular-nums text-[var(--fg-muted)]">
                        Link opened {times(o.clicks)} since it was added on {day(o.created_at)}, {times(o.clicks_30d)} in the last 30 days.
                      </p>
                    </div>
                    {removing !== o.id && (
                      <div className="flex shrink-0 gap-2">
                        <Button size="sm" variant="outline" disabled={busy} aria-label={`Change ${o.name}`} onClick={() => edit(o)}>Change</Button>
                        <Button size="sm" variant="outline" disabled={busy} aria-label={`Remove ${o.name}`} onClick={() => { setNote(null); setRemoving(o.id); }}>Remove</Button>
                      </div>
                    )}
                  </div>
                  {removing === o.id && (
                    <div className="mt-3 rounded-[var(--radius-lg)] border border-[var(--border-strong)] px-4 py-3 text-[13px]">
                      <p>Remove "{o.name}"? Customers stop seeing it at once, and its count is deleted with it.</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <Button size="sm" variant="destructive" disabled={busy} onClick={() => remove.mutate(o)}>{remove.isPending ? 'Removing…' : 'Remove offer'}</Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRemoving(null)}>Keep it</Button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-3 text-[12px] text-[var(--fg-muted)]">
              Every opening is counted once per visit to the start page, also when the same person comes back. Nothing is kept about who opened a link, and staff are not counted.
              Anyone who is shown an offer can add to its count, so do not bill a partner by it alone.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
