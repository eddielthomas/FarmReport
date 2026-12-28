// /operations.html?view=customers: bringing a customer on board. For Report.Farm staff.
// Lists every account, opens a new one with its first owner, sends the owner's set-up
// email again, and suspends or reactivates an account. The server checks everything.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, ChevronRight } from 'lucide-react';
import { ApiError, apiGet, apiPost } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { Input, Label, Textarea } from '@crm/components/ui/input';
import { EmptyNote } from '@crm/components/farm/Panel';
import type { FeatureUi } from '../registry';
import { STALE, day, reasonText, slugLooksRight, statusText, suggestSlug, type Account, type Listing, type Opened, type Plan } from './words';

const KEY = ['farm', 'customers'];
const card = 'min-w-0 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5';
const field = 'flex min-w-0 flex-col gap-1.5';
const select = 'h-9 w-full rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] px-3 text-[13px] text-[var(--fg)]';
const codeOf = (e: unknown) => (e instanceof ApiError ? e.message : undefined);

type Notice = { ok: boolean; text: string; resend?: { id: string; email: string } };

function NoticeLine({ n, onResend, busy }: { n: Notice; onResend: (id: string) => void; busy: boolean }) {
  return (
    <div role={n.ok ? 'status' : 'alert'}
      className={`mt-5 rounded-[var(--radius-lg)] border px-4 py-3 text-[13px] ${n.ok ? 'border-[var(--border-strong)]' : 'border-[var(--risk-high)] text-[var(--risk-high)]'}`}>
      <p>{n.text}</p>
      {n.resend && (
        <Button className="mt-2" size="md" variant="outline" disabled={busy} onClick={() => onResend(n.resend!.id)}>
          {busy ? 'Sending…' : `Send the set-up email to ${n.resend.email} again`}
        </Button>
      )}
    </div>
  );
}

