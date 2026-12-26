// /operations.html?view=team: the people in this account, for account owners. Managers who
// see the whole account may also choose which supplier's farms a manager or viewer sees.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { ApiError, apiDel, apiGet, apiPost, apiPut } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { Input, Label } from '@crm/components/ui/input';
import { CloseAccount } from '@crm/components/farm/CloseAccount';
import { useAuthStore } from '@crm/lib/auth-store';

type Role = 'owner' | 'manager' | 'viewer';
interface Person {
  id: string; email: string; name: string; role: Role | 'operator' | 'other';
  invited_at: string | null; last_sign_in: string | null; supplier_id: string | null;
}
interface Supplier { id: string; name: string }
interface Team { people: Person[]; limit: number | null; you: string; can_invite: boolean; can_manage: boolean; suppliers: Supplier[]; suppliers_cut?: boolean }
const WHOLE = '';   // the select's value for "the whole account"

const ROLES: { key: Role; label: string; can: string }[] = [
  { key: 'viewer', label: 'Viewer', can: 'Sees farms, findings and reports' },
  { key: 'manager', label: 'Manager', can: 'Also adds farms, handles alerts and makes reports' },
  { key: 'owner', label: 'Owner', can: 'Also manages people and billing' },
];

const MESSAGES: Record<string, string> = {
  invalid_email: 'Check the email address.',
  name_required: 'Enter their name.',
  already_on_team: 'That person is already on your team.',
  plan_limit_reached: 'Your plan has no places left. Remove someone or change your plan first.',
  sign_in_not_configured: 'Sign-in is not set up on this server yet, so nobody can be invited.',
  sign_in_service_unavailable: 'The sign-in service did not answer. Nothing was changed. Try again in a minute.',
  email_not_sent: 'The email could not be sent. Try again in a minute.',
  already_set_up: 'They have already chosen a password. They can use "Forgot password" on the sign-in page.',
  last_owner: 'An account needs at least one owner. Make someone else an owner first.',
  account_owner_required: 'Only account owners can manage the team.',
  owner_or_manager_required: 'Only owners and managers can see the team.',
  limited_people_cannot_change_scopes: 'You see one supplier\'s farms, so you cannot change who sees what.',
  cannot_change_your_own_scope: 'You cannot change which farms you see yourself. Ask an owner.',
  owners_see_the_whole_account: 'Owners always see every farm. Choose another role to limit them to one supplier.',
  unknown_supplier: 'That supplier is not in this account any more. Reload the page.',
};
const explain = (e: unknown) => (e instanceof ApiError && MESSAGES[e.message]) || 'That did not work. Try again.';

const select = 'h-9 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]';

