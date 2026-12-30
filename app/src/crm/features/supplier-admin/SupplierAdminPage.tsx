// /operations.html?view=supplier-admin: add, rename and delete suppliers and sourcing regions.
// Server: api/v1/farm/features/supplier-admin/. Notes: docs/features/supplier-admin.md.
// Names are shown only as React text, which escapes them.
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { apiDel, apiGet, apiPost, apiPut } from '@crm/lib/api';
import { useAuthStore, useHasRole } from '@crm/lib/auth-store';
import { useTenantStore } from '@crm/lib/tenant-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { Input, Label } from '@crm/components/ui/input';
import { EmptyNote } from '@crm/components/farm/Panel';
import { errorText, n, plural, regionKeep, supplierKeep, supplierUse, type Listing, type Region, type Supplier } from './words';

const KEY = ['farm', 'supplier-admin'];
const card = 'min-w-0 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5';
const alertText = 'text-[13px] text-[var(--risk-high)]';
const select = 'h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]';
const rowBox = 'border-t border-[var(--border)] py-3 first:border-t-0';

// A change is said in words at the top of the page, and read out by screen readers.
type Say = (text: string) => void;

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[880px] px-5 py-6 sm:px-8">
        <nav className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--accent)]">Farms</a><ChevronRight className="size-3" aria-hidden /><span>Suppliers and regions</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Suppliers and regions</h1>
        {children}
      </div>
    </div>
  );
}

export default function SupplierAdminPage() {
  // Someone who sees one supplier's farms cannot change the account's suppliers. The server refuses it too.
  const tenantId = useTenantStore((s) => s.currentTenantId);
  const limited = useAuthStore((s) => !!s.user?.supplier_id && s.user.tenant_id === tenantId);
  if (limited) {
    return <Frame><p className="mt-6 text-[13px] text-[var(--fg-muted)]">This page is for people who see every supplier in your account. Ask an owner if you need a supplier added or renamed.</p></Frame>;
  }
  return <Admin />;
}

function Admin() {
  const q = useQuery({ queryKey: KEY, queryFn: () => apiGet<Listing>('/farm/supplier-admin') });
  const cap = useCapability('buyer-portfolio');
  const mayChange = useHasRole('farm:onboard') && cap.usable;
  const [said, setSaid] = React.useState<string | null>(null);

  return (
    <Frame>
      <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">
        Add your suppliers and the regions you buy from, and correct their names. You can delete a supplier only when no farm, person
        or report schedule uses it, and a region only when no supplier belongs to it, so no farm loses its supplier.
      </p>
      {cap.readable && !cap.usable && <p className="mt-3 text-[13px] text-[var(--fg-muted)]">Changes are paused for now. You can still see your suppliers and regions.</p>}
      <p aria-live="polite" className="mt-3 min-h-[20px] text-[13px] text-[var(--fg)]">{said}</p>
      {q.isLoading ? <EmptyNote>Loading your suppliers…</EmptyNote>
        : q.isError || !q.data ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <p role="alert" className={alertText}>{errorText(q.error)}</p>
            <Button size="sm" variant="outline" onClick={() => { void q.refetch(); }} disabled={q.isFetching}>{q.isFetching ? 'Trying…' : 'Try again'}</Button>
          </div>
        )
        : (
          <div className="mt-2 grid gap-5">
            <Suppliers data={q.data} mayChange={mayChange} say={setSaid} />
            <Regions data={q.data} mayChange={mayChange} say={setSaid} />
          </div>
        )}
    </Frame>
  );
}

// One change at a time per form: what it is doing, and why it failed.
function useChange(say: Say) {
  const qc = useQueryClient();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const run = React.useCallback(async (work: () => Promise<unknown>, done: string) => {
    setBusy(true); setError(null);
    try {
      await work();
      say(done);
      await qc.invalidateQueries({ queryKey: KEY });
      await qc.invalidateQueries({ queryKey: ['farm', 'portfolio'] });
      return true;
    } catch (e) {
      setError(errorText(e));
      // Refused because something changed meanwhile (now in use, gone, name taken): show the list as it is now.
      await qc.invalidateQueries({ queryKey: KEY });
      return false;
    } finally { setBusy(false); }
  }, [qc, say]);
  return { busy, error, run, clear: () => setError(null) };
}