function OpenForm({ plans, onDone, onCancel }: { plans: Plan[]; onDone: (o: Opened) => void; onCancel: () => void }) {
  const [name, setName] = React.useState('');
  const [slug, setSlug] = React.useState('');
  const [slugTouched, setSlugTouched] = React.useState(false);
  const [plan, setPlan] = React.useState('');
  const [ownerName, setOwnerName] = React.useState('');
  const [ownerEmail, setOwnerEmail] = React.useState('');
  const open = useMutation({
    mutationFn: () => apiPost<Opened>('/farm/customers', { name, slug, plan, owner_name: ownerName, owner_email: ownerEmail }),
    onSuccess: onDone,
  });
  const slugBad = slug !== '' && !slugLooksRight(slug);
  const noPlans = plans.length === 0;
  const submit = (e: React.FormEvent) => { e.preventDefault(); open.mutate(); };
  // Until staff type their own, the short name follows the company name.
  const nameChanged = (v: string) => { setName(v); if (!slugTouched) setSlug(suggestSlug(v)); };

  return (
    <form onSubmit={submit} className={`${card} mt-5`} aria-labelledby="open-title" noValidate>
      <h2 id="open-title" className="text-[15px] font-semibold">Open an account</h2>
      <p className="mt-1 max-w-[70ch] text-[12px] text-[var(--fg-muted)]">
        The owner gets a sign-in and an email with a link to choose a password. If they already have a Report.Farm password, no email is sent: they sign in with it.
      </p>
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className={field}>
          <Label htmlFor="c-name">Company name</Label>
          <Input id="c-name" value={name} maxLength={120} autoComplete="organization" onChange={(e) => nameChanged(e.target.value)} />
        </div>
        <div className={field}>
          <Label htmlFor="c-slug">Short name</Label>
          <Input id="c-slug" value={slug} maxLength={40} aria-describedby="c-slug-help" aria-invalid={slugBad}
            onChange={(e) => { setSlugTouched(true); setSlug(e.target.value.toLowerCase()); }} />
          <span id="c-slug-help" className={`text-[12px] ${slugBad ? 'text-[var(--risk-high)]' : 'text-[var(--fg-muted)]'}`}>
            {slugBad ? 'Use 3 to 40 lower-case letters, numbers and single hyphens, starting with a letter.'
              : 'Used in addresses. Lower-case letters, numbers and hyphens. It cannot be changed here later.'}
          </span>
        </div>
        <div className={field}>
          <Label htmlFor="c-plan">Plan</Label>
          <select id="c-plan" className={select} value={plan} disabled={noPlans} aria-describedby={noPlans ? 'c-plan-none' : undefined}
            onChange={(e) => setPlan(e.target.value)}>
            <option value="">{noPlans ? 'No plan on offer' : 'Choose a plan'}</option>
            {plans.map((p) => <option key={p.key} value={p.key}>{p.name}{p.draft ? ' (draft prices)' : ''}</option>)}
          </select>
          {noPlans && (
            <span id="c-plan-none" role="alert" className="text-[12px] text-[var(--risk-high)]">
              No plan is on offer yet. Approve or draft one in the catalogue first, then reload this page.
            </span>
          )}
        </div>
        <div className="hidden sm:block" />
        <div className={field}>
          <Label htmlFor="c-owner">Owner's name</Label>
          <Input id="c-owner" value={ownerName} maxLength={120} autoComplete="off" onChange={(e) => setOwnerName(e.target.value)} />
        </div>
        <div className={field}>
          <Label htmlFor="c-email">Owner's email</Label>
          <Input id="c-email" type="email" value={ownerEmail} maxLength={254} autoComplete="off" onChange={(e) => setOwnerEmail(e.target.value)} />
        </div>
      </div>
      {open.isError && <p role="alert" className="mt-4 text-[13px] text-[var(--risk-high)]">{reasonText(codeOf(open.error))}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="submit" variant="accent" disabled={open.isPending || noPlans}>{open.isPending ? 'Opening…' : 'Open the account'}</Button>
        <Button type="button" variant="ghost" disabled={open.isPending} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

const Missing = () => <span className="text-[var(--fg-muted)]">Not known</span>;
const count = (n: number | null) => (n === null ? <Missing /> : n.toLocaleString('en-US'));

/** Suspend or reactivate, asked first in the row itself. */
function Confirm({ a, what, onDone }: { a: Account; what: 'suspend' | 'reactivate'; onDone: (n: Notice) => void }) {
  const [asking, setAsking] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [staffOk, setStaffOk] = React.useState(false);
  const qc = useQueryClient();
  const staffHere = what === 'suspend' && a.staff > 0;
  const go = useMutation({
    mutationFn: () => apiPost<{ sessions_ended?: number }>(`/farm/customers/${a.id}/${what}`,
      what === 'suspend' ? { reason, ...(staffHere ? { confirm_staff: staffOk } : {}) } : {}),
    onSuccess: (r) => {
      setAsking(false); setReason(''); setStaffOk(false);
      onDone({ ok: true, text: what === 'suspend'
        ? `${a.name} is suspended. Its people are signed out${r.sessions_ended ? ` (${r.sessions_ended} ${r.sessions_ended === 1 ? 'session' : 'sessions'} ended)` : ''} and cannot sign in until it is reactivated.`
        : `${a.name} is active again. Its people can sign in; for up to half a minute some pages may still turn them away.` });
    },
    // When the list was out of date, the row changes as it reloads and this box goes with
    // it, so the reason is said at the top of the page instead.
    onError: (e) => {
      const code = codeOf(e);
      if (code && STALE.includes(code)) { setAsking(false); onDone({ ok: false, text: `${a.name}: ${reasonText(code)}` }); }
    },
    onSettled: () => { void qc.invalidateQueries({ queryKey: KEY }); },
  });
  const label = what === 'suspend' ? 'Suspend' : 'Reactivate';
  const stale = go.isError && STALE.includes(codeOf(go.error) ?? '');
  if (!asking) return <Button size="sm" variant="outline" onClick={() => setAsking(true)}>{label}</Button>;
  return (
    <div className="flex min-w-[220px] flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--border-strong)] p-2">
      <p className="text-[12px]">
        {what === 'suspend'
          ? `Suspend ${a.name}? Everyone signed in to it is signed out at once, including any Report.Farm staff working in it, and nobody can sign in. Nothing is deleted.`
          : `Reactivate ${a.name}? Its people can sign in again.`}
      </p>
      {what === 'suspend' && (
        <div className={field}>
          <Label htmlFor={`why-${a.id}`}>Why</Label>
          <Textarea id={`why-${a.id}`} className="min-h-[56px]" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
      {staffHere && (
        <label className="flex items-start gap-2 text-[12px]">
          <input type="checkbox" className="mt-0.5" checked={staffOk} onChange={(e) => setStaffOk(e.target.checked)} />
          <span>{a.staff === 1 ? 'One person from Report.Farm belongs' : `${a.staff} people from Report.Farm belong`} to this account. They will be locked out of it too. Suspend it anyway.</span>
        </label>
      )}
      {go.isError && !stale && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{reasonText(codeOf(go.error))}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={what === 'suspend' ? 'destructive' : 'accent'} disabled={go.isPending || (staffHere && !staffOk)} onClick={() => go.mutate()}>
          {go.isPending ? `${label}…` : `${label} ${a.name}`}
        </Button>
        <Button size="sm" variant="ghost" disabled={go.isPending} onClick={() => { setAsking(false); go.reset(); }}>Keep as it is</Button>
      </div>
    </div>
  );
}

function Setup({ a, onResend, busy }: { a: Account; onResend: (id: string) => void; busy: boolean }) {
  if (!a.setup) return null;
  const when = day(a.setup.at);
  return (
    <p className="mt-1 text-[12px]">
      {a.setup.state === 'sent'
        ? <span className="text-[var(--fg-muted)]">Set-up email sent to {a.setup.email}{when ? ` on ${when}` : ''}; they have not signed in yet.</span>
        : <span className="text-[var(--risk-high)]">The set-up email to {a.setup.email} was not sent.</span>}
      {a.status !== 'suspended' && (
        <> <button type="button" className="underline underline-offset-2 hover:text-[var(--accent)] disabled:opacity-50" disabled={busy} onClick={() => onResend(a.id)}>
          {a.setup.state === 'sent' ? 'Send it again' : 'Send it now'}
        </button></>
      )}
    </p>
  );
}

function Accounts({ list, onNotice, onResend, busy }: { list: Account[]; onNotice: (n: Notice) => void; onResend: (id: string) => void; busy: boolean }) {
  if (list.length === 0) return <div className="mt-5"><EmptyNote>No customer accounts yet. Press "Open an account" to add the first.</EmptyNote></div>;
  return (
    <div className="mt-5 overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--border)]">
      <table className="w-full min-w-[860px] border-collapse text-left text-[13px]">
        <thead>
          <tr className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]">
            {['Account', 'Plan', 'Status', 'People', 'Farms', 'Last sign-in', ''].map((h, i) =>
              <th key={i} scope="col" className="px-3 py-2 font-medium">{h || <span className="sr-only">What you can do</span>}</th>)}
          </tr>
        </thead>
        <tbody>
          {list.map((a) => (
            <tr key={a.id} className="border-t border-[var(--border)] align-top">
              <td className="px-3 py-2">
                <span className="font-medium">{a.name}</span>{a.yours && <span className="text-[12px] text-[var(--fg-muted)]"> (you are in this one)</span>}
                <span className="block text-[12px] text-[var(--fg-muted)]">{a.slug}</span>
                <Setup a={a} onResend={onResend} busy={busy} />
                {a.staff > 0 && !a.yours && (
                  <span className="mt-1 block text-[12px] text-[var(--fg-muted)]">{a.staff === 1 ? 'One person' : `${a.staff} people`} from Report.Farm belong here (not counted in People).</span>
                )}
              </td>
              <td className="px-3 py-2">{a.plan ? <>{a.plan.name}{a.plan.draft && <span className="block text-[12px] text-[var(--fg-muted)]">Draft prices</span>}</> : <span className="text-[var(--fg-muted)]">No plan we know</span>}</td>
              <td className="px-3 py-2">
                <span className={a.status === 'suspended' ? 'font-medium text-[var(--risk-high)]' : ''}>{statusText(a.status)}</span>
                {a.suspended && (
                  <span className="block max-w-[28ch] break-words text-[12px] text-[var(--fg-muted)]">
                    {day(a.suspended.at) ? `Since ${day(a.suspended.at)}. ` : ''}{a.suspended.reason ?? ''}
                  </span>
                )}
                {a.closed && (
                  <span className="block max-w-[28ch] text-[12px] text-[var(--risk-high)]">{a.closed.reason === 'lapsed' ? `Erased on ${day(a.closed.erase_on)}, the day it closed, unless reactivated first.` : `Erased on ${day(a.closed.erase_on)} unless reactivated.`}</span>
                )}
              </td>
              <td className="px-3 py-2 tabular-nums">{count(a.people)}</td>
              <td className="px-3 py-2 tabular-nums">{count(a.farms)}</td>
              <td className="px-3 py-2 tabular-nums">{day(a.last_sign_in) ?? <span className="text-[var(--fg-muted)]">No sign-in recorded</span>}</td>
              <td className="px-3 py-2">
                {a.can_suspend && <Confirm a={a} what="suspend" onDone={onNotice} />}
                {a.can_reactivate && <Confirm a={a} what="reactivate" onDone={onNotice} />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CustomersPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => apiGet<Listing>('/farm/customers') });
  const [opening, setOpening] = React.useState(false);
  const [notice, setNotice] = React.useState<Notice | null>(null);
  const resend = useMutation({
    mutationFn: (id: string) => apiPost<{ to: string }>(`/farm/customers/${id}/setup-email`, {}),
    onSuccess: (r) => setNotice({ ok: true, text: `The set-up email was sent to ${r.to}. The link in it works for three days.` }),
    onError: (e, id) => {
      const code = codeOf(e);
      const email = q.data?.accounts.find((a) => a.id === id)?.setup?.email;
      const retry = code === 'email_not_sent' || code === 'sign_in_service_unavailable';
      setNotice({ ok: code === 'already_set_up', text: reasonText(code), ...(retry && email ? { resend: { id, email } } : {}) });
    },
    onSettled: () => { void qc.invalidateQueries({ queryKey: KEY }); },
  });
  const opened = (o: Opened) => {
    setOpening(false);
    void qc.invalidateQueries({ queryKey: KEY });
    const base = `${o.name} is open on the ${o.plan.name} plan, with ${o.owner.name} as owner.`;
    if (o.setup === 'sent') setNotice({ ok: true, text: `${base} A set-up email went to ${o.owner.email}; its link works for three days.` });
    else if (o.setup === 'not_needed') setNotice({ ok: true, text: `${base} ${o.owner.email} already has a password, so no email was needed. They can sign in now.` });
    else setNotice({ ok: false, text: `${base} But the set-up email to ${o.owner.email} could not be sent, so they cannot get in yet.`, resend: { id: o.id, email: o.owner.email } });
  };

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[1200px] px-5 py-6 sm:px-8">
        <nav className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--accent)]">Farms</a><ChevronRight className="size-3" aria-hidden /><span>Customers</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Customers</h1>
        <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">
          Every customer account. Open a new one with its first owner, or suspend one. People and sign-ins count the customer's own people, not Report.Farm staff or people who were removed. Only sign-ins through the present sign-in page are recorded, so an account used before it may show none.
        </p>

        {q.isLoading && <div className="mt-5"><EmptyNote>Loading the accounts…</EmptyNote></div>}
        {q.isError && (
          <p role="alert" className="mt-5 text-[13px] text-[var(--risk-high)]">
            {codeOf(q.error) === 'operator_required' ? reasonText('operator_required') : "Couldn't load the accounts. Reload the page to try again."}
          </p>
        )}
        {q.data && (
          <>
            {!opening && (
              <div className="mt-4 flex flex-wrap items-center gap-3">
                {q.data.can_create
                  ? <Button variant="accent" onClick={() => { setOpening(true); setNotice(null); }}>Open an account</Button>
                  : <p className="text-[13px] text-[var(--fg-muted)]">New accounts cannot be opened here: sign-in is not set up on this server.</p>}
              </div>
            )}
            {opening && <OpenForm plans={q.data.plans} onDone={opened} onCancel={() => setOpening(false)} />}
            {notice && <NoticeLine n={notice} busy={resend.isPending} onResend={(id) => resend.mutate(id)} />}
            <Accounts list={q.data.accounts} onNotice={setNotice} busy={resend.isPending} onResend={(id) => resend.mutate(id)} />
            {q.data.more && <p className="mt-2 text-[12px] text-[var(--fg-muted)]">Only the first 500 accounts, by name, are shown.</p>}
          </>
        )}
      </div>
    </div>
  );
}

const ui: FeatureUi = {
  name: 'customers',
  views: [{ view: 'customers', roles: ['platform:admin'], View: CustomersPage, nav: { label: 'Customers', icon: Building2, order: 910 } }],
};
export default ui;