export function TeamPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['team'], queryFn: () => apiGet<Team>('/team') });
  const [form, setForm] = useState({ name: '', email: '', role: 'viewer' as Role, supplier: WHOLE });
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const done = (text: string) => { setNote({ ok: true, text }); setRemoving(null); void qc.invalidateQueries({ queryKey: ['team'] }); };
  const failed = (e: unknown) => setNote({ ok: false, text: explain(e) });

  const invite = useMutation({
    mutationFn: () => apiPost<{ name: string; email: string; emailed: boolean; has_account: boolean }>('/team',
      { name: form.name, email: form.email, role: form.role, supplier_id: form.role === 'owner' || !form.supplier ? null : form.supplier }),
    onSuccess: (p) => {
      setForm({ name: '', email: '', role: 'viewer', supplier: WHOLE });
      done(p.has_account ? `${p.name} already has a sign-in and can use this account now. Let them know.`
        : p.emailed ? `We sent ${p.email} a link to choose a password. It works for three days.`
        : `${p.name} was added, but the email could not be sent. Use "Send link again".`);
    },
    onError: failed,
  });
  const change = useMutation({
    mutationFn: (v: { p: Person; role: Role }) => apiPut(`/team/${v.p.id}`, { role: v.role }),
    onSuccess: (_r, v) => done(`${v.p.name} is now ${v.role === 'owner' ? 'an' : 'a'} ${v.role}.`), onError: failed,
  });
  const remove = useMutation({
    mutationFn: (p: Person) => apiDel(`/team/${p.id}`),
    onSuccess: (_r, p) => done(`${p.name} no longer has access.`), onError: failed,
  });
  const resend = useMutation({
    mutationFn: (p: Person) => apiPost(`/team/${p.id}/resend`, {}),
    onSuccess: (_r, p) => done(`We sent ${p.email} a new link.`), onError: failed,
  });
  const scope = useMutation({
    mutationFn: (v: { p: Person; supplier: string }) => apiPut(`/team/${v.p.id}/supplier`, { supplier_id: v.supplier || null }),
    onSuccess: (_r, v) => done(v.supplier
      ? `${v.p.name} now sees only ${t?.suppliers.find((x) => x.id === v.supplier)?.name ?? 'one supplier'}'s farms.`
      : `${v.p.name} now sees every farm in the account.`),
    onError: failed,
  });
  const busy = invite.isPending || change.isPending || remove.isPending || resend.isPending || scope.isPending;
  const t = q.data;
  const supplierName = (id: string | null) => t?.suppliers.find((x) => x.id === id)?.name ?? 'one supplier';
  const accountName = useAuthStore((s) => s.user?.tenant_name);
  const youAreOwner = !!t?.people.some((p) => p.id === t.you && p.role === 'owner');

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[960px] px-5 py-6 sm:px-8">
        <nav className="flex items-center gap-1.5 text-[11px] text-[var(--fg-subtle)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--accent)]">Farms</a><ChevronRight className="size-3" /><span>Team</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Team</h1>
        {t && <p className="mt-1 text-[13px] text-[var(--fg-muted)]">
          {t.limit === null ? `${t.people.length} ${t.people.length === 1 ? 'person' : 'people'}` : `${t.people.length} of ${t.limit} places used`}
        </p>}

        <div aria-live="polite">
          {note && <p className={`mt-5 rounded-[var(--radius-lg)] border px-4 py-3 text-[13px] ${note.ok ? 'border-[var(--border-strong)]' : 'border-[var(--risk-high)] text-[var(--risk-high)]'}`}>{note.text}</p>}
        </div>

        {q.isLoading && <p className="mt-8 text-[13px] text-[var(--fg-muted)]">Loading…</p>}
        {q.isError && <p role="alert" className="mt-8 text-[13px] text-[var(--risk-high)]">{explain(q.error)}</p>}

        {t?.can_manage && !t.can_invite && <p className="mt-5 text-[13px] text-[var(--fg-muted)]">{MESSAGES.sign_in_not_configured}</p>}
        {t && !t.can_manage && <p className="mt-5 text-[13px] text-[var(--fg-muted)]">You can choose which supplier's farms a manager or viewer sees. Owners invite people and change roles.</p>}
        {t?.suppliers_cut && <p className="mt-5 text-[13px] text-[var(--fg-muted)]">This account has more suppliers than fit here. Only the first 500 by name can be chosen, and any supplier someone already sees.</p>}
        {t?.can_invite && t.can_manage && (
          <form className="mt-6 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5"
            onSubmit={(e) => { e.preventDefault(); if (!busy) invite.mutate(); }}>
            <h2 className="text-[16px] font-semibold">Invite someone</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_1.3fr_auto_auto_auto] sm:items-end">
              <div className="space-y-1"><Label htmlFor="t-name">Name</Label>
                <Input id="t-name" required value={form.name} autoComplete="off" onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="t-email">Email</Label>
                <Input id="t-email" type="email" required value={form.email} autoComplete="off" onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="t-role">Role</Label>
                <select id="t-role" className={`${select} block w-full`} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
                  {ROLES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                </select></div>
              {t.suppliers.length > 0 && (
                <div className="space-y-1"><Label htmlFor="t-sees">Sees</Label>
                  <select id="t-sees" className={`${select} block w-full sm:max-w-[200px]`} disabled={form.role === 'owner'}
                    value={form.role === 'owner' ? WHOLE : form.supplier} onChange={(e) => setForm({ ...form, supplier: e.target.value })}>
                    <option value={WHOLE}>Every farm</option>
                    {t.suppliers.map((x) => <option key={x.id} value={x.id}>Only {x.name}</option>)}
                  </select></div>
              )}
              <Button type="submit" disabled={busy}>{invite.isPending ? 'Inviting…' : 'Invite'}</Button>
            </div>
            <p className="mt-3 text-[12px] text-[var(--fg-muted)]">{ROLES.find((r) => r.key === form.role)?.can}.
              {form.role !== 'owner' && form.supplier ? ` Only the farms of ${supplierName(form.supplier)}.` : ''}</p>
          </form>
        )}

        {t && (
          <ul className="mt-6 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] px-5">
            {t.people.map((p) => {
              const you = p.id === t.you;
              const fixed = p.role === 'operator';
              // Which farms they see: owners always see every farm, and nobody changes their own.
              const canScope = t.suppliers.length > 0 && !you && p.role !== 'owner';
              return (
                <li key={p.id} className="flex flex-col gap-3 border-t border-[var(--border)] py-4 first:border-t-0 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold">{p.name}{you && <span className="font-normal text-[var(--fg-muted)]"> (you)</span>}</div>
                    <div className="truncate text-[12px] text-[var(--fg-muted)]">{p.email}</div>
                    {p.supplier_id && <div className="text-[12px] text-[var(--fg-muted)]">Sees only {supplierName(p.supplier_id)}'s farms</div>}
                    <div className="text-[12px] text-[var(--fg-subtle)]">
                      {p.last_sign_in ? `Last signed in ${new Date(p.last_sign_in).toLocaleDateString()}` : p.invited_at ? `Invited ${new Date(p.invited_at).toLocaleDateString()}, not signed in yet` : 'Not signed in yet'}
                    </div>
                  </div>
                  {removing === p.id ? (
                    <div className="flex flex-wrap items-center gap-2 text-[13px]">
                      <span>Remove {p.name}? They lose access at once.</span>
                      <Button size="sm" variant="destructive" disabled={busy} onClick={() => remove.mutate(p)}>Remove</Button>
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => setRemoving(null)}>Keep</Button>
                    </div>
                  ) : fixed ? <span className="text-[12px] text-[var(--fg-muted)]">Report.Farm staff</span> : (
                    <div className="flex flex-wrap items-center gap-2">
                      {t.can_manage && t.can_invite && !p.last_sign_in && p.invited_at && <Button size="sm" variant="ghost" disabled={busy} onClick={() => resend.mutate(p)}>Send link again</Button>}
                      {canScope && (
                        <select aria-label={`Farms ${p.name} sees`} className={`${select} max-w-[200px]`} disabled={busy} value={p.supplier_id ?? WHOLE}
                          onChange={(e) => scope.mutate({ p, supplier: e.target.value })}>
                          <option value={WHOLE}>Every farm</option>
                          {t.suppliers.map((x) => <option key={x.id} value={x.id}>Only {x.name}</option>)}
                        </select>
                      )}
                      {t.can_manage ? (
                        <select aria-label={`Role for ${p.name}`} className={select} disabled={busy} value={p.role}
                          onChange={(e) => change.mutate({ p, role: e.target.value as Role })}>
                          {p.role === 'other' && <option value="other" disabled>Custom</option>}
                          {ROLES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                        </select>
                      ) : <span className="text-[12px] text-[var(--fg-muted)]">{ROLES.find((r) => r.key === p.role)?.label ?? 'Custom'}</span>}
                      {t.can_manage && !you && <Button size="sm" variant="outline" disabled={busy} onClick={() => { setNote(null); setRemoving(p.id); }} aria-label={`Remove ${p.name}`}>Remove</Button>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {youAreOwner && accountName && <CloseAccount account={accountName} />}
      </div>
    </div>
  );
}
