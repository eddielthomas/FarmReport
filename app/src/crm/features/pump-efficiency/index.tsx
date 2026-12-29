// Pump efficiency: for each pump, the electricity its meter recorded per acre-foot of water
// its water meters recorded, what that cost at the tariff the customer entered, and a note
// when it uses more for the same water (api/v1/farm/features/pump-efficiency). The server
// works everything out and keeps m³ and kWh; this page shows US units. Nothing here acts on
// a pump or valve.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Zap } from 'lucide-react';
import { apiGet, apiPost } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import type { FeatureUi } from '../registry';
import { PumpCard } from './PumpCard';
import { MeterChoice, field } from './Forms';
import { type Page, refused, shortDay } from './words';

function PumpPanel({ farmId }: { farmId: string }) {
  const [range, setRange] = React.useState<{ from: string; to: string } | null>(null);
  const qs = range ? `?from=${range.from}&to=${range.to}` : '';
  const q = useQuery({ queryKey: ['farm', 'pump-efficiency', farmId, qs], queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/pump-efficiency${qs}`) });
  const usable = useCapability('pump-efficiency').usable;
  const canSet = useHasRole('farm:onboard') && usable;
  const [said, setSaid] = React.useState('');

  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the pumps. Reload the page to try again.</p>;
  const p = q.data;
  if (!p.consent) {
    return (
      <div className="space-y-2">
        <EmptyNote>This farm has not given its data agreement, so its electricity and water meter records are not used. An account owner can give it in the data agreement panel.</EmptyNote>
        {p.pumps.length > 0 && <p className="text-[12px] text-[var(--fg-muted)]">Pumps set up here: {p.pumps.map((x) => x.name).join(', ')}.</p>}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <Period period={p.period} onChange={setRange} />
      <p role="status" className={said ? 'text-[13px] text-[var(--fg)]' : 'sr-only'}>{said}</p>
      {p.pumps.length === 0 ? (
        <EmptyNote>{canSet
          ? 'No pumps yet. Add a pump below and link its electricity meter and the water meter that measures what it pumps.'
          : 'No pumps yet. An owner or manager of this account can add one.'}</EmptyNote>
      ) : (
        <ul className="space-y-5">{p.pumps.map((x) => <PumpCard key={x.id} pump={x} page={p} farmId={farmId} canSet={canSet} said={setSaid} />)}</ul>
      )}
      {!usable && <p className="text-[12px] text-[var(--fg-muted)]">This is paused. What is here stays readable, and nothing can be added or changed.</p>}
      {canSet && <AddPump farmId={farmId} page={p} said={setSaid} />}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">
        Worked out from your electricity and water meter records, matched where both read at the same time. Costs are energy charges only, from the tariff as you entered it:
        fixed, demand and other charges and taxes are not included. A gap, reset or rollover leaves a figure unknown; it is never counted as zero.
        A rise is compared only at a similar flow and the same valve setting, against the pump's own earlier weeks, with provisional settings. It does not say why, and nothing here changes a pump or valve.
      </p>
    </div>
  );
}

function Period({ period, onChange }: { period: Page['period']; onChange: (p: { from: string; to: string }) => void }) {
  const [from, setFrom] = React.useState(period.from);
  const [to, setTo] = React.useState(period.to);
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (from && to && from <= to) onChange({ from, to }); }}>
      <label className="block text-[12px] text-[var(--fg)]">From<input className={field} type="date" required value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="block text-[12px] text-[var(--fg)]">To<input className={field} type="date" required value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
      <Button size="md" variant="outline" type="submit">Show these days</Button>
      <p className="w-full text-[12px] text-[var(--fg-muted)]">Showing {shortDay(period.from)} to {shortDay(period.to)}, on the farm's own days. Up to a year at a time. The rise check looks at the last 14 of them.</p>
    </form>
  );
}

function AddPump({ farmId, page, said }: { farmId: string; page: Page; said: (w: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState('');
  const [energy, setEnergy] = React.useState('');
  const [waters, setWaters] = React.useState<string[]>([]);
  const free = { energy: page.meters.energy.filter((m) => !m.pump), water: page.meters.water.filter((m) => !m.pump) };
  const add = useMutation({
    mutationFn: () => apiPost<{ again?: boolean }>(`/farm/farms/${farmId}/pump-efficiency/pumps`, { name, energy_meter: energy, water_meters: waters }),
    onSuccess: (r) => { said(r.again ? 'That pump is already set up. Nothing changed.' : `Added ${name}.`); setOpen(false); setName(''); setEnergy(''); setWaters([]); return qc.invalidateQueries({ queryKey: ['farm', 'pump-efficiency', farmId] }); },
  });
  if (!open) {
    return (
      <div className="border-t border-[var(--border)] pt-4">
        <Button size="md" variant="outline" onClick={() => { add.reset(); setOpen(true); }}>Add a pump</Button>
        {free.energy.length === 0 && (
          <p className="mt-1 text-[12px] text-[var(--fg-muted)]">
            {page.meters.energy.length
              ? 'Every electricity meter here is already linked to a pump. To add another pump, first bring in its electricity meter\'s records under meter and probe records.'
              : 'To add one, first bring in your electricity meter\'s records under meter and probe records, as energy_total or energy_interval in kWh.'}
          </p>
        )}
      </div>
    );
  }
  return (
    <form className="space-y-3 border-t border-[var(--border)] pt-4" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
      <h3 className="text-[13px] font-semibold text-[var(--fg)]">Add a pump</h3>
      <label className="block text-[12px] text-[var(--fg)]">Pump name
        <input className={field} type="text" required maxLength={60} placeholder="For example: North well" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <MeterChoice meters={free} energy={energy} waters={waters} setEnergy={setEnergy} setWaters={setWaters} />
      <div className="flex flex-wrap gap-2">
        <Button size="md" type="submit" disabled={add.isPending || !name.trim() || !energy || !waters.length}>{add.isPending ? 'Adding…' : 'Add pump'}</Button>
        <Button size="md" variant="ghost" type="button" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
      {add.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{refused(add.error, "That pump wasn't added. Check it and try again.")}</p>}
    </form>
  );
}

const ui: FeatureUi = {
  name: 'pump-efficiency',
  farmPanels: [{ id: 'pump-efficiency', tab: 'water', order: 320, title: 'Pump efficiency', icon: Zap, capability: 'pump-efficiency', reading: true, wide: true, Panel: PumpPanel }],
};
export default ui;