function RegionSelect({ id, regions, value, onChange }: { id: string; regions: Region[]; value: string; onChange: (v: string) => void }) {
  return (
    <select id={id} className={select} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">No region</option>
      {regions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
    </select>
  );
}

// --- suppliers ------------------------------------------------------------------
function Suppliers({ data, mayChange, say }: { data: Listing; mayChange: boolean; say: Say }) {
  return (
    <section className={card} aria-labelledby="sa-suppliers">
      <h2 id="sa-suppliers" className="text-[15px] font-semibold">Suppliers <span className="font-normal text-[var(--fg-muted)] tabular-nums">({n(data.suppliers.length)}{data.cut.suppliers ? '+' : ''})</span></h2>
      {mayChange && <AddSupplier regions={data.regions} say={say} />}
      {data.suppliers.length === 0
        ? <p className="mt-3 text-[13px] text-[var(--fg-muted)]">You have no suppliers yet. {mayChange ? 'Add one above, or add many with their farms from a file.' : 'An owner or manager can add them.'}</p>
        : <ul className="mt-3">{data.suppliers.map((s) => <SupplierRow key={s.id} s={s} regions={data.regions} mayChange={mayChange} say={say} />)}</ul>}
      {data.cut.suppliers && <p className="mt-2 text-[12px] text-[var(--fg-muted)]">Only the first {n(data.suppliers.length)} suppliers by name are shown.</p>}
    </section>
  );
}

function AddSupplier({ regions, say }: { regions: Region[]; say: Say }) {
  const ids = React.useId();
  const [name, setName] = React.useState('');
  const [region, setRegion] = React.useState('');
  const c = useChange(say);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const made = name.trim();
    if (await c.run(() => apiPost('/farm/supplier-admin/suppliers', { name: made, region_id: region || null }), `Added the supplier ${made}.`)) { setName(''); setRegion(''); }
  };
  return (
    <form onSubmit={add} className="mt-3 grid gap-2 sm:grid-cols-[1fr_200px_auto] sm:items-end">
      <div><Label htmlFor={`${ids}-n`}>New supplier's name</Label><Input id={`${ids}-n`} value={name} maxLength={200} onChange={(e) => { setName(e.target.value); c.clear(); }} /></div>
      <div><Label htmlFor={`${ids}-r`}>Region</Label><RegionSelect id={`${ids}-r`} regions={regions} value={region} onChange={setRegion} /></div>
      <Button type="submit" variant="accent" disabled={c.busy || !name.trim()}>{c.busy ? 'Adding…' : 'Add supplier'}</Button>
      {c.error && <p role="alert" className={`${alertText} sm:col-span-3`}>{c.error}</p>}
    </form>
  );
}

