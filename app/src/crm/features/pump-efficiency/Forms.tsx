// Pump efficiency forms: which meters measure a pump, the tariff as the customer enters it,
// and valve settings. The server checks everything; these only send what was typed.
import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiDel, apiPost } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { type Band, type Meter, type Setting, type Tariff, longDay, price, refused } from './words';

export const field = 'mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]';
const DAYS: Record<Band['days'], string> = { every_day: 'Every day', weekdays: 'Weekdays', weekends: 'Weekends' };
const QUARTERS = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`);

export function MeterChoice({ meters, energy, waters, setEnergy, setWaters }: {
  meters: { energy: Meter[]; water: Meter[] }; energy: string; waters: string[];
  setEnergy: (v: string) => void; setWaters: (v: string[]) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block text-[12px] text-[var(--fg)]">Electricity meter
        <select className={field} required value={energy} onChange={(e) => setEnergy(e.target.value)}>
          <option value="">Choose one</option>
          {meters.energy.map((m) => <option key={m.label} value={m.label}>{m.label}{m.mode === 'total' ? ' (running total)' : ' (per interval)'}</option>)}
        </select>
        {meters.energy.length === 0 && <span className="mt-1 block text-[12px] text-[var(--fg-muted)]">No electricity meter is free. Bring one in under meter and probe records.</span>}
      </label>
      <fieldset className="text-[12px] text-[var(--fg)]">
        <legend>Water meters that measure what it pumps</legend>
        {meters.water.length === 0 && <p className="mt-1 text-[var(--fg-muted)]">No water meter is free.</p>}
        <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">
          {meters.water.map((m) => (
            <li key={m.label}>
              <label className="flex items-center gap-2 text-[13px]">
                <input type="checkbox" checked={waters.includes(m.label)}
                  onChange={(e) => setWaters(e.target.checked ? [...waters, m.label] : waters.filter((x) => x !== m.label))} />
                <span>{m.label}{m.zone_name ? <span className="text-[var(--fg-muted)]">, {m.zone_name}</span> : null}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
    </div>
  );
}

// A destructive change asks first, in the page.
export function Confirm({ ask, yes, busy, onYes, onNo, failed }: { ask: string; yes: string; busy: boolean; onYes: () => void; onNo: () => void; failed: string | null }) {
  return (
    <div className="mt-2 space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] p-2">
      <p className="text-[13px] text-[var(--fg)]">{ask}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="md" variant="outline" disabled={busy} onClick={onYes}>{busy ? 'Working…' : yes}</Button>
        <Button size="md" variant="ghost" autoFocus disabled={busy} onClick={onNo}>Keep it</Button>
      </div>
      {failed && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{failed}</p>}
    </div>
  );
}

function useRefresh(farmId: string) {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['farm', 'pump-efficiency', farmId] });
}

// ---- the tariff, as entered ----------------------------------------------------------

export function TariffList({ farmId, pumpId, tariffs, canSet, said }: { farmId: string; pumpId: string; tariffs: Tariff[]; canSet: boolean; said: (w: string) => void }) {
  const [adding, setAdding] = React.useState(false);
  return (
    <section className="space-y-1.5 text-[12px]">
      <h4 className="text-[13px] font-semibold text-[var(--fg)]">Tariff, as you entered it</h4>
      {tariffs.length === 0
        ? <p className="text-[var(--fg-muted)]">No tariff entered, so no cost is shown.</p>
        : <ul className="space-y-1.5">{tariffs.map((t) => <TariffRow key={t.id} t={t} farmId={farmId} pumpId={pumpId} canSet={canSet} said={said} />)}</ul>}
      {canSet && !adding && <Button size="md" variant="ghost" onClick={() => setAdding(true)}>{tariffs.length ? 'Add a price from a later day' : 'Enter the tariff'}</Button>}
      {canSet && adding && <TariffForm farmId={farmId} pumpId={pumpId} done={(w) => { setAdding(false); if (w) said(w); }} />}
    </section>
  );
}

function TariffRow({ t, farmId, pumpId, canSet, said }: { t: Tariff; farmId: string; pumpId: string; canSet: boolean; said: (w: string) => void }) {
  const refresh = useRefresh(farmId);
  const [asking, setAsking] = React.useState(false);
  const remove = useMutation({ mutationFn: () => apiDel(`/farm/farms/${farmId}/pump-efficiency/pumps/${pumpId}/tariffs/${t.id}`), onSuccess: () => { said(`Removed the price from ${longDay(t.effective_from)}.`); return refresh(); } });
  return (
    <li className="rounded-[var(--radius-md)] border border-[var(--border)] p-2">
      <p className="text-[13px] text-[var(--fg)]"><span className="font-medium">From {longDay(t.effective_from)}:</span> <span className="tabular-nums">{price(t.price_per_kwh)}</span></p>
      {t.bands.length > 0 && (
        <ul className="mt-0.5 space-y-0.5 text-[var(--fg-muted)]">
          {t.bands.map((b) => <li key={`${b.days}-${b.from}`} className="tabular-nums">{b.name ? `${b.name}: ` : ''}{DAYS[b.days]} {b.from} to {b.to}, {price(b.price_per_kwh)}</li>)}
          <li>Other hours: {price(t.price_per_kwh)}</li>
        </ul>
      )}
      <p className="mt-0.5 text-[var(--fg-muted)]">Where it comes from: {t.source}</p>
      {canSet && !asking && <Button size="sm" variant="ghost" className="mt-1" aria-label={`Remove the price from ${longDay(t.effective_from)}`} onClick={() => { remove.reset(); setAsking(true); }}>Remove</Button>}
      {asking && <Confirm ask="Remove this price? Costs on its days are shown only if another price covers them." yes="Yes, remove it" busy={remove.isPending}
        onYes={() => remove.mutate()} onNo={() => setAsking(false)} failed={remove.isError ? refused(remove.error, "That wasn't removed. Reload the page and try again.") : null} />}
    </li>
  );
}

interface BandDraft { name: string; days: Band['days']; from: string; to: string; price: string }

function TariffForm({ farmId, pumpId, done }: { farmId: string; pumpId: string; done: (w: string | null) => void }) {
  const refresh = useRefresh(farmId);
  const [from, setFrom] = React.useState('');
  const [base, setBase] = React.useState('');
  const [source, setSource] = React.useState('');
  const [bands, setBands] = React.useState<BandDraft[]>([]);
  const set = (i: number, part: Partial<BandDraft>) => setBands(bands.map((b, k) => (k === i ? { ...b, ...part } : b)));
  const save = useMutation({
    mutationFn: () => apiPost<{ again?: boolean; replaced?: boolean }>(`/farm/farms/${farmId}/pump-efficiency/pumps/${pumpId}/tariffs`, {
      effective_from: from, price_per_kwh: base.trim(), source,
      bands: bands.map((b) => ({ name: b.name.trim() || null, days: b.days, from: b.from, to: b.to, price_per_kwh: b.price.trim() })),
    }),
    onSuccess: async (r) => { await refresh(); done(r.again ? 'That price was already there. Nothing changed.' : r.replaced ? `Replaced the price from ${longDay(from)}.` : `Saved the price from ${longDay(from)}.`); },
  });
  return (
    <form className="mt-1 space-y-2 rounded-[var(--radius-md)] border border-[var(--border)] p-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="block text-[12px] text-[var(--fg)]">First day it applies<input className={field} type="date" required value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="block text-[12px] text-[var(--fg)]">Price per kWh, dollars<input className={field} type="text" inputMode="decimal" required placeholder="0.1420" value={base} onChange={(e) => setBase(e.target.value)} /></label>
        <label className="block text-[12px] text-[var(--fg)]">Where it comes from<input className={field} type="text" required minLength={3} maxLength={200} placeholder="For example: June bill" value={source} onChange={(e) => setSource(e.target.value)} /></label>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-[12px] text-[var(--fg)]">Time-of-use bands (optional): hours with a different price. Other hours use the price above.</legend>
        {bands.map((b, i) => (
          <div key={i} className="grid gap-2 rounded-[var(--radius-md)] bg-[var(--surface-sunken)] p-2 sm:grid-cols-5">
            <label className="block text-[12px] text-[var(--fg)]">Name<input className={field} type="text" maxLength={40} placeholder="Peak" value={b.name} onChange={(e) => set(i, { name: e.target.value })} /></label>
            <label className="block text-[12px] text-[var(--fg)]">Days
              <select className={field} value={b.days} onChange={(e) => set(i, { days: e.target.value as Band['days'] })}>
                {Object.entries(DAYS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label className="block text-[12px] text-[var(--fg)]">From
              <select className={field} value={b.from} onChange={(e) => set(i, { from: e.target.value })}>{QUARTERS.map((x) => <option key={x} value={x}>{x}</option>)}</select>
            </label>
            <label className="block text-[12px] text-[var(--fg)]">To
              <select className={field} value={b.to} onChange={(e) => set(i, { to: e.target.value })}>{[...QUARTERS.slice(1), '24:00'].map((x) => <option key={x} value={x}>{x}</option>)}</select>
            </label>
            <label className="block text-[12px] text-[var(--fg)]">Price per kWh<input className={field} type="text" inputMode="decimal" required value={b.price} onChange={(e) => set(i, { price: e.target.value })} /></label>
            <div className="sm:col-span-5"><Button size="sm" variant="ghost" type="button" onClick={() => setBands(bands.filter((_, k) => k !== i))}>Remove this band</Button></div>
          </div>
        ))}
        {bands.length < 12 && <Button size="sm" variant="outline" type="button" onClick={() => setBands([...bands, { name: '', days: 'weekdays', from: '12:00', to: '18:00', price: '' }])}>Add a time band</Button>}
      </fieldset>
      <p className="text-[12px] text-[var(--fg-muted)]">Times are this farm's clock. Holidays are priced like other days. Fixed, demand and other charges and taxes are not used.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="md" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save tariff'}</Button>
        <Button size="md" variant="ghost" type="button" onClick={() => done(null)}>Cancel</Button>
      </div>
      {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{refused(save.error, "That tariff wasn't saved. Check it and try again.")}</p>}
    </form>
  );
}

// ---- valve settings --------------------------------------------------------------------

export function SettingList({ farmId, pumpId, settings, canSet, said }: { farmId: string; pumpId: string; settings: Setting[]; canSet: boolean; said: (w: string) => void }) {
  const [adding, setAdding] = React.useState(false);
  return (
    <section className="space-y-1.5 text-[12px]">
      <h4 className="text-[13px] font-semibold text-[var(--fg)]">Valve settings</h4>
      <p className="text-[var(--fg-muted)]">Pumping is compared only with pumping at the same setting. Each one holds until the next.</p>
      {settings.length === 0
        ? <p className="text-[var(--fg-muted)]">None recorded, so a change of valve setting would look the same as a change in the pump.</p>
        : <ul className="space-y-1">{settings.map((s) => <SettingRow key={s.id} s={s} farmId={farmId} pumpId={pumpId} canSet={canSet} said={said} />)}</ul>}
      {canSet && !adding && <Button size="md" variant="ghost" onClick={() => setAdding(true)}>Record a valve setting</Button>}
      {canSet && adding && <SettingForm farmId={farmId} pumpId={pumpId} done={(w) => { setAdding(false); if (w) said(w); }} />}
    </section>
  );
}

// 'YYYY-MM-DD HH:MM' on the farm's clock → 'May 20, 2026, 07:00'.
const settingTime = (s: Setting) => {
  const wall = s.from_local ?? s.from_at.slice(0, 16).replace('T', ' ');
  return `${longDay(wall.slice(0, 10))}, ${wall.slice(11, 16)}`;
};

function SettingRow({ s, farmId, pumpId, canSet, said }: { s: Setting; farmId: string; pumpId: string; canSet: boolean; said: (w: string) => void }) {
  const refresh = useRefresh(farmId);
  const [asking, setAsking] = React.useState(false);
  const remove = useMutation({ mutationFn: () => apiDel(`/farm/farms/${farmId}/pump-efficiency/pumps/${pumpId}/settings/${s.id}`), onSuccess: () => { said('Removed the valve setting.'); return refresh(); } });
  return (
    <li className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--border)] py-1 last:border-b-0">
      <span className="text-[13px] text-[var(--fg)]"><span className="tabular-nums">From {settingTime(s)}</span>: {s.valve}{s.head_ft !== null ? <span className="tabular-nums">, head {s.head_ft} ft</span> : ''}</span>
      {canSet && !asking && <Button size="sm" variant="ghost" aria-label={`Remove the valve setting from ${settingTime(s)}`} onClick={() => { remove.reset(); setAsking(true); }}>Remove</Button>}
      {asking && <div className="w-full"><Confirm ask="Remove this valve setting?" yes="Yes, remove it" busy={remove.isPending} onYes={() => remove.mutate()} onNo={() => setAsking(false)}
        failed={remove.isError ? refused(remove.error, "That wasn't removed. Reload the page and try again.") : null} /></div>}
    </li>
  );
}

function SettingForm({ farmId, pumpId, done }: { farmId: string; pumpId: string; done: (w: string | null) => void }) {
  const refresh = useRefresh(farmId);
  const [from, setFrom] = React.useState('');
  const [valve, setValve] = React.useState('');
  const [head, setHead] = React.useState('');
  const save = useMutation({
    mutationFn: () => apiPost<{ again?: boolean }>(`/farm/farms/${farmId}/pump-efficiency/pumps/${pumpId}/settings`, {
      from, valve, ...(head.trim() ? { head_ft: Number(head) } : {}),
    }),
    onSuccess: async (r) => { await refresh(); done(r.again ? 'That setting was already recorded. Nothing changed.' : 'Recorded the valve setting.'); },
  });
  return (
    <form className="mt-1 grid gap-2 rounded-[var(--radius-md)] border border-[var(--border)] p-2 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className="block text-[12px] text-[var(--fg)]">From, on this farm's clock<input className={field} type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="block text-[12px] text-[var(--fg)]">Valve setting<input className={field} type="text" required maxLength={60} placeholder="For example: half open" value={valve} onChange={(e) => setValve(e.target.value)} /></label>
      <label className="block text-[12px] text-[var(--fg)]">Head, feet (if you know it)<input className={field} type="number" inputMode="decimal" min="0.1" step="any" value={head} onChange={(e) => setHead(e.target.value)} /></label>
      <div className="flex flex-wrap gap-2 sm:col-span-3">
        <Button size="md" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save setting'}</Button>
        <Button size="md" variant="ghost" type="button" onClick={() => done(null)}>Cancel</Button>
      </div>
      {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)] sm:col-span-3">{refused(save.error, "That setting wasn't saved. Check it and try again.")}</p>}
    </form>
  );
}
