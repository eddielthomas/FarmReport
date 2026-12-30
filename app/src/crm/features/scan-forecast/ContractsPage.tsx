// Contracted volumes: what you have contracted from each supplier, by crop and season.
// The contract-risk report holds these against each supplier's forecast range. Owners and
// managers change them; everyone in the account who sees every supplier can read them.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiDel, apiGet, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { Input, Label } from '@crm/components/ui/input';
import { EmptyNote } from '@crm/components/farm/Panel';
import { UNIT_WORDS } from './shared';

interface Contract { id: string; supplier_id: string; supplier: string; crop: string; season: number; volume: number; unit: 'bu' | 'ton' | 'cwt'; updated_at: string }
interface Answer { contracts: Contract[]; suppliers: { id: string; name: string }[]; units: Record<string, string> }

const WRONG: Record<string, string> = {
  invalid_supplier_id: 'Choose a supplier.',
  invalid_crop: 'Give the crop as a plain name, such as corn or soybeans.',
  invalid_season: 'Give the season as a year, such as 2027.',
  invalid_volume: 'Give the contracted amount as a number above zero.',
  invalid_unit: 'Choose bushels, tons or hundredweight.',
  not_found: 'That supplier is no longer in your account. Reload the page.',
  whole_account_only: 'Contracted volumes are for people who see every supplier in the account.',
  feature_not_available: 'Contracted volumes cannot be changed on your account right now.',
};
const field = 'mt-1 h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]';
const label = 'text-[13px] font-medium normal-case tracking-normal text-[var(--fg)]';

