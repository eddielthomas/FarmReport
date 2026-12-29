// The radar scans: standing water and change seen through cloud (scan.radar), soil moisture
// from long-wave radar (scan.lband), and their two reports. The server decides what may be
// shown and words every standing (api/v1/farm/features/scan-radar); this only draws it.
// Every panel and report is hidden unless the customer may use its capability.
import { useQuery } from '@tanstack/react-query';
import { CloudRain, Waves } from 'lucide-react';
import { ApiError, apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import type { FeatureUi } from '../registry';
import { DraftNote, Fallback, Loading, NotQualifiedNote, day, decibels, passWords, share, type RadarReading } from './Qualified';
import { FloodReport, AllWeatherReport } from './Reports';

interface RadarZone {
  zone_id: string; zone_name: string; acres: number | null;
  water: RadarReading | null; change: RadarReading | null; backscatter: RadarReading | null; history: RadarReading[];
}
interface RadarPage { connected: boolean; not_available: string | null; contract: string; draft: true; caveat: string; zones: RadarZone[] }
interface LbandZone {
  zone_id: string; zone_name: string; acres: number | null; moisture: RadarReading | null; history: RadarReading[];
  none: 'zone_too_small' | 'no_reading' | null;
}
interface LbandPage { connected: boolean; not_available: string | null; contract: string; draft: true; min_acres: number; caveat: string; zones: LbandZone[] }

const retry = (n: number, e: unknown) => !(e instanceof ApiError && e.status < 500) && n < 2;
const acres = (v: number | null) => (v === null ? '' : ` ${v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString()} acres`);

// What the customer is told when nothing can arrive yet. Never a reading, never a zero.
function NotYet({ what }: { what: string }) {
  return (
    <EmptyNote>
      Not available yet. {what} comes from our radar service, which is not connected yet. Nothing shown here is a reading until it is.
    </EmptyNote>
  );
}

const MEASURE: Record<string, string> = {
  radar_water_fraction: 'Standing water', radar_change_fraction: 'Share changed', radar_backscatter_change: 'Radar echo', lband_soil_moisture: 'Soil moisture',
};
function valueWords(r: RadarReading) {
  if (r.measurement === 'radar_backscatter_change') return decibels(r);
  if (r.measurement === 'lband_soil_moisture') return `${share(r)} water by volume`;
  return `${share(r)} of the zone`;
}

function History({ name, rows }: { name: string; rows: RadarReading[] }) {
  if (!rows.length) return null;
  return (
    <details className="mt-1.5 text-[12px] text-[var(--fg-muted)]">
      <summary className="cursor-pointer">Every reading in the last 90 days ({rows.length})</summary>
      <div className="mt-1.5 overflow-x-auto">
        <table className="w-full min-w-[420px] tabular-nums">
          <caption className="sr-only">Radar readings for {name}, newest first</caption>
          <thead><tr className="text-left"><th scope="col" className="pr-3 font-medium">Date</th><th scope="col" className="pr-3 font-medium">Reading</th><th scope="col" className="pr-3 font-medium">Value</th><th scope="col" className="font-medium">Standing</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.measurement}-${r.acquired_at}`} className="border-t border-[var(--border)] align-top">
                <td className="py-1 pr-3">{day(r.date)}</td><td className="py-1 pr-3">{MEASURE[r.measurement] ?? r.measurement}</td>
                <td className="py-1 pr-3">{valueWords(r)}</td><td className="py-1">{r.label ? r.label.words : 'Qualified'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Reading({ r, title }: { r: RadarReading; title: string }) {
  return (
    <div className="mt-1">
      <p className="text-[13px] text-[var(--fg)]">
        <span className="font-medium">{title}:</span> <span className="tabular-nums">{valueWords(r)}</span>
        {r.reference_from && <span className="text-[var(--fg-muted)]"> against {day(r.reference_from)}{r.reference_to && r.reference_to !== r.reference_from ? ` to ${day(r.reference_to)}` : ''}</span>}
      </p>
      <p className="text-[12px] text-[var(--fg-muted)]">{day(r.date, true)}{passWords(r) ? `, ${passWords(r)}` : ''}.</p>
      {r.label && <NotQualifiedNote label={r.label} />}
    </div>
  );
}

function RadarPanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'scan-radar', farmId], queryFn: () => apiGet<RadarPage>(`/farm/farms/${farmId}/scan-radar`), retry });
  if (q.isLoading) return <Loading />;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>The flood and crop-loss scan is not available for this farm.</EmptyNote>;
  if (q.isError || !q.data) return <Fallback>Couldn't load the flood and crop-loss scan. Reload the page to try again.</Fallback>;
  const { zones, connected, contract, caveat } = q.data;
  if (!zones.length) return <EmptyNote>Draw a zone first. Radar readings are given zone by zone.</EmptyNote>;
  const any = zones.some((z) => z.water || z.change || z.backscatter);
  if (!any && !connected) return <div className="space-y-3"><NotYet what="This scan" /><DraftNote contract={contract} caveat={caveat} /></div>;
  return (
    <div className="space-y-3">
      {!connected && <p className="text-[13px] text-[var(--fg)]">Our radar service is not connected right now, so no new passes are coming in. The readings below are the last ones we have.</p>}
      <ul className="space-y-0">
        {zones.map((z) => (
          <li key={z.zone_id} className="break-words border-b border-[var(--border)] py-3 first:pt-0 last:border-b-0 last:pb-0">
            <p className="text-[14px] font-medium text-[var(--fg)]">{z.zone_name}<span className="text-[12px] font-normal text-[var(--fg-muted)]">{acres(z.acres)}</span></p>
            {!z.water && !z.change && !z.backscatter
              ? <p className="mt-1 text-[13px] text-[var(--fg-muted)]">No radar reading in the last 90 days. A missing reading is not an all-clear.</p>
              : <>
                {z.water && <Reading r={z.water} title="Standing water" />}
                {z.change && <Reading r={z.change} title="Share changed" />}
                {z.backscatter && <Reading r={z.backscatter} title="Radar echo" />}
              </>}
            <History name={z.zone_name} rows={z.history} />
          </li>
        ))}
      </ul>
      <DraftNote contract={contract} caveat={caveat} />
    </div>
  );
}

function LbandPanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'scan-lband', farmId], queryFn: () => apiGet<LbandPage>(`/farm/farms/${farmId}/scan-lband`), retry });
  if (q.isLoading) return <Loading />;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>Soil moisture under crops is not available for this farm.</EmptyNote>;
  if (q.isError || !q.data) return <Fallback>Couldn't load soil moisture. Reload the page to try again.</Fallback>;
  const { zones, connected, contract, caveat, min_acres } = q.data;
  if (!zones.length) return <EmptyNote>Draw a zone first. Soil moisture is given zone by zone.</EmptyNote>;
  if (!zones.some((z) => z.moisture) && !connected) return <div className="space-y-3"><NotYet what="Soil moisture" /><DraftNote contract={contract} caveat={caveat} /></div>;
  return (
    <div className="space-y-3">
      {!connected && <p className="text-[13px] text-[var(--fg)]">Our radar service is not connected right now, so no new passes are coming in. The readings below are the last ones we have.</p>}
      <ul className="space-y-0">
        {zones.map((z) => (
          <li key={z.zone_id} className="break-words border-b border-[var(--border)] py-3 first:pt-0 last:border-b-0 last:pb-0">
            <p className="text-[14px] font-medium text-[var(--fg)]">{z.zone_name}<span className="text-[12px] font-normal text-[var(--fg-muted)]">{acres(z.acres)}</span></p>
            {z.moisture ? <Reading r={z.moisture} title="Soil moisture" />
              : z.none === 'zone_too_small'
                ? <p className="mt-1 text-[13px] text-[var(--fg-muted)]">Too small for radar soil moisture. Zones need at least {min_acres.toFixed(1)} acres (one 100 m by 100 m square): finer than that it is not supported.</p>
                : <p className="mt-1 text-[13px] text-[var(--fg-muted)]">No soil moisture reading in the last 90 days. A missing reading is not dry or wet: nothing was measured.</p>}
            <History name={z.zone_name} rows={z.history} />
          </li>
        ))}
      </ul>
      <DraftNote contract={contract} caveat={caveat} />
    </div>
  );
}

const ui: FeatureUi = {
  name: 'scan-radar',
  farmPanels: [
    { id: 'scan-radar', tab: 'water', order: 320, title: 'Flood and crop-loss scan', icon: Waves, capability: 'scan.radar', reading: true, Panel: RadarPanel },
    { id: 'scan-lband', tab: 'water', order: 330, title: 'Soil moisture under crops', icon: CloudRain, capability: 'scan.lband', reading: true, Panel: LbandPanel },
  ],
  reports: [
    {
      kind: 'flood', label: 'Flood and standing water', scope: 'farm', capability: 'report.flood',
      about: 'Which zones were under water on each radar pass, as a share and in acres, with how sure each reading is.',
      Report: FloodReport,
    },
    {
      kind: 'allweather', label: 'All-weather change watch', scope: 'farm', capability: 'report.allweather',
      about: 'What radar saw change in each zone while cloud hid it from the crop-health satellite.',
      Report: AllWeatherReport,
    },
  ],
};
export default ui;
