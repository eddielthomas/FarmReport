// One pump: what its meters recorded, electricity per acre-foot, the cost worked out line by
// line, the rise check with what else could explain it, and (for managers) its set-up.
import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiDel, apiPut } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { Confirm, MeterChoice, SettingList, TariffList, field } from './Forms';
import {
  type Cost, type Page, type Pump, type Totals, type Trend, type Week, ORIGIN, M3_PER_AF,
  acreFeet, gallons, kwh, money, moneyRange, perAf, price, refused, shortDay, why,
} from './words';

export function PumpCard({ pump, page, farmId, canSet, said }: { pump: Pump; page: Page; farmId: string; canSet: boolean; said: (w: string) => void }) {
  const shown = pump.state === 'shown';
  return (
    <li className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border)] p-3">
      <div>
        <h3 className="text-[14px] font-semibold text-[var(--fg)]">{pump.name}</h3>
        {pump.links && (
          <p className="text-[12px] text-[var(--fg-muted)]">
            Electricity: {pump.links.energy_meter.label}{pump.links.energy_meter.found ? '' : ' (not found)'}.
            {' '}Water: {pump.links.water_meters.map((w) => `${w.label}${w.zone_name ? ` in ${w.zone_name}` : ''}${w.found ? '' : ' (not found)'}`).join(', ')}.
          </p>
        )}
        {(pump.origins ?? []).filter((o) => Object.hasOwn(ORIGIN, o)).map((o) => <p key={o} className="text-[12px] font-medium text-[var(--fg)]">{ORIGIN[o]}</p>)}
      </div>
      {!shown ? <p className="text-[13px] text-[var(--fg)]">{why(pump)}</p> : (
        <>
          <Figures t={pump.totals!} c={pump.cost!} />
          <TrendNote t={pump.trend!} />
          {pump.cost?.state === 'shown' && pump.totals?.m3 != null && <CostWorking c={pump.cost} m3={pump.totals.m3} />}
          {(pump.weeks ?? []).length > 1 && <Weeks weeks={pump.weeks!} />}
        </>
      )}
      {pump.tariffs && <TariffList farmId={farmId} pumpId={pump.id} tariffs={pump.tariffs} canSet={canSet} said={said} />}
      {pump.settings && <SettingList farmId={farmId} pumpId={pump.id} settings={pump.settings} canSet={canSet} said={said} />}
      {canSet && pump.links && <Manage pump={pump} page={page} farmId={farmId} said={said} />}
    </li>
  );
}

function Figures({ t, c }: { t: Totals; c: Cost }) {
  const known = t.state === 'shown' && t.kwh != null && t.m3 != null;
  const cell = (label: string, value: React.ReactNode) => (
    <div><dt className="text-[12px] text-[var(--fg-muted)]">{label}</dt><dd className="tabular-nums text-[13px] text-[var(--fg)]">{value}</dd></div>
  );
  if (t.state !== 'shown') return <p className="text-[13px] text-[var(--fg)]">{why(t)}</p>;
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {cell('Water pumped', t.m3 != null ? <>{acreFeet(t.m3)}<span className="block text-[12px] text-[var(--fg-muted)]">{gallons(t.m3)}</span></> : `Not known. At least ${acreFeet(t.at_least_m3 ?? 0)}.`)}
        {cell('Electricity used', t.kwh != null ? kwh(t.kwh) : `Not known. At least ${kwh(t.at_least_kwh ?? 0)}.`)}
        {cell('Electricity per acre-foot', known && t.kwh_per_m3 != null ? perAf(t.kwh_per_m3) : known ? 'No water pumped' : 'Not known')}
        {cell('Electricity cost', c.state === 'shown' && c.low != null && c.high != null
          ? <>{moneyRange(c.low, c.high)}{c.per_m3_low != null && c.per_m3_high != null && <span className="block text-[12px] text-[var(--fg-muted)]">{moneyRange(c.per_m3_low * M3_PER_AF, c.per_m3_high * M3_PER_AF)} per acre-foot</span>}</>
          : why(c))}
      </dl>
      {!known && <p className="text-[12px] text-[var(--fg)]">{t.observation}</p>}
      {known && (t.kwh_idle ?? 0) > 0 && <p className="text-[12px] text-[var(--fg-muted)]">{kwh(t.kwh_idle!)} of it was used while no water was flowing. It is in the cost, not in the electricity per acre-foot.</p>}
      {(t.water_without_power?.periods ?? 0) > 0 && <p className="text-[12px] text-[var(--fg)]">The water meter recorded {gallons(t.water_without_power!.m3)} at times the electricity meter recorded none. Check the two meters belong to the same pump.</p>}
      {t.nextCheck && <p className="text-[12px] text-[var(--fg)]"><strong className="font-semibold">Next check:</strong> {t.nextCheck}</p>}
    </div>
  );
}

