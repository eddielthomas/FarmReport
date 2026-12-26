// =============================================================================
// FarmDetail: one farm. /operations.html?farm=<id>&tab=<tab>
// -----------------------------------------------------------------------------
// Tabs keep the page short: Overview (map, zones, alerts), Crop, Weather, Water, Land
// and Reports. The platform's own panels are listed below; features add theirs through
// features/registry.tsx and say which tab they belong on. A tab with nothing in it for
// this customer is not shown.
// =============================================================================

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, Building2, ChevronRight, CloudSun, FileText, Layers, MapPinned, Mountain, Radio, Ruler, Sprout } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { num, type FarmProfile } from '@crm/lib/farm-types';
import { FarmMap, type Parcel, type Zone } from '@crm/components/farm/FarmMap';
import { ZoneList } from '@crm/components/farm/ZoneList';
import { CropHealthPanel } from '@crm/components/farm/CropHealthPanel';
import { AlertList, useAlertFeatures, useAlerts } from '@crm/components/farm/AlertList';
import { ZoneRules } from '@crm/components/farm/ZoneRules';
import { LandPanel } from '@crm/components/farm/LandPanel';
import { ReportPanel } from '@crm/components/farm/ReportPanel';
import { WeatherPanel } from '@crm/components/farm/WeatherPanel';
import { FeatureGate } from '@crm/components/farm/FeatureGate';
import { PublicReferenceBanner } from '@crm/components/farm/PublicReferenceBanner';
import { EmptyNote, Panel } from '@crm/components/farm/Panel';
import { useFeatures, useMaySee, type FarmTab } from '@crm/features/registry';

const TABS: [FarmTab, string][] = [['overview', 'Overview'], ['crop', 'Crop'], ['weather', 'Weather'], ['water', 'Water'], ['land', 'Land'], ['reports', 'Reports']];
const ACRES_PER_HA = 2.4710538;

