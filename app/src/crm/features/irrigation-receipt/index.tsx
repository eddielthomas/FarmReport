// Irrigation receipt: for each watering, what the meter delivered and what the soil did after
// (api/v1/farm/features/irrigation-receipt). Water loss is always "undetermined": this page
// never says water was wasted, lost or saved.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Receipt } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import type { FeatureUi } from '../registry';

interface Part { state: 'shown' | 'unavailable'; reason?: string; detail?: string | null; observation?: string }
interface Band { depths: { depth_cm: number; majority: { state: string; hits?: number; responds?: boolean } }[]; responded: boolean | null }
interface ReceiptRow {
  id: string; zone_name: string | null; day: string; origin: string; delivered: Part & { litres?: number };
  rain: { state: 'dry' | 'rain' | 'unknown'; rain_mm: number | null }; overlapped: boolean;
  shallow: Band; deep: Band; thermal: Part; electrical: Part; next_check: string; water_loss: { state: string; note: string };
}
interface Summary { waterings: number; rain_free: number; meter_gaps: number; rain_free_litres: number | null; to_review: number; to_review_litres: number | null }
interface Page { consent: boolean; reason?: string; receipts: ReceiptRow[]; summary: Summary | null; more?: boolean; water_loss: { note: string } }

const gal = (l: number) => Math.round(l / 3.785411784).toLocaleString('en-US');
const inch = (mm: number) => `${Math.round((mm / 25.4) * 100) / 100} in`;
const depth = (cm: number) => `${Math.round((cm / 2.54) * 10) / 10} in`;
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const ORIGIN: Record<string, string> = { public_reference: 'Public research data, an example', simulated: 'Simulated example' };
const NOT: Record<string, string> = {
  not_qualified: 'Not available: not yet checked well enough to show.',
  no_data: 'Not available: no estimate for this day.',
  no_consent: 'Not available: no data agreement.',
};
const notShown = (p: Part) => (p.detail === 'no_estimates_yet' ? 'Not available: no estimates yet.' : NOT[p.reason ?? ''] ?? 'Not available.');
const band = (b: Band) => {
  if (!b.depths.length) return 'No probes at this depth.';
  if (b.responded === null) return 'Not judged: a probe reading is missing, or there are not three probes.';
  const hits = b.depths.map((d) => (d.majority.state === 'shown' ? `${d.majority.hits} of 3 at ${depth(d.depth_cm)}` : null)).filter(Boolean).join(', ');
  return b.responded ? `Rose (${hits}).` : `No majority rise (${hits}).`;
};
const RAIN = (r: ReceiptRow['rain']) => (r.state === 'dry' ? 'None around this watering.' : r.state === 'rain' ? `Rain fell around it${r.rain_mm !== null ? `: ${inch(r.rain_mm)}` : ''}. The probes cannot show the watering on its own.` : 'Not known: no rain record covers it.');

function ReceiptPanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'irrigation-receipt', farmId], queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/irrigation-receipt`) });
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the receipts. Reload the page to try again.</p>;
  const p = q.data;
  if (p.reason === 'no_consent') return <EmptyNote>This farm has not given its data agreement, so its meter and probe records are not used.</EmptyNote>;
  if (!p.receipts.length) return <EmptyNote>No waterings yet. Bring in a water meter record and soil probe records for the same zone.</EmptyNote>;
  const s = p.summary;
  return (
    <div className="space-y-4">
      {s && (
        <p className="max-w-[75ch] text-[13px] leading-relaxed text-[var(--fg)]">
          {s.rain_free} of {s.waterings} waterings were on dry days{s.rain_free_litres !== null ? `, with ${gal(s.rain_free_litres)} gallons metered` : ''}.
          {' '}{s.to_review} of them had no majority rise at the shallow probes{s.to_review_litres ? ` (${gal(s.to_review_litres)} gallons): those are the ones to look at first` : ''}.
          {s.meter_gaps > 0 && ` ${s.meter_gaps} had a gap in the meter record and are not added in.`}
        </p>
      )}
      <ul className="space-y-3">{p.receipts.map((r) => (
        <li key={r.id} className="break-inside-avoid rounded-[var(--radius-md)] border border-[var(--border)] p-3">
          <h3 className="text-[13px] font-semibold text-[var(--fg)]">{r.zone_name ?? 'A zone'}, {day(r.day)}</h3>
          {Object.hasOwn(ORIGIN, r.origin) && <p className="text-[12px] font-medium text-[var(--fg)]">{ORIGIN[r.origin]}</p>}
          <dl className="mt-1 grid gap-x-3 gap-y-1 text-[13px] sm:grid-cols-[max-content_1fr]">
            <dt className="text-[var(--fg-muted)]">Delivered</dt>
            <dd className="tabular-nums">{r.delivered.state === 'shown' && r.delivered.litres !== undefined ? `${gal(r.delivered.litres)} gallons by the meter` : 'Not known: part of the meter record could not be read.'}</dd>
            <dt className="text-[var(--fg-muted)]">Rain</dt><dd>{RAIN(r.rain)}{r.overlapped && ' Another watering came within a day.'}</dd>
            <dt className="text-[var(--fg-muted)]">Shallow probes</dt><dd>{band(r.shallow)}</dd>
            <dt className="text-[var(--fg-muted)]">Deep probes</dt><dd>{band(r.deep)}</dd>
            <dt className="text-[var(--fg-muted)]">Surface heat</dt><dd>{r.thermal.state === 'shown' ? r.thermal.observation : notShown(r.thermal)}</dd>
            <dt className="text-[var(--fg-muted)]">Soil electrical</dt><dd>{r.electrical.state === 'shown' ? r.electrical.observation : notShown(r.electrical)}</dd>
            <dt className="font-semibold text-[var(--fg)]">Next check</dt><dd className="text-[var(--fg)]">{r.next_check}</dd>
            <dt className="text-[var(--fg-muted)]">Water loss</dt><dd>Undetermined.</dd>
          </dl>
        </li>
      ))}</ul>
      {p.more && <p className="text-[12px] text-[var(--fg-muted)]">These are the 100 newest waterings. Older ones are kept but not shown.</p>}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">{p.water_loss.note} The probe rules are provisional settings.</p>
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(p.receipts.map((r) => r.origin))} />
    </div>
  );
}

const ui: FeatureUi = {
  name: 'irrigation-receipt',
  farmPanels: [{ id: 'irrigation-receipt', tab: 'water', order: 330, title: 'Irrigation receipts', icon: Receipt, capability: 'irrigation-receipt', reading: true, wide: true, Panel: ReceiptPanel }],
};
export default ui;