export default function ContractsPage() {
  const qc = useQueryClient();
  const id = React.useId();
  const manager = useHasRole('farm:onboard');
  const usable = useCapability('report.contract').usable;
  const canChange = manager && usable;
  const q = useQuery({ queryKey: ['farm', 'scan-forecast', 'contracts'], queryFn: () => apiGet<Answer>('/farm/scan-forecast/contracts') });
  const nextYear = new Date().getUTCFullYear() + 1;
  const [form, setForm] = React.useState({ supplier_id: '', crop: '', season: String(nextYear), volume: '', unit: 'bu' });
  const [asking, setAsking] = React.useState<string | null>(null);   // a contract waiting for "yes, remove it"
  const done = () => void qc.invalidateQueries({ queryKey: ['farm', 'scan-forecast', 'contracts'] });
  const save = useMutation({
    mutationFn: () => apiPut<{ id: string; changed: boolean }>('/farm/scan-forecast/contracts', {
      supplier_id: form.supplier_id || q.data?.suppliers[0]?.id, crop: form.crop, season: Number(form.season), volume: form.volume === '' ? null : Number(form.volume), unit: form.unit }),
    onSuccess: done,
  });
  const remove = useMutation({ mutationFn: (cid: string) => apiDel(`/farm/scan-forecast/contracts/${cid}`), onSuccess: () => { setAsking(null); done(); } });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => { save.reset(); setForm((f) => ({ ...f, [k]: e.target.value })); };

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
    <div className="mx-auto max-w-[960px] space-y-6 px-4 py-6 text-[13px] sm:px-8">
      <header>
        <h1 className="text-[22px] font-semibold">Contracted volumes</h1>
        <p className="mt-1 max-w-[75ch] text-[var(--fg-muted)]">What you have contracted from each supplier, by crop and season. The contract and quota risk report compares each one with the forecast range for that supplier's farms. These figures are yours and stay in your account; people who see only one supplier's farms do not see them.</p>
      </header>
      {q.isLoading ? <EmptyNote>Loading…</EmptyNote>
        : q.isError || !q.data ? <p role="alert" className="text-[var(--risk-high)]">{q.error instanceof ApiError && q.error.message === 'whole_account_only' ? WRONG.whole_account_only : "Couldn't load contracted volumes. Reload the page to try again."}</p>
          : (
            <>
              <section aria-labelledby={`${id}-list`}>
                <h2 id={`${id}-list`} className="text-[15px] font-semibold">Your contracts</h2>
                {!q.data.contracts.length
                  ? <EmptyNote>No contracted volumes yet.{canChange ? ' Add the first one below.' : ' An owner or manager can add them.'}</EmptyNote>
                  : (
                    <div className="mt-2 overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)]">
                      <table className="w-full min-w-[560px] text-left text-[13px]">
                        <thead className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]"><tr><th className="px-3 py-2 font-medium">Supplier</th><th className="px-3 py-2 font-medium">Crop</th><th className="px-3 py-2 font-medium">Season</th><th className="px-3 py-2 text-right font-medium">Contracted</th>{canChange && <th className="px-3 py-2"><span className="sr-only">Remove</span></th>}</tr></thead>
                        <tbody>
                          {q.data.contracts.map((c) => (
                            <tr key={c.id} className="border-t border-[var(--border)]">
                              <td className="px-3 py-2">{c.supplier}</td><td className="px-3 py-2">{c.crop}</td><td className="px-3 py-2 tabular-nums">{c.season}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{c.volume.toLocaleString('en-US')} {UNIT_WORDS[c.unit]}</td>
                              {canChange && (
                                <td className="px-3 py-2 text-right">
                                  {asking === c.id
                                    ? <span className="inline-flex flex-wrap items-center justify-end gap-2"><span>Remove this contract?</span>
                                      <Button type="button" size="sm" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(c.id)}>Yes, remove it</Button>
                                      <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(null)}>Keep it</Button></span>
                                    : <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(c.id)}>Remove</Button>}
                                </td>
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                {remove.isError && <p role="alert" className="mt-2 text-[var(--risk-high)]">Couldn't remove it. Reload the page and try again.</p>}
                {remove.isSuccess && <p role="status" className="mt-2">Contract removed.</p>}
              </section>

              {canChange && (
                <section aria-labelledby={`${id}-add`} className="max-w-[560px]">
                  <h2 id={`${id}-add`} className="text-[15px] font-semibold">Add or change a contract</h2>
                  {!q.data.suppliers.length
                    ? <EmptyNote>Add a supplier first, on the Suppliers and regions page.</EmptyNote>
                    : (
                      <form className="mt-2 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
                        <div className="sm:col-span-2"><Label htmlFor={`${id}-s`} className={label}>Supplier</Label>
                          <select id={`${id}-s`} className={field} value={form.supplier_id || q.data.suppliers[0].id} onChange={set('supplier_id')}>{q.data.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
                        <div><Label htmlFor={`${id}-c`} className={label}>Crop</Label><Input id={`${id}-c`} value={form.crop} onChange={set('crop')} placeholder="corn" maxLength={60} required /></div>
                        <div><Label htmlFor={`${id}-y`} className={label}>Season (harvest year)</Label><Input id={`${id}-y`} inputMode="numeric" value={form.season} onChange={set('season')} required /></div>
                        <div><Label htmlFor={`${id}-v`} className={label}>Contracted amount</Label><Input id={`${id}-v`} inputMode="decimal" value={form.volume} onChange={set('volume')} required /></div>
                        <div><Label htmlFor={`${id}-u`} className={label}>Unit</Label>
                          <select id={`${id}-u`} className={field} value={form.unit} onChange={set('unit')}>{Object.keys(q.data.units).map((u) => <option key={u} value={u}>{UNIT_WORDS[u] ?? u}</option>)}</select></div>
                        <p className="text-[12px] text-[var(--fg-muted)] sm:col-span-2">The same supplier, crop and season again replaces the amount. Bushels and tons are never turned into each other: give the amount in the unit its forecast uses.</p>
                        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save contract'}</Button>
                          {save.isSuccess && <span role="status">{save.data.changed ? 'Saved.' : 'Nothing changed: it was already that.'}</span>}
                          {save.isError && <span role="alert" className="text-[var(--risk-high)]">{save.error instanceof ApiError ? WRONG[save.error.message] ?? "That didn't work. Try again." : "That didn't work. Try again."}</span>}
                        </div>
                      </form>
                    )}
                </section>
              )}
            </>
          )}
    </div>
    </div>
  );
}