function TrendNote({ t }: { t: Trend }) {
  if (t.state !== 'shown') {
    return <div className="text-[12px]"><p className="font-semibold text-[var(--fg)]">Is it using more for the same water?</p><p className="text-[var(--fg-muted)]">{why(t)}</p></div>;
  }
  const s = t.support!;
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  return (
    <div className={`space-y-1 rounded-[var(--radius-md)] p-2 text-[12px] ${t.flagged ? 'border border-[var(--risk-high)]' : 'bg-[var(--surface-sunken)]'}`}>
      <p className="text-[13px] font-semibold text-[var(--fg)]">{t.flagged ? 'Using more electricity for the same water' : t.direction === 'fell' ? 'Using less electricity for the same water' : 'About the same electricity for the same water'}</p>
      <p className="text-[var(--fg)]">{t.observation}</p>
      {t.inference && <p className="text-[var(--fg)]">{t.inference} This does not say why.</p>}
      {t.nextCheck && <p className="text-[var(--fg)]"><strong className="font-semibold">Next check:</strong> {t.nextCheck}</p>}
      <details>
        <summary className="cursor-pointer text-[var(--fg)]">What else could explain it, and how it was compared</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[var(--fg-muted)]">{(t.alternatives ?? []).map((a) => <li key={a}>{a}</li>)}</ul>
        <p className="mt-1 text-[var(--fg-muted)]">
          Compared {s.compared_periods} steady reading periods over {s.compared_days} days from {shortDay(t.window!.recent_from)} to {shortDay(t.window!.recent_to)} with {s.baseline_periods} earlier ones over {s.baseline_days} days
          at a flow within {pct(s.thresholds.flow_within)}{s.baseline_restarted_after_reset ? `, after the meter went down on ${shortDay(s.baseline_restarted_after_reset)}` : ''}.
          A change of {pct(s.thresholds.rise)} or more is pointed out. These are provisional settings, not fitted to any pump.
        </p>
      </details>
    </div>
  );
}

// kWh to two decimals here, so a reader's own kWh × price comes to the cent shown.
const kwh2 = (v: number) => `${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kWh`;

function CostWorking({ c, m3 }: { c: Cost; m3: number }) {
  const af = m3 / M3_PER_AF;
  return (
    <details className="text-[12px]">
      <summary className="cursor-pointer text-[var(--fg)]">How the cost was worked out</summary>
      <ul className="mt-1 space-y-0.5 pl-4 tabular-nums text-[var(--fg-muted)]">
        {(c.lines ?? []).map((l) => <li key={`${l.effective_from}-${l.label}`}>{kwh2(l.kwh)} × {price(l.price_text)} ({l.label}, from {shortDay(l.effective_from)}) = {money(l.cost)}</li>)}
        {c.crossing && <li>{kwh2(c.crossing.kwh)} in {c.crossing.periods} reading period{c.crossing.periods === 1 ? '' : 's'} that ran across more than one price ({c.crossing.prices.map((x) => price(x.price_text)).join(', ')}): between {money(c.crossing.low)} and {money(c.crossing.high)}. How those kWh split is not known, so no share is guessed.</li>}
        <li className="text-[var(--fg)]">Total: {moneyRange(c.low!, c.high!)}</li>
        {af > 0 && <li>{moneyRange(c.low!, c.high!)} ÷ {af.toLocaleString('en-US', { maximumFractionDigits: 3 })} acre-feet = {moneyRange(c.low! / af, c.high! / af)} per acre-foot</li>}
      </ul>
      <p className="mt-1 text-[var(--fg-muted)]">From the tariff as you entered it: energy charges only. It includes electricity used while no water flowed.</p>
    </details>
  );
}

