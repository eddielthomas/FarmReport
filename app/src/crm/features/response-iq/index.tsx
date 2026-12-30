// ResponseIQ: whether soil probes rose after each watering, depth by depth, beside dry periods
// with no watering (api/v1/farm/features/response-iq). The server judges and words every
// depth with the RF2 kit's provisional rules; this only shows it.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Waves } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import type { FeatureUi } from '../registry';

interface Judged { state: 'shown' | 'unavailable'; detail?: string; observation?: string; inference?: string | null; nextCheck?: string | null; responds?: boolean; hits?: number; mean?: number; below?: boolean }
interface Depth { depth_cm: number; band: 'shallow' | 'deep'; probes: { label: string; rise: number | null }[]; majority: Judged; pre_post: Judged }
interface Window {
  id: string; zone_id: string | null; zone_name: string | null; kind: 'event' | 'control'; day: string; litres: number | null;
  rain_mm: number | null; rain_state: 'dry' | 'rain' | 'unknown' | 'unusable'; origin: string; overlapped: boolean; depths: Depth[];
  nearest_control: { id: string; day: string } | null;
}
interface Tally { zone_id: string; depth_cm: number; band: string; events: { responded: number; judged: number }; controls: { rose: number; judged: number } }
interface Page { consent: boolean; state?: string; reason?: string; zones: { id: string; name: string }[]; windows: Window[]; tallies: Tally[]; more?: boolean }

const gal = (l: number) => Math.round(l / 3.785411784).toLocaleString('en-US');
const depth = (cm: number) => `${Math.round((cm / 2.54) * 10) / 10} in`;
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const RAIN: Record<string, string> = { dry: 'No rain', rain: 'Rain fell around it', unknown: 'Rain not known', unusable: 'The rain reading can\'t be used' };
const ORIGIN: Record<string, string> = { public_reference: 'Public research data, an example', simulated: 'Simulated example' };
const NOT: Record<string, string> = {
  needs_three_probes: 'Not judged: this rule needs three probes at the depth.',
  probe_reading_missing: 'Not judged: a probe has no usable reading.',
  no_pre_post: 'No before-and-after reading.',
};

function verdict(m: Judged, kind: Window['kind']) {
  if (m.state !== 'shown') return NOT[m.detail ?? ''] ?? 'Not judged.';
  if (kind === 'control') return m.responds ? `Rose without water (${m.hits} of 3)` : `No rise (${m.hits} of 3)`;
  return m.responds ? `Rose (${m.hits} of 3 probes)` : `No majority rise (${m.hits} of 3)`;
}

function ResponsePanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'response-iq', farmId], queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/response-iq`) });
  const [showControls, setShowControls] = React.useState(false);
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the probe responses. Reload the page to try again.</p>;
  const p = q.data;
  if (p.reason === 'no_consent') return <EmptyNote>This farm has not given its data agreement, so its meter and probe records are not used.</EmptyNote>;
  if (!p.windows.length) return <EmptyNote>No waterings yet. Bring in a water meter record and soil probe records for the same zone, and each watering appears here.</EmptyNote>;
  const zoneName = (id: string) => p.zones.find((z) => z.id === id)?.name ?? 'A zone';
  const shown = p.windows.filter((w) => showControls || w.kind === 'event');
  return (
    <div className="space-y-4">
      {p.tallies.length > 0 && (
        <div className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)]">
          <table className="w-full min-w-[420px] text-left text-[13px]">
            <caption className="px-2 py-1.5 text-left text-[12px] text-[var(--fg-muted)]">Waterings on dry days, beside dry periods with no watering</caption>
            <thead className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]"><tr>
              <th className="px-2 py-1.5 font-medium">Zone and depth</th><th className="px-2 py-1.5 text-right font-medium">Waterings with a rise</th><th className="px-2 py-1.5 text-right font-medium">Dry periods with a rise</th>
            </tr></thead>
            <tbody>{p.tallies.map((t) => (
              <tr key={`${t.zone_id}-${t.depth_cm}`} className="border-t border-[var(--border)] tabular-nums">
                <td className="px-2 py-1.5">{zoneName(t.zone_id)}, {depth(t.depth_cm)}</td>
                <td className="px-2 py-1.5 text-right">{t.events.responded} of {t.events.judged}</td>
                <td className="px-2 py-1.5 text-right">{t.controls.judged ? `${t.controls.rose} of ${t.controls.judged}` : 'None yet'}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <label className="flex items-center gap-2 text-[13px] text-[var(--fg)]">
        <input type="checkbox" checked={showControls} onChange={(e) => setShowControls(e.target.checked)} /> Also list the dry periods with no watering
      </label>
      <ul className="space-y-3">{shown.map((w) => (
        <li key={w.id} className="border-b border-[var(--border)] pb-3 last:border-b-0">
          <h3 className="text-[13px] font-semibold text-[var(--fg)]">{w.kind === 'event' ? 'Watering' : 'Dry period, no watering'}, {day(w.day)}</h3>
          <p className="text-[12px] text-[var(--fg-muted)]">
            {w.zone_name ?? 'A zone'}{w.kind === 'event' && (w.litres !== null ? `, ${gal(w.litres)} gallons metered` : ', meter total not known')}. {RAIN[w.rain_state]}.
            {w.overlapped && ' Another watering came within a day.'}
            {w.nearest_control && ` Nearest dry period: ${day(w.nearest_control.day)}.`}
          </p>
          {Object.hasOwn(ORIGIN, w.origin) && <p className="text-[12px] font-medium text-[var(--fg)]">{ORIGIN[w.origin]}</p>}
          <dl className="mt-1 space-y-1 text-[13px]">{w.depths.map((d) => (
            <div key={d.depth_cm}>
              <dt className="inline font-medium text-[var(--fg)]">{depth(d.depth_cm)} ({d.band}): </dt>
              <dd className="inline text-[var(--fg)]">{verdict(d.majority, w.kind)}.</dd>
              {d.pre_post.state === 'shown' && d.pre_post.observation && <dd className="text-[12px] text-[var(--fg-muted)]">{d.pre_post.observation}</dd>}
              {w.kind === 'event' && d.majority.nextCheck && <dd className="text-[12px] text-[var(--fg)]"><strong className="font-semibold">Next check:</strong> {d.majority.nextCheck}</dd>}
            </div>
          ))}</dl>
        </li>
      ))}</ul>
      {p.more && <p className="text-[12px] text-[var(--fg-muted)]">These are the 200 newest. Older ones are kept but not shown.</p>}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">A depth counts as rising when two of its three probes go up by at least 0.3 percentage points of soil water. These are provisional settings. A depth that did not rise does not show that water was lost: the probes may sit outside the wetted patch, or the water may arrive later.</p>
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(shown.map((w) => w.origin))} />
    </div>
  );
}

const ui: FeatureUi = {
  name: 'response-iq',
  farmPanels: [{ id: 'response-iq', tab: 'water', order: 320, title: 'Did the soil respond?', icon: Waves, capability: 'response-iq', reading: true, wide: true, Panel: ResponsePanel }],
};
export default ui;
