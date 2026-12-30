// "Farm details" on a farm's Overview tab: its name, crops and supplier, and, for managers
// and owners, a form to change them, and archiving the farm (ArchiveFarm.tsx). The outline
// is not offered: what that does to readings, alerts and reports is still to be decided.
// docs/features/farm-settings.md
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiGet, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { Input, Label } from '@crm/components/ui/input';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ArchiveFarm } from './ArchiveFarm';

interface Supplier { id: string; name: string | null }
interface Details { name: string; crops: string[]; supplier: Supplier | null; suppliers: Supplier[]; suppliers_cut: boolean; may_move: boolean }
interface Saved extends Details { changed: string[] }

// Kept in step with rules.mjs on the server, which has the last word.
const NAME_MAX = 120;
const CROPS_MAX = 20;
const CROP_MAX = 40;

const REFUSED: Record<string, string> = {
  invalid_name: `Give the farm a name of up to ${NAME_MAX} characters, with at least one letter or number and no hidden characters.`,
  invalid_crops: `List up to ${CROPS_MAX} crops, each up to ${CROP_MAX} characters with at least one letter or number.`,
  unknown_supplier: 'That supplier is no longer in your account. Reload the page and choose again.',
  farm_must_stay_with_your_supplier: "You can't move a farm to another supplier. Ask an owner of the account.",
  feature_not_available: "Changes can't be saved right now. Farm setup is paused for your account.",
};
// A refusal the server sent that is not one of the above: say what it means, by status.
function refusalText(e: unknown): string {
  if (!(e instanceof ApiError)) return "That didn't save. Check your connection and try again.";
  if (Object.hasOwn(REFUSED, e.message)) return REFUSED[e.message];
  if (e.status === 404) return 'This farm is no longer one you can change. It may have been moved or removed. Reload the page.';
  if (e.status === 402) return "Farm setup isn't part of your account's plan, so details can't be changed. Ask an owner of the account.";
  if (e.status === 403) return "Your account doesn't allow you to change this farm's details. Ask an owner of the account.";
  if (e.status === 400) return "Those details couldn't be saved as they are. Reload the page and try again.";
  return "That didn't save. Try again in a minute; if it keeps failing, reload the page.";
}
const WHAT: Record<string, string> = { name: 'name', crops: 'crops', supplier: 'supplier' };

const splitCrops = (s: string) => s.split(',').map((c) => c.trim().replace(/\s+/g, ' ').toLowerCase()).filter(Boolean);

function said(changed: string[]) {
  if (!changed.length) return 'Nothing needed saving: the details were already like this.';
  const words = changed.map((c) => WHAT[c] ?? c);
  const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
  return `Saved. The farm's ${list} ${words.length === 1 ? 'was' : 'were'} changed.`;
}

export function DetailsPanel({ farmId }: { farmId: string }) {
  const manager = useHasRole('farm:onboard');
  if (!manager) return <EmptyNote>A manager or owner of your account can rename this farm or change its crops and supplier here.</EmptyNote>;
  return <Details farmId={farmId} />;
}