function Weeks({ weeks }: { weeks: Week[] }) {
  return (
    <details className="text-[12px]">
      <summary className="cursor-pointer text-[var(--fg)]">Week by week</summary>
      <div className="mt-1 overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)]">
        <table className="w-full min-w-[460px] text-left text-[12px] tabular-nums">
          <caption className="sr-only">Each week's water, electricity and cost</caption>
          <thead className="bg-[var(--surface-sunken)] text-[var(--fg-muted)]"><tr>
            <th className="px-2 py-1.5 font-medium">Days</th><th className="px-2 py-1.5 text-right font-medium">Water</th>
            <th className="px-2 py-1.5 text-right font-medium">Electricity</th><th className="px-2 py-1.5 text-right font-medium">kWh per acre-foot</th>
            <th className="px-2 py-1.5 text-right font-medium">Cost</th>
          </tr></thead>
          <tbody>{weeks.map((w) => (
            <tr key={w.from} className="border-t border-[var(--border)]">
              <td className="px-2 py-1.5">{shortDay(w.from)}{w.to !== w.from ? ` to ${shortDay(w.to)}` : ''}</td>
              <td className="px-2 py-1.5 text-right">{w.m3 != null ? acreFeet(w.m3) : w.periods ? 'Not known' : 'No readings'}</td>
              <td className="px-2 py-1.5 text-right">{w.kwh != null ? kwh(w.kwh) : w.periods ? 'Not known' : 'No readings'}</td>
              <td className="px-2 py-1.5 text-right">{w.kwh_per_m3 != null ? Math.round(w.kwh_per_m3 * M3_PER_AF).toLocaleString('en-US') : '—'}</td>
              <td className="px-2 py-1.5 text-right">{w.cost ? moneyRange(w.cost.low, w.cost.high) : w.cost_detail === 'no_tariff' ? 'No tariff' : w.periods ? 'Not known' : '—'}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </details>
  );
}

function Manage({ pump, page, farmId, said }: { pump: Pump; page: Page; farmId: string; said: (w: string) => void }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['farm', 'pump-efficiency', farmId] });
  const [editing, setEditing] = React.useState(false);
  const [asking, setAsking] = React.useState(false);
  const [name, setName] = React.useState(pump.name);
  const [energy, setEnergy] = React.useState(pump.energy_meter ?? '');
  const [waters, setWaters] = React.useState<string[]>(pump.water_meters ?? []);
  const mine = (m: { pump: string | null }) => !m.pump || m.pump === pump.name;
  const url = `/farm/farms/${farmId}/pump-efficiency/pumps/${pump.id}`;
  const save = useMutation({
    mutationFn: () => apiPut<{ changed: string[] }>(url, { name, energy_meter: energy, water_meters: waters }),
    onSuccess: (r) => { said(r.changed.length ? `Saved ${name}.` : 'Nothing was changed.'); setEditing(false); return refresh(); },
  });
  const remove = useMutation({ mutationFn: () => apiDel(url), onSuccess: () => { said(`Removed ${pump.name}, with its tariff and valve settings. Its meter records stay.`); return refresh(); } });
  return (
    <div className="border-t border-[var(--border)] pt-2">
      {!editing && !asking && (
        <div className="flex flex-wrap gap-2">
          <Button size="md" variant="ghost" onClick={() => { save.reset(); setEditing(true); }}>Change name or meters</Button>
          <Button size="md" variant="ghost" onClick={() => { remove.reset(); setAsking(true); }}>Remove pump</Button>
        </div>
      )}
      {asking && <Confirm ask={`Remove ${pump.name}? Its tariff and valve settings go with it. The meter records stay under meter and probe records.`} yes="Yes, remove it" busy={remove.isPending}
        onYes={() => remove.mutate()} onNo={() => setAsking(false)} failed={remove.isError ? refused(remove.error, "That wasn't removed. Reload the page and try again.") : null} />}
      {editing && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <label className="block text-[12px] text-[var(--fg)]">Pump name<input className={field} type="text" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <MeterChoice meters={{ energy: page.meters.energy.filter(mine), water: page.meters.water.filter(mine) }} energy={energy} waters={waters} setEnergy={setEnergy} setWaters={setWaters} />
          <div className="flex flex-wrap gap-2">
            <Button size="md" type="submit" disabled={save.isPending || !energy || !waters.length}>{save.isPending ? 'Saving…' : 'Save'}</Button>
            <Button size="md" variant="ghost" type="button" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
          {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{refused(save.error, "That wasn't saved. Check it and try again.")}</p>}
        </form>
      )}
    </div>
  );
}