function SupplierRow({ s, regions, mayChange, say }: { s: Supplier; regions: Region[]; mayChange: boolean; say: Say }) {
  const ids = React.useId();
  const [mode, setMode] = React.useState<'show' | 'edit' | 'delete'>('show');
  const [name, setName] = React.useState(s.name);
  const [region, setRegion] = React.useState(s.region_id ?? '');
  const c = useChange(say);
  const use = supplierUse(s);
  const keep = supplierKeep(s);

  const open = (m: 'edit' | 'delete') => { setName(s.name); setRegion(s.region_id ?? ''); c.clear(); setMode(m); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body: { name?: string; region_id?: string | null } = {};
    if (name.trim() !== s.name) body.name = name.trim();
    if (region !== (s.region_id ?? '')) body.region_id = region || null;
    if (!Object.keys(body).length) { setMode('show'); return; }
    if (await c.run(() => apiPut(`/farm/supplier-admin/suppliers/${s.id}`, body), `Saved the supplier ${body.name ?? s.name}.`)) setMode('show');
  };
  const remove = async () => {
    if (await c.run(() => apiDel(`/farm/supplier-admin/suppliers/${s.id}`), `Deleted the supplier ${s.name}.`)) setMode('show');
  };

  if (mode === 'edit') {
    return (
      <li className={rowBox}>
        <form onSubmit={save} className="grid gap-2 sm:grid-cols-[1fr_200px_auto_auto] sm:items-end">
          <div><Label htmlFor={`${ids}-n`}>Name</Label><Input id={`${ids}-n`} value={name} maxLength={200} onChange={(e) => { setName(e.target.value); c.clear(); }} /></div>
          <div><Label htmlFor={`${ids}-r`}>Region</Label><RegionSelect id={`${ids}-r`} regions={regions} value={region} onChange={setRegion} /></div>
          <Button type="submit" variant="accent" disabled={c.busy || !name.trim()}>{c.busy ? 'Saving…' : 'Save'}</Button>
          <Button type="button" variant="ghost" onClick={() => setMode('show')} disabled={c.busy}>Cancel</Button>
          {c.error && <p role="alert" className={`${alertText} sm:col-span-4`}>{c.error}</p>}
        </form>
      </li>
    );
  }
  return (
    <li className={rowBox}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-[14px] font-medium">{s.name}</p>
          <p className="text-[12px] text-[var(--fg-muted)]">{s.region_name ? `Region: ${s.region_name}` : 'No region'} · {use ? `Used by ${use}` : 'Not used yet'}</p>
        </div>
        {mayChange && mode === 'show' && (
          <div className="flex gap-1.5">
            <Button size="sm" variant="outline" onClick={() => open('edit')}>Rename or move</Button>
            <Button size="sm" variant="outline" onClick={() => open('delete')}>Delete</Button>
          </div>
        )}
      </div>
      {mode === 'delete' && (
        <div className="mt-2 rounded-[var(--radius-lg)] border border-[var(--border-strong)] bg-[var(--surface-sunken)] px-3 py-2 text-[13px]">
          {keep ? (
            <>
              <p>{keep}</p>
              <Button className="mt-2" size="sm" variant="outline" onClick={() => setMode('show')}>Close</Button>
            </>
          ) : (
            <>
              <p>Delete the supplier {s.name}? This can't be undone.</p>
              <div className="mt-2 flex gap-1.5">
                <Button size="sm" variant="destructive" onClick={remove} disabled={c.busy}>{c.busy ? 'Deleting…' : 'Delete supplier'}</Button>
                <Button size="sm" variant="ghost" onClick={() => setMode('show')} disabled={c.busy}>Keep it</Button>
              </div>
            </>
          )}
          {c.error && <p role="alert" className={`mt-2 ${alertText}`}>{c.error}</p>}
        </div>
      )}
    </li>
  );
}

// --- regions --------------------------------------------------------------------
function Regions({ data, mayChange, say }: { data: Listing; mayChange: boolean; say: Say }) {
  return (
    <section className={card} aria-labelledby="sa-regions">
      <h2 id="sa-regions" className="text-[15px] font-semibold">Sourcing regions <span className="font-normal text-[var(--fg-muted)] tabular-nums">({n(data.regions.length)}{data.cut.regions ? '+' : ''})</span></h2>
      <p className="mt-1 text-[12px] text-[var(--fg-muted)]">A region groups suppliers by where you buy from. A region added here has a name only, no outline on the map.</p>
      {mayChange && <AddRegion say={say} />}
      {data.regions.length === 0
        ? <p className="mt-3 text-[13px] text-[var(--fg-muted)]">You have no regions yet. {mayChange ? 'Add one above, then choose it for your suppliers.' : 'An owner or manager can add them.'}</p>
        : <ul className="mt-3">{data.regions.map((r) => <RegionRow key={r.id} r={r} mayChange={mayChange} say={say} />)}</ul>}
      {data.cut.regions && <p className="mt-2 text-[12px] text-[var(--fg-muted)]">Only the first {n(data.regions.length)} regions by name are shown.</p>}
    </section>
  );
}