export function FarmDetail() {
  const params = React.useMemo(() => new URLSearchParams(window.location.search), []);
  const farmId = params.get('farm');
  const [tab, setTab] = React.useState<FarmTab>(() => (TABS.some(([t]) => t === params.get('tab')) ? params.get('tab') as FarmTab : 'overview'));
  const farm = useQuery({ queryKey: ['farm', 'profile', farmId], queryFn: () => apiGet<FarmProfile>(`/farm/farms/${farmId}`), enabled: !!farmId });
  const parcels = useQuery({ queryKey: ['farm', 'parcels', farmId], queryFn: () => apiGet<Parcel[]>(`/farm/farms/${farmId}/parcels`), enabled: !!farmId });
  const zones = useQuery({ queryKey: ['farm', 'zones', farmId], queryFn: () => apiGet<Zone[]>(`/farm/farms/${farmId}/zones`), enabled: !!farmId });
  const alerting = useAlertFeatures().readable;
  const alerts = useAlerts(farmId ?? undefined);
  const { farmPanels } = useFeatures();
  const maySee = useMaySee();

  if (!farmId || farm.isError) {
    return (
      <div className="crm grid h-full place-items-center bg-[var(--bg)] text-[var(--fg)]">
        <div className="px-6 text-center">
          <MapPinned className="mx-auto size-7 text-[var(--fg-subtle)]" aria-hidden />
          <h1 className="mt-3 font-[var(--font-display)] text-[20px] font-semibold">{farmId ? "We can't find that farm" : 'No farm chosen'}</h1>
          <p className="mt-1 text-[13px] text-[var(--fg-muted)]">{farmId ? 'It may have been removed, or it belongs to another account.' : 'Open a farm from the start page.'}</p>
          <a href="/operations.html" className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-md)] bg-[var(--fg)] px-3.5 text-[13px] font-medium text-[var(--fg-inverted)]">All farms <ChevronRight className="size-4" /></a>
        </div>
      </div>
    );
  }

  const f = farm.data;
  const zoneList = zones.data ?? [];
  const open = (alerts.data ?? []).filter((a) => a.status === 'open' || a.status === 'ack').length;
  const extra = farmPanels.filter(maySee);
  // Water has no panel of the platform's own, so it shows only when a feature fills it.
  const tabs = TABS.filter(([t]) => t !== 'water' || extra.some((p) => p.tab === 'water'));
  const here = tabs.some(([t]) => t === tab) ? tab : 'overview';
  const go = (t: FarmTab) => {
    setTab(t);
    const u = new URL(window.location.href);
    if (t === 'overview') u.searchParams.delete('tab'); else u.searchParams.set('tab', t);
    window.history.replaceState(null, '', u);
  };
  const onKey = (e: React.KeyboardEvent) => {
    const i = tabs.findIndex(([t]) => t === here);
    const next = e.key === 'ArrowRight' ? tabs[(i + 1) % tabs.length] : e.key === 'ArrowLeft' ? tabs[(i + tabs.length - 1) % tabs.length] : null;
    if (next) { e.preventDefault(); go(next[0]); document.getElementById(`farm-tab-${next[0]}`)?.focus(); }
  };

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[1400px] space-y-5 px-5 py-6 sm:px-8">
        <nav className="flex items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--fg)]">Farms</a><ChevronRight className="size-3" aria-hidden /><span>{f?.name ?? '…'}</span>
        </nav>

        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 font-[var(--font-display)] text-[28px] font-semibold tracking-[var(--tracking-tight)]">
              <Sprout className="size-6 shrink-0 text-[var(--risk-healthy)]" aria-hidden />{f?.name ?? (farm.isLoading ? 'Loading…' : 'Farm')}
            </h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-[var(--fg-muted)]">
              {f?.supplier_name && <span className="inline-flex items-center gap-1.5"><Building2 className="size-3.5" aria-hidden />{f.supplier_name}</span>}
              {f?.total_area_ha != null && <span className="inline-flex items-center gap-1.5 tabular-nums"><Ruler className="size-3.5" aria-hidden />{Math.round(num(f.total_area_ha) * ACRES_PER_HA).toLocaleString()} acres</span>}
              {(f?.crops ?? []).length > 0 && <span className="capitalize">{f!.crops.join(', ')}</span>}
            </div>
          </div>
          {alerting && open > 0 && (
            <button type="button" onClick={() => go('overview')} className="inline-flex items-center gap-2 rounded-[var(--radius-full)] border border-[var(--risk-high)] px-3 py-1.5 text-[13px] font-medium text-[var(--risk-high)]">
              <Radio className="size-3.5" aria-hidden />{open} open {open === 1 ? 'alert' : 'alerts'}
            </button>
          )}
        </header>

        {/* A public reference farm in the sales demonstration: never shown as a customer. */}
        <PublicReferenceBanner reference={f?.public_reference} />

        <div role="tablist" aria-label="Sections of this farm" onKeyDown={onKey} className="flex gap-1 overflow-x-auto border-b border-[var(--border)]">
          {tabs.map(([t, label]) => (
            <button key={t} id={`farm-tab-${t}`} role="tab" type="button" aria-selected={here === t} aria-controls="farm-tab-panel" tabIndex={here === t ? 0 : -1} onClick={() => go(t)}
              style={{ borderBottom: `2px solid ${here === t ? 'var(--fg)' : 'transparent'}` }}
              className={`whitespace-nowrap px-3.5 py-2.5 text-[14px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${
                here === t ? 'font-semibold text-[var(--fg)]' : 'font-medium text-[var(--fg-muted)] hover:text-[var(--fg)]'}`}>
              {label}
            </button>
          ))}
        </div>

        <div id="farm-tab-panel" role="tabpanel" aria-labelledby={`farm-tab-${here}`} className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          {here === 'overview' && <>
            <div className="h-[440px] min-w-0">
              <FarmMap boundary={(f?.boundaries as GeoJSON.MultiPolygon | null) ?? null} parcels={parcels.data ?? []} zones={zoneList} className="h-full" />
            </div>
            <Panel title="Zones" icon={Layers} right={<span className="text-[12px] tabular-nums text-[var(--fg-muted)]">{zoneList.length}</span>}>
              {zones.isLoading ? <EmptyNote>Loading…</EmptyNote> : zones.isError ? <EmptyNote>Couldn't load the zones. Reload the page to try again.</EmptyNote> : <ZoneList zones={zoneList} />}
              {zoneList.length > 0 && <p className="mt-2 text-[12px] text-[var(--fg-muted)]">Water settings are saved, but satellites don't check them yet.</p>}
              <ZoneRules farmId={farmId} />
            </Panel>
            <Panel title="Alerts" icon={Radio} wide><AlertList farmId={farmId} /></Panel>
          </>}
          {here === 'crop' && <Panel title="Crop health" icon={Activity} wide><FeatureGate feature="crop-health" reading><CropHealthPanel farmId={farmId} /></FeatureGate></Panel>}
          {here === 'weather' && <Panel title="Weather" icon={CloudSun} wide><FeatureGate feature="weather-alerts"><WeatherPanel farmId={farmId} /></FeatureGate></Panel>}
          {here === 'land' && <Panel title="Soil and land" icon={Mountain} wide><FeatureGate feature="land-profile"><LandPanel farmId={farmId} /></FeatureGate></Panel>}
          {here === 'reports' && <Panel title="Reports" icon={FileText}><FeatureGate feature="reports" reading><ReportPanel farmId={farmId} /></FeatureGate></Panel>}
          {extra.filter((p) => p.tab === here).map((p) => (
            <Panel key={p.id} title={p.title} icon={p.icon} wide={p.wide}><p.Panel farmId={farmId} /></Panel>
          ))}
        </div>
      </div>
    </div>
  );
}
