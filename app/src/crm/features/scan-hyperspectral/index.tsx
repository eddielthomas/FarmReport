// Leaf and soil chemistry screen: hints of soil minerals and leaf nitrogen, as a prompt to
// test. The server sends no chemistry number at all (api/v1/farm/features/scan-hyperspectral):
// only whether a zone may be higher or lower than the rest of the farm, and the lab test that
// would confirm it. Hints our science team has not qualified arrive as "Not yet qualified".
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import { ApiError, apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ShowAllZones, byNeed, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import type { FeatureUi } from '../registry';

interface Item {
  measurement: string; title: string; state: 'shown' | 'not_qualified'; words: string; label?: string; test: string;
  hint?: 'higher' | 'lower' | 'no_clear_difference'; support: string; observedAt: string | null; ageDays: number | null;
  sensor: string | null; resolution_m: number | null; origin: string | null;
}
interface Zone { zone_id: string; zone_name: string; state: 'shown' | 'not_qualified' | 'unavailable'; label?: string; note?: string; items: Item[] }
interface Page { caveat: string; tests: string[]; source: { available: boolean; note: string | null }; zones: Zone[] }

const ORIGIN: Record<string, string> = { public_reference: 'Public research example', simulated: 'Simulated example' };
const SENSOR: Record<string, string> = { 'enmap-hsi': 'EnMAP', prisma: 'PRISMA', emit: 'EMIT' };
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const age = (d: number | null) => (d == null ? '' : d <= 0 ? ' (today)' : d === 1 ? ' (1 day ago)' : ` (${d} days ago)`);
const feet = (m: number) => `${(Math.round((m * 3.281) / 10) * 10).toLocaleString('en-US')} ft`;
const stands = (z: Zone) => z.items.some((i) => i.hint === 'higher' || i.hint === 'lower');
const STATUS = (z: Zone) => (z.state === 'unavailable' ? 'No reading yet' : z.state === 'not_qualified' ? 'Not yet qualified' : stands(z) ? 'Worth a test' : 'No clear difference');

function ChemistryPanel({ farmId }: { farmId: string }) {
  const q = useQuery({
    queryKey: ['farm', 'scan-hyperspectral', farmId],
    queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/scan-hyperspectral`),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const order = (z: Zone) => [z.state === 'shown' ? (stands(z) ? 0 : 1) : z.state === 'not_qualified' ? 2 : 3];
  const top = useZoneLimit(React.useMemo(() => byNeed(q.data?.zones ?? [], order, (z) => z.zone_name), [q.data]));
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>The leaf and soil chemistry screen is not available for this farm yet.</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn&rsquo;t load the chemistry screen. Reload the page to try again.</p>;
  const { zones, source, caveat } = q.data;
  if (zones.length === 0) return <EmptyNote>Draw a zone first. Hints are shown zone by zone.</EmptyNote>;
  const anything = zones.some((z) => z.state !== 'unavailable');
  return (
    <div className="space-y-3 text-[13px]">
      <p className="font-medium text-[var(--fg)]">A prompt to test, not a soil or tissue result. Confirm anything here with a lab test before acting on it.</p>
      {!source.available && <p>{source.note}</p>}
      {source.available && !anything && <p>No zone has a hint yet. That is not an all-clear: nothing has been measured.</p>}
      {anything && (
        <div>
          <ul id={top.listId}>{top.shown.map((z) => <Row key={z.zone_id} z={z} />)}</ul>
          <ShowAllZones limit={top} order="those worth a test first" />
        </div>
      )}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">{caveat}</p>
    </div>
  );
}

function Row({ z }: { z: Zone }) {
  return (
    <li className="break-words border-b border-[var(--border)] py-3 first:pt-0 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-[14px] font-medium text-[var(--fg)]">{z.zone_name}</span>
        <span className="text-[12px] text-[var(--fg-muted)]">{STATUS(z)}</span>
      </div>
      {z.state === 'unavailable' ? <p className="mt-1 text-[var(--fg-muted)]">{z.note}</p> : <ul>{z.items.map((i) => <ItemLine key={i.measurement} i={i} />)}</ul>}
    </li>
  );
}

function ItemLine({ i }: { i: Item }) {
  const origin = i.origin && Object.hasOwn(ORIGIN, i.origin) ? ORIGIN[i.origin] : null;
  const where = [i.sensor && (Object.hasOwn(SENSOR, i.sensor) ? SENSOR[i.sensor] : i.sensor), i.resolution_m && `pixels about ${feet(i.resolution_m)} across`].filter(Boolean).join(', ');
  return (
    <li className="mt-1.5">
      {i.state === 'not_qualified'
        ? <p><span className="font-medium">{i.title}:</span> <span className="text-[var(--fg-muted)]">{i.label}. {i.words}</span></p>
        : <p>{i.words} <span className="font-medium">{i.test}</span></p>}
      {origin && <p className="text-[12px] font-medium">{origin}: not this farm&rsquo;s own record.</p>}
      {i.observedAt && (
        <p className="text-[12px] text-[var(--fg-muted)]">
          {[`As of ${day(i.observedAt)}${age(i.ageDays)}.`, where && `${where}.`, i.state === 'shown' && i.support].filter(Boolean).join(' ')}
        </p>
      )}
    </li>
  );
}

const ui: FeatureUi = {
  name: 'scan-hyperspectral',
  farmPanels: [{ id: 'scan-hyperspectral', tab: 'land', order: 320, title: 'Leaf and soil chemistry screen', icon: FlaskConical, capability: 'scan.hyperspectral', reading: true, Panel: ChemistryPanel }],
};
export default ui;
