// Water-use and heat scan: how much water the crop used and where it runs hot, zone by zone.
// The server decides and words every figure (api/v1/farm/features/scan-thermal); this only
// shows it. A figure our science team has not qualified arrives with no number and is
// shown as "Not yet qualified". Nothing here starts, stops or changes watering.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Flame } from 'lucide-react';
import { ApiError, apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ShowAllZones, byNeed, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import type { FeatureUi } from '../registry';

interface Item {
  measurement: string; title: string; state: 'shown' | 'not_qualified'; words: string; label?: string;
  support: string; observedAt: string | null; ageDays: number | null; sensor: string | null; resolution_m: number | null;
  origin: string | null; review?: boolean; stale?: string;
}
interface Zone {
  zone_id: string; zone_name: string; state: 'shown' | 'not_qualified' | 'unavailable';
  label?: string; note?: string; review: boolean; items: Item[]; alternatives: string[]; nextCheck: string | null;
}
interface Page { caveat: string; source: { available: boolean; note: string | null }; demo: boolean; zones: Zone[] }

const ORIGIN: Record<string, string> = { public_reference: 'Public research example', simulated: 'Simulated example' };
const SENSOR: Record<string, string> = { 'landsat-8-tirs': 'Landsat 8 thermal', 'landsat-9-tirs2': 'Landsat 9 thermal', ecostress: 'ECOSTRESS' };
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const age = (d: number | null) => (d == null ? '' : d <= 0 ? ' (today)' : d === 1 ? ' (1 day ago)' : ` (${d} days ago)`);
const feet = (m: number) => `${(Math.round((m * 3.281) / 10) * 10).toLocaleString('en-US')} ft`;
const sensorName = (s: string) => (Object.hasOwn(SENSOR, s) ? SENSOR[s] : s);
// "As of Dec 20, 2026 (3 days ago). Landsat 9 thermal, pixels about 330 ft across. Checked by …"
const smallPrint = (i: Item) => [
  `As of ${day(i.observedAt!)}${age(i.ageDays)}.`,
  i.stale ?? '',
  [i.sensor && sensorName(i.sensor), i.resolution_m && `pixels about ${feet(i.resolution_m)} across`].filter(Boolean).join(', ') + (i.sensor || i.resolution_m ? '.' : ''),
  i.state === 'shown' ? i.support : '',
].filter(Boolean).join(' ');
const STATUS = (z: Zone) => (z.state === 'unavailable' ? 'No reading yet' : z.state === 'not_qualified' ? 'Not yet qualified' : z.review ? '▲ Worth a look (provisional mark)' : 'Checked readings');

function ThermalScanPanel({ farmId }: { farmId: string }) {
  const q = useQuery({
    queryKey: ['farm', 'scan-thermal', farmId],
    queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/scan-thermal`),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const order = (z: Zone) => [z.state === 'shown' ? (z.review ? 0 : 1) : z.state === 'not_qualified' ? 2 : 3];
  const top = useZoneLimit(React.useMemo(() => byNeed(q.data?.zones ?? [], order, (z) => z.zone_name), [q.data]));
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>The water-use and heat scan is not available for this farm yet.</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn&rsquo;t load the water-use and heat scan. Reload the page to try again.</p>;
  const { zones, source, caveat } = q.data;
  if (zones.length === 0) return <EmptyNote>Draw a zone first. Water use and heat are shown zone by zone.</EmptyNote>;
  const anything = zones.some((z) => z.state !== 'unavailable');
  return (
    <div className="space-y-3 text-[13px]">
      {!source.available && <p className="text-[var(--fg)]">{source.note}</p>}
      {source.available && !anything && (
        <p>No zone has a reading yet. A missing reading is not an all-clear: nothing has been measured.</p>
      )}
      {anything && (
        <div>
          <ul id={top.listId}>{top.shown.map((z) => <Row key={z.zone_id} z={z} />)}</ul>
          <ShowAllZones limit={top} order="those worth a look first" />
        </div>
      )}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">{caveat}</p>
    </div>
  );
}

function ItemLine({ i }: { i: Item }) {
  const origin = i.origin && Object.hasOwn(ORIGIN, i.origin) ? ORIGIN[i.origin] : null;
  return (
    <li className="mt-1.5">
      <p><span className="font-medium">{i.title}:</span> {i.state === 'not_qualified' ? <span className="text-[var(--fg-muted)]">{i.label}. {i.words}</span> : <span className="tabular-nums">{i.words}</span>}</p>
      {origin && <p className="text-[12px] font-medium">{origin}: not this farm&rsquo;s own record.</p>}
      {i.observedAt && <p className="text-[12px] text-[var(--fg-muted)]">{smallPrint(i)}</p>}
    </li>
  );
}

function Row({ z }: { z: Zone }) {
  return (
    <li className="break-words border-b border-[var(--border)] py-3 first:pt-0 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-[14px] font-medium text-[var(--fg)]">{z.zone_name}</span>
        <span className="text-[12px] text-[var(--fg-muted)]">{STATUS(z)}</span>
      </div>
      {z.state === 'unavailable' ? (
        <p className="mt-1 text-[var(--fg-muted)]">{z.note}</p>
      ) : (
        <>
          <ul>{z.items.map((i) => <ItemLine key={i.measurement} i={i} />)}</ul>
          {z.nextCheck && <p className="mt-1.5"><span className="font-medium">Next check:</span> {z.nextCheck}</p>}
          {z.alternatives.length > 0 && (
            <details className="mt-1 text-[12px] text-[var(--fg-muted)]">
              <summary className="cursor-pointer">What else could explain it</summary>
              <ul className="mt-1 list-disc pl-5">{z.alternatives.map((a) => <li key={a}>{a}</li>)}</ul>
            </details>
          )}
        </>
      )}
    </li>
  );
}

const ui: FeatureUi = {
  name: 'scan-thermal',
  farmPanels: [{ id: 'scan-thermal', tab: 'water', order: 320, title: 'Water use and heat', icon: Flame, capability: 'scan.thermal', reading: true, Panel: ThermalScanPanel }],
};
export default ui;
