// WaterIQ: what the meters delivered to each zone in a period, beside rain and soil probes
// (api/v1/farm/features/water-iq). Litres come from the server as measured; this page shows
// gallons and inches. Applied inches only where someone has checked the wetted area.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Droplets } from 'lucide-react';
import { ApiError, apiDel, apiGet, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import { ShowAllZones, useEditing, useMarkEditing, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import type { FeatureUi } from '../registry';

interface Part { state: 'shown' | 'unavailable'; reason?: string; detail?: string; observation?: string; nextCheck?: string | null; observedAt?: string | null }
interface Delivered extends Part { litres?: number | null; at_least_litres?: number | null; unknown_intervals?: number; days?: { day: string; litres: number | null; at_least_litres: number | null }[] }
interface Rain extends Part { mm?: number | null; at_least_mm?: number | null }
interface Applied extends Part { mm?: number }
interface Probe { label: string; depth_cm: number; readings: number; failed: number; latest: { theta: number; at: string } | null; low: number | null; high: number | null }
interface Zone {
  zone_id: string; name: string; delivered: Delivered; rain: Rain; applied: Applied; probes: Probe[];
  wetted_area: { acres: number; method: string; verified_at: string } | null; origins?: string[];
}
interface Page { consent: boolean; state?: string; reason?: string; period: { from: string; to: string }; zones: Zone[] }

const L_PER_GAL = 3.785411784;
const gal = (l: number) => Math.round(l / L_PER_GAL).toLocaleString('en-US');
const inch = (mm: number) => `${(Math.round((mm / 25.4) * 100) / 100).toLocaleString('en-US')} in`;
const depth = (cm: number) => `${Math.round((cm / 2.54) * 10) / 10} in`;
const pct = (theta: number) => `${(Math.round(theta * 1000) / 10).toLocaleString('en-US')}%`;
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const WHY: Record<string, string> = {
  no_consent: 'This farm has not given its data agreement.',
  no_instrument: 'No record from an instrument here. Bring one in under meter and probe records.',
  no_data: 'No usable reading in this period.',
};
const why = (p: Part) => (p.detail === 'no_verified_wetted_area' ? 'Add a checked wetted area to see applied inches.'
  : p.detail === 'delivery_unknown' ? 'Not known, because the delivery is not known.'
  : WHY[p.reason ?? ''] ?? 'Not available.');
const ORIGIN: Record<string, string> = { public_reference: 'Public research data, shown as an example.', simulated: 'Simulated example, not a real farm.' };
const field = 'mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]';

function WaterPanel({ farmId }: { farmId: string }) {
  const [range, setRange] = React.useState<{ from: string; to: string } | null>(null);
  const qs = range ? `?from=${range.from}&to=${range.to}` : '';
  const q = useQuery({ queryKey: ['farm', 'water-iq', farmId, qs], queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/water-iq${qs}`) });
  const manages = useHasRole('farm:onboard');
  const usable = useCapability('water-iq').usable;
  const canSet = manages && usable;
  // No attention signal in this list (a delivered amount is not good or bad), so the server's order is kept.
  // A zone whose wetted area is being changed stays shown when the list is cut short.
  const { editing, mark } = useEditing();
  const top = useZoneLimit(q.data?.zones ?? [], undefined, { key: (z) => z.zone_id, editing });

  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the water records. Reload the page to try again.</p>;
  const p = q.data;
  if (!p.consent) return <EmptyNote>This farm has not given its data agreement, so its meter and probe records are not used.</EmptyNote>;
  return (
    <div className="space-y-4">
      <Period period={p.period} onChange={setRange} />
      {p.zones.length === 0 ? <EmptyNote>Draw a zone first. Water is shown zone by zone.</EmptyNote> : (
        <div>
          <ul id={top.listId} className="space-y-4">{top.shown.map((z) => <ZoneWater key={z.zone_id} z={z} farmId={farmId} canSet={canSet} mark={mark} />)}</ul>
          <ShowAllZones limit={top} />
        </div>
      )}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">A meter shows what passed it, not where the water went. A failed reading leaves a total unknown; it is never counted as zero. This does not say whether water was lost, wasted or enough for the crop.</p>
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(p.zones.flatMap((z) => z.origins ?? []))} />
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
      <p className="w-full text-[12px] text-[var(--fg-muted)]">Showing {day(period.from)} to {day(period.to)}, on the farm's own days. Up to a year at a time.</p>
    </form>
  );
}

type Mark = (id: string, on: boolean) => void;

function ZoneWater({ z, farmId, canSet, mark }: { z: Zone; farmId: string; canSet: boolean; mark: Mark }) {
  const d = z.delivered;
  return (
    <li className="space-y-2 border-b border-[var(--border)] pb-4 last:border-b-0 last:pb-0">
      <h3 className="text-[13px] font-semibold text-[var(--fg)]">{z.name}</h3>
      {(z.origins ?? []).filter((o) => Object.hasOwn(ORIGIN, o)).map((o) => <p key={o} className="text-[12px] font-medium text-[var(--fg)]">{ORIGIN[o]}</p>)}
      <dl className="grid gap-2 text-[13px] sm:grid-cols-3">
        <div><dt className="text-[12px] text-[var(--fg-muted)]">Meter delivered</dt><dd className="tabular-nums text-[var(--fg)]">
          {d.state !== 'shown' ? why(d) : d.litres !== null && d.litres !== undefined ? `${gal(d.litres)} gallons`
            : `Not known. At least ${gal(d.at_least_litres ?? 0)} gallons; ${d.unknown_intervals} interval${d.unknown_intervals === 1 ? '' : 's'} could not be read.`}
        </dd></div>
        <div><dt className="text-[12px] text-[var(--fg-muted)]">Rain</dt><dd className="tabular-nums text-[var(--fg)]">
          {z.rain.state !== 'shown' ? why(z.rain) : z.rain.mm !== null && z.rain.mm !== undefined ? inch(z.rain.mm) : `Not known; a reading failed. At least ${inch(z.rain.at_least_mm ?? 0)}.`}
        </dd></div>
        <div><dt className="text-[12px] text-[var(--fg-muted)]">Applied, over the wetted area</dt><dd className="tabular-nums text-[var(--fg)]">
          {z.applied.state === 'shown' && z.applied.mm !== undefined ? `${inch(z.applied.mm)} on average` : why(z.applied)}
        </dd></div>
      </dl>
      {d.state === 'shown' && d.nextCheck && <p className="text-[12px] text-[var(--fg)]"><strong className="font-semibold">Next check:</strong> {d.nextCheck}</p>}
      {d.state === 'shown' && (d.days ?? []).some((x) => x.litres !== 0) && (
        <details className="text-[12px]"><summary className="cursor-pointer text-[var(--fg)]">Day by day</summary>
          <ul className="mt-1 space-y-0.5 pl-4 tabular-nums text-[var(--fg-muted)]">
            {(d.days ?? []).filter((x) => x.litres !== 0).map((x) => <li key={x.day}>{day(x.day)}: {x.litres === null ? `not known, at least ${gal(x.at_least_litres ?? 0)} gallons` : `${gal(x.litres)} gallons`}</li>)}
          </ul>
        </details>
      )}
      {z.probes.length > 0 && (
        <div className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)]">
          <table className="w-full min-w-[420px] text-left text-[13px]">
            <caption className="sr-only">Soil probes in {z.name}</caption>
            <thead className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]"><tr>
              <th className="px-2 py-1.5 font-medium">Probe</th><th className="px-2 py-1.5 font-medium">Depth</th>
              <th className="px-2 py-1.5 text-right font-medium">Newest</th><th className="px-2 py-1.5 text-right font-medium">Low – high</th>
            </tr></thead>
            <tbody>{z.probes.map((p) => (
              <tr key={p.label} className="border-t border-[var(--border)] tabular-nums">
                <td className="px-2 py-1.5">{p.label}{p.failed > 0 && <span className="block text-[12px] text-[var(--fg-muted)]">{p.failed} failed readings</span>}</td>
                <td className="px-2 py-1.5">{depth(p.depth_cm)}</td>
                <td className="px-2 py-1.5 text-right">{p.latest ? pct(p.latest.theta) : 'No good reading'}</td>
                <td className="px-2 py-1.5 text-right">{p.low !== null && p.high !== null ? `${pct(p.low)} – ${pct(p.high)}` : 'None'}</td>
              </tr>
            ))}</tbody>
          </table>
          <p className="px-2 py-1 text-[12px] text-[var(--fg-muted)]">Soil water as a percent of soil volume.</p>
        </div>
      )}
      <Wetted z={z} farmId={farmId} canSet={canSet} mark={mark} />
    </li>
  );
}

const REFUSED: Record<string, string> = {
  invalid_area: 'Give the area in acres, more than zero.', larger_than_zone: 'That is larger than the zone itself.',
  invalid_method: 'Say in a few words how the area was checked.', feature_not_available: 'This is paused, so nothing can be changed.',
};

function Wetted({ z, farmId, canSet, mark }: { z: Zone; farmId: string; canSet: boolean; mark: Mark }) {
  const qc = useQueryClient();
  const [editing, setEditing] = React.useState(false);
  const [acres, setAcres] = React.useState(z.wetted_area ? String(z.wetted_area.acres) : '');
  const [method, setMethod] = React.useState(z.wetted_area?.method ?? '');
  const [said, setSaid] = React.useState('');
  const url = `/farm/farms/${farmId}/water-iq/zones/${z.zone_id}/wetted-area`;
  const done = (w: string) => { setSaid(w); setEditing(false); return qc.invalidateQueries({ queryKey: ['farm', 'water-iq', farmId] }); };
  const save = useMutation({ mutationFn: () => apiPut(url, { area_acres: Number(acres), method }), onSuccess: () => done('Saved the checked wetted area.') });
  const clear = useMutation({ mutationFn: () => apiDel(url), onSuccess: () => done('Took the wetted area away.') });
  useMarkEditing(mark, z.zone_id, editing || save.isPending || clear.isPending);
  return (
    <div className="text-[12px]">
      {z.wetted_area
        ? <p className="text-[var(--fg-muted)]">Wetted area checked: {z.wetted_area.acres} acres ({z.wetted_area.method}).</p>
        : <p className="text-[var(--fg-muted)]">No checked wetted area for this zone.</p>}
      <p role="status" className={said ? 'text-[var(--fg)]' : 'sr-only'}>{said}</p>
      {canSet && !editing && <Button size="md" variant="ghost" className="mt-1" onClick={() => { save.reset(); setEditing(true); }}>{z.wetted_area ? 'Change wetted area' : 'Add checked wetted area'}</Button>}
      {canSet && editing && (
        <form className="mt-2 grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <label className="block text-[12px] text-[var(--fg)]">Wetted area, acres
            <input className={field} type="number" inputMode="decimal" min="0.001" step="any" required value={acres} onChange={(e) => setAcres(e.target.value)} />
          </label>
          <label className="block text-[12px] text-[var(--fg)]">How it was checked
            <input className={field} type="text" required minLength={3} maxLength={200} placeholder="For example: walked the wet edge after watering" value={method} onChange={(e) => setMethod(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button size="md" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save wetted area'}</Button>
            {z.wetted_area && <Button size="md" variant="outline" type="button" disabled={clear.isPending} onClick={() => clear.mutate()}>Take it away</Button>}
            <Button size="md" variant="ghost" type="button" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
          {(save.isError || clear.isError) && (
            <p role="alert" className="text-[12px] text-[var(--risk-high)] sm:col-span-2">
              {(save.error instanceof ApiError && Object.hasOwn(REFUSED, save.error.message) ? REFUSED[save.error.message] : null) ?? "That didn't save. Check the area and try again."}
            </p>
          )}
        </form>
      )}
    </div>
  );
}

const ui: FeatureUi = {
  name: 'water-iq',
  farmPanels: [{ id: 'water-iq', tab: 'water', order: 310, title: 'Metered water', icon: Droplets, capability: 'water-iq', reading: true, wide: true, Panel: WaterPanel }],
};
export default ui;