function Details({ farmId }: { farmId: string }) {
  const qc = useQueryClient();
  const key = ['farm', 'farm-settings', farmId];
  const { item, loading } = useCapability('farm-setup');
  const usable = item?.status === 'available';
  const paused = !loading && item?.status === 'paused';
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Details>(`/farm/farms/${farmId}/details`) });
  // Only used when the account has more suppliers than one list holds.
  const [find, setFind] = React.useState('');
  const [asked, setAsked] = React.useState('');
  const found = useQuery({
    queryKey: [...key, 'find', asked],
    queryFn: () => apiGet<Details>(`/farm/farms/${farmId}/details?find=${encodeURIComponent(asked)}`),
    enabled: asked !== '',
  });

  const [editing, setEditing] = React.useState(false);
  const [name, setName] = React.useState('');
  const [crops, setCrops] = React.useState('');
  const [supplier, setSupplier] = React.useState('');     // '' means no supplier
  const [chosen, setChosen] = React.useState<Supplier | null>(null);   // kept across searches
  const [done, setDone] = React.useState<string | null>(null);

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiPut<Saved>(`/farm/farms/${farmId}/details`, body),
    onSuccess: async (saved) => {
      qc.setQueryData(key, saved);
      // The name, crops and supplier show in many farm views (lists, portfolio, alerts).
      if (saved.changed.length) await qc.invalidateQueries({ queryKey: ['farm'], predicate: (x) => x.queryKey[1] !== 'farm-settings' });
      setEditing(false);
      setDone(said(saved.changed));
    },
  });

  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load this farm's details. Reload the page to try again.</p>;
  const d = q.data;

  const start = () => {
    save.reset(); setDone(null);
    setName(d.name); setCrops(d.crops.join(', ')); setSupplier(d.supplier?.id ?? '');
    setFind(''); setAsked(''); setChosen(null);
    setEditing(true);
  };
  const wanted = splitCrops(crops);
  const tooMany = wanted.length > CROPS_MAX || wanted.some((c) => c.length > CROP_MAX);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || tooMany) return;
    // A limited person never sends a supplier: they cannot move the farm.
    save.mutate({ name, crops: wanted, ...(d.may_move ? { supplier_id: supplier || null } : {}) });
  };
  const error = refusalText(save.error);
  // The suppliers to choose from: a search's answer when one was made, else the first list.
  // The farm's own supplier is always in it, and so is the one chosen, so the select never
  // shows a supplier that was not picked.
  const listed = asked && found.data ? found.data.suppliers : d.suppliers;
  const options = [...listed];
  for (const keep of [chosen, d.supplier]) {
    if (keep && !options.some((s) => s.id === keep.id)) options.unshift(keep);
  }
  const cut = asked && found.data ? found.data.suppliers_cut : d.suppliers_cut;
  const moving = d.may_move && supplier !== (d.supplier?.id ?? '');

  if (!editing) {
    return (
      <div className="space-y-3">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
          <dt className="text-[var(--fg-muted)]">Name</dt><dd className="min-w-0 break-words">{d.name}</dd>
          <dt className="text-[var(--fg-muted)]">Crops</dt>
          <dd className="min-w-0 break-words">{d.crops.length ? <span className="capitalize">{d.crops.join(', ')}</span> : <span className="text-[var(--fg-muted)]">None recorded</span>}</dd>
          <dt className="text-[var(--fg-muted)]">Supplier</dt>
          <dd className="min-w-0 break-words">{d.supplier ? (d.supplier.name ?? 'A supplier whose name is missing') : <span className="text-[var(--fg-muted)]">None. This farm is not under a supplier.</span>}</dd>
        </dl>
        {usable && <Button size="sm" variant="outline" onClick={start}>Change details</Button>}
        {done && <p role="status" className="text-[12px] text-[var(--fg-muted)]">{done}</p>}
        {paused && <p className="text-[12px] text-[var(--fg-muted)]">Farm setup is paused for your account, so details can't be changed right now.</p>}
        {!loading && !usable && !paused && <p className="text-[12px] text-[var(--fg-muted)]">Details can't be changed right now. Reload the page to try again; if it stays like this, ask an owner of the account.</p>}
        {usable && <ArchiveFarm farmId={farmId} name={d.name} />}
        <p className="max-w-[75ch] text-[12px] text-[var(--fg-muted)]">
          Changing the farm's outline isn't available here yet.
        </p>
      </div>
    );
  }

  return (
    <form className="space-y-3" onSubmit={submit} noValidate>
      <div className="space-y-1">
        <Label htmlFor={`fs-name-${farmId}`}>Farm name</Label>
        <Input id={`fs-name-${farmId}`} value={name} maxLength={NAME_MAX} required onChange={(e) => setName(e.target.value)} />
        {!name.trim() && <p className="text-[12px] text-[var(--risk-high)]">The farm needs a name.</p>}
      </div>
      <div className="space-y-1">
        <Label htmlFor={`fs-crops-${farmId}`}>Crops</Label>
        <Input id={`fs-crops-${farmId}`} value={crops} aria-describedby={`fs-crops-help-${farmId}`} onChange={(e) => setCrops(e.target.value)} placeholder="corn, soybean" />
        <p id={`fs-crops-help-${farmId}`} className="text-[12px] text-[var(--fg-muted)]">Separate crops with commas. Leave it empty if none are recorded.</p>
        {tooMany && <p className="text-[12px] text-[var(--risk-high)]">{REFUSED.invalid_crops}</p>}
      </div>
      {d.may_move ? (
        <div className="space-y-1">
          <Label htmlFor={`fs-supplier-${farmId}`}>Supplier</Label>
          <select id={`fs-supplier-${farmId}`} value={supplier}
            onChange={(e) => { const id = e.target.value; setSupplier(id); setChosen(options.find((s) => s.id === id) ?? null); }}
            className="h-9 w-full max-w-full rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]">
            <option value="">No supplier</option>
            {options.map((s) => <option key={s.id} value={s.id}>{s.name ?? 'Unnamed supplier'}{s.id === d.supplier?.id ? ' (now)' : ''}</option>)}
          </select>
          {(d.suppliers_cut || asked) && (
            <div className="space-y-1 pt-1">
              <Label htmlFor={`fs-find-${farmId}`}>Find a supplier by name</Label>
              <div className="flex flex-wrap gap-2">
                <Input id={`fs-find-${farmId}`} className="min-w-0 flex-1" value={find} maxLength={80} onChange={(e) => setFind(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setAsked(find.trim()); } }} />
                <Button size="sm" type="button" variant="outline" onClick={() => setAsked(find.trim())}>Find</Button>
              </div>
              {found.isFetching && <p className="text-[12px] text-[var(--fg-muted)]">Looking…</p>}
              {found.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">Couldn't search the suppliers. Try again.</p>}
              {asked && found.data && found.data.suppliers.length === 0 && <p className="text-[12px] text-[var(--fg-muted)]">No supplier's name contains "{asked}".</p>}
              {cut && <p className="text-[12px] text-[var(--fg-muted)]">Your account has more suppliers than this list can hold, so only the first 500 by name are listed. Type part of a name to find the one you want.</p>}
            </div>
          )}
          <p className="text-[12px] text-[var(--fg-muted)]">
            {moving
              ? "If you move this farm, people who see only the old supplier's farms stop seeing it, and people who see only the new supplier's farms will see it with its past reports, shared links, schedules and alerts."
              : "Moving a farm to another supplier changes who sees it, its past reports and its alerts: people who see only one supplier's farms follow the farm's current supplier."}
          </p>
        </div>
      ) : (
        <p className="text-[13px]">
          <span className="text-[var(--fg-muted)]">Supplier: </span>{d.supplier ? (d.supplier.name ?? 'A supplier whose name is missing') : 'None'}
          <span className="block text-[12px] text-[var(--fg-muted)]">You see only this supplier's farms, so you can't move a farm to another one.</span>
        </p>
      )}
      <p className="text-[12px] text-[var(--fg-muted)]">Reports already made keep the name and crops the farm had when they were made, though lists of reports show the farm's new name.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={save.isPending || !name.trim() || tooMany}>{save.isPending ? 'Saving…' : 'Save details'}</Button>
        <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={() => setEditing(false)}>Cancel</Button>
      </div>
      {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{error}</p>}
    </form>
  );
}
