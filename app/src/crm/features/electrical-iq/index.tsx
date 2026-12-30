// ElectricalIQ: soil moisture estimated from calibrated electrical soil readings.
// The server decides and words every finding (api/v1/farm/features/electrical-iq); this only
// shows it, and never adds a claim of its own. Numbers come from our science team.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Zap } from 'lucide-react';
import { ApiError, apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import { ShowAllZones, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import type { FeatureUi } from '../registry';

interface Zone {
  zone_id: string; zone_name: string; state: 'shown' | 'unavailable'; origin: string | null;
  reason?: string; note?: string;
  observation?: string; inference?: string | null; alternatives?: string[]; observedAt?: string | null;
  ageDays?: number | null; support?: string | null; nextCheck?: string | null;
  calibration?: { min: number; max: number } | null;
}
interface Page { consent: boolean; demo: boolean; caveat: string; zones: Zone[] }

const ORIGIN: Record<string, string> = { public_reference: 'Public research example', simulated: 'Simulated example' };
const day = (ymd: string) => new Date(ymd.length === 10 ? `${ymd}T00:00:00Z` : ymd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const age = (d: number | null | undefined) => (d == null ? '' : d <= 0 ? ' (today)' : d === 1 ? ' (1 day ago)' : ` (${d} days ago)`);

function ElectricalPanel({ farmId }: { farmId: string }) {
  const q = useQuery({
    queryKey: ['farm', 'electrical-iq', farmId],
    queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/electrical-iq`),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  // No attention signal in this list (an estimate is not good or bad), so the server's order is kept.
  const top = useZoneLimit(q.data?.zones ?? []);
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>Soil moisture from electrical readings is not available for this farm yet.</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the soil moisture estimates. Reload the page to try again.</p>;
  const { consent, zones, caveat } = q.data;
  if (zones.length === 0) return <EmptyNote>Draw a zone first. Soil moisture is shown zone by zone.</EmptyNote>;
  if (!consent) {
    return (
      <EmptyNote>
        This farm has not agreed to its own records being used, so nothing is shown here. An account owner can give the agreement under Data agreement.
      </EmptyNote>
    );
  }
  const shown = zones.filter((z) => z.state === 'shown');
  return (
    <div className="space-y-3">
      {shown.length === 0 && (
        <p className="text-[13px] text-[var(--fg)]">
          No zone has a checked soil moisture estimate yet. A missing figure is not an all-clear: it means nothing has been measured well enough to show.
        </p>
      )}
      <div>
        <ul id={top.listId} className="space-y-0">{top.shown.map((z) => <Row key={z.zone_id} z={z} />)}</ul>
        <ShowAllZones limit={top} />
      </div>
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">{caveat}</p>
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(zones.map((z) => z.origin))} />
    </div>
  );
}

function Row({ z }: { z: Zone }) {
  const origin = z.origin && Object.hasOwn(ORIGIN, z.origin) ? ORIGIN[z.origin] : null;
  return (
    <li className="break-words border-b border-[var(--border)] py-3 first:pt-0 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-[14px] font-medium text-[var(--fg)]">{z.zone_name}</span>
        <span className="text-[12px] text-[var(--fg-muted)]">
          {z.state === 'unavailable' ? 'Not shown' : 'Estimate'}
        </span>
      </div>
      {origin && <p className="mt-1 text-[12px] font-medium text-[var(--fg)]">{origin}: not this farm's own record.</p>}
      {z.state === 'unavailable' ? (
        <p className="mt-1 text-[13px] text-[var(--fg-muted)]">{z.note}</p>
      ) : (
        <div className="mt-1 space-y-1 text-[13px] text-[var(--fg)]">
          <p className="tabular-nums">{z.observation}</p>
          {z.inference && <p>{z.inference}</p>}
          {z.nextCheck && <p><span className="font-medium">Next check:</span> {z.nextCheck}</p>}
          {!z.calibration && <p className="text-[12px] text-[var(--fg-muted)]">The range this estimate was calibrated over was not supplied, so check it against a probe first.</p>}
          {z.observedAt && <p className="text-[12px] text-[var(--fg-muted)]">As of {day(z.observedAt)}{age(z.ageDays)}. {z.support}</p>}
          {!!z.alternatives?.length && (
            <details className="text-[12px] text-[var(--fg-muted)]">
              <summary className="cursor-pointer">What else could explain it</summary>
              <ul className="mt-1 list-disc pl-5">{z.alternatives.map((a) => <li key={a}>{a}</li>)}</ul>
            </details>
          )}
        </div>
      )}
    </li>
  );
}

const ui: FeatureUi = {
  name: 'electrical-iq',
  farmPanels: [{ id: 'electrical-iq', tab: 'water', order: 320, title: 'Soil moisture from electrical readings', icon: Zap, capability: 'electrical-iq', reading: true, Panel: ElectricalPanel }],
};
export default ui;