function AddRegion({ say }: { say: Say }) {
  const id = React.useId();
  const [name, setName] = React.useState('');
  const c = useChange(say);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const made = name.trim();
    if (await c.run(() => apiPost('/farm/supplier-admin/regions', { name: made }), `Added the region ${made}.`)) setName('');
  };
  return (
    <form onSubmit={add} className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
      <div><Label htmlFor={id}>New region's name</Label><Input id={id} value={name} maxLength={200} onChange={(e) => { setName(e.target.value); c.clear(); }} /></div>
      <Button type="submit" variant="accent" disabled={c.busy || !name.trim()}>{c.busy ? 'Adding…' : 'Add region'}</Button>
      {c.error && <p role="alert" className={`${alertText} sm:col-span-2`}>{c.error}</p>}
    </form>
  );
}

function RegionRow({ r, mayChange, say }: { r: Region; mayChange: boolean; say: Say }) {
  const id = React.useId();
  const [mode, setMode] = React.useState<'show' | 'edit' | 'delete'>('show');
  const [name, setName] = React.useState(r.name);
  const c = useChange(say);
  const keep = regionKeep(r);
  const open = (m: 'edit' | 'delete') => { setName(r.name); c.clear(); setMode(m); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const to = name.trim();
    if (to === r.name) { setMode('show'); return; }
    if (await c.run(() => apiPut(`/farm/supplier-admin/regions/${r.id}`, { name: to }), `Renamed the region to ${to}.`)) setMode('show');
  };
  const remove = async () => {
    if (await c.run(() => apiDel(`/farm/supplier-admin/regions/${r.id}`), `Deleted the region ${r.name}.`)) setMode('show');
  };

  if (mode === 'edit') {
    return (
      <li className={rowBox}>
        <form onSubmit={save} className="grid gap-2 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <div><Label htmlFor={id}>Name</Label><Input id={id} value={name} maxLength={200} onChange={(e) => { setName(e.target.value); c.clear(); }} /></div>
          <Button type="submit" variant="accent" disabled={c.busy || !name.trim()}>{c.busy ? 'Saving…' : 'Save'}</Button>
          <Button type="button" variant="ghost" onClick={() => setMode('show')} disabled={c.busy}>Cancel</Button>
          {c.error && <p role="alert" className={`${alertText} sm:col-span-3`}>{c.error}</p>}
        </form>
      </li>
    );
  }
  return (
    <li className={rowBox}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-[14px] font-medium">{r.name}</p>
          <p className="text-[12px] text-[var(--fg-muted)] tabular-nums">{r.suppliers ? plural(r.suppliers, 'supplier', 'suppliers') : 'No suppliers yet'}</p>
        </div>
        {mayChange && mode === 'show' && (
          <div className="flex gap-1.5">
            <Button size="sm" variant="outline" onClick={() => open('edit')}>Rename</Button>
            <Button size="sm" variant="outline" onClick={() => open('delete')}>Delete</Button>
          </div>
        )}
      </div>
      {mode === 'delete' && (
        <div className="mt-2 rounded-[var(--radius-lg)] border border-[var(--border-strong)] bg-[var(--surface-sunken)] px-3 py-2 text-[13px]">
          {keep ? (
            <>
              <p>{keep}</p>
              <Button className="mt-2" size="sm" variant="outline" onClick={() => setMode('show')}>Close</Button>
            </>
          ) : (
            <>
              <p>Delete the region {r.name}? This can't be undone.</p>
              <div className="mt-2 flex gap-1.5">
                <Button size="sm" variant="destructive" onClick={remove} disabled={c.busy}>{c.busy ? 'Deleting…' : 'Delete region'}</Button>
                <Button size="sm" variant="ghost" onClick={() => setMode('show')} disabled={c.busy}>Keep it</Button>
              </div>
            </>
          )}
          {c.error && <p role="alert" className={`mt-2 ${alertText}`}>{c.error}</p>}
        </div>
      )}
    </li>
  );
}
