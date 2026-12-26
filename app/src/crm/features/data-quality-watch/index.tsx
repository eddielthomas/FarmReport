// Data quality watch: instrument faults for whoever looks after the instruments
// (api/v1/farm/features/data-quality-watch). A list to work through: no alerts, nothing sent.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Wrench } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import type { FeatureUi } from '../registry';

interface Issue { code: string; title: string; check: string; count?: number; missed?: number; since?: string; by_min?: number }
interface Inst { id: string; label: string; kind: string; zone_name: string | null; depth_cm: number | null; origin: string; readings: number; cadence_min: number | null; issues: Issue[] }
interface Page { consent: boolean; reason?: string; period: { from: string; to: string }; audience: string; instruments: Inst[]; with_issues?: number }

const KIND: Record<string, string> = { meter_litres: 'Water meter', probe_theta: 'Soil probe', rain_mm: 'Rain gauge' };
const ORIGIN: Record<string, string> = { public_reference: 'Public research data, an example', simulated: 'Simulated example' };
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const every = (m: number) => (m >= 60 ? `every ${Math.round((m / 60) * 10) / 10} h` : `every ${m} min`);
const field = 'mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]';

function detail(x: Issue) {
  if (x.code === 'missing_interval') return `${x.count} gap${x.count === 1 ? '' : 's'}, about ${x.missed} readings missing.`;
  if (x.code === 'failed_readings') return `${x.count} failed.`;
  if (x.code === 'stopped' && x.since) return `Last reading ${when(x.since)}.`;
  if (x.code === 'stuck' || x.code === 'meter_reset') return `${x.count} time${x.count === 1 ? '' : 's'}.`;
  if ((x.code === 'clock_ahead' || x.code === 'clock_drift') && x.by_min !== undefined) return `By about ${x.by_min} minutes.`;
  return '';
}

function QualityPanel({ farmId }: { farmId: string }) {
  const [range, setRange] = React.useState<{ from: string; to: string } | null>(null);
  const qs = range ? `?from=${range.from}&to=${range.to}` : '';
  const q = useQuery({ queryKey: ['farm', 'data-quality-watch', farmId, qs], queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/data-quality${qs}`) });
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the instrument checks. Reload the page to try again.</p>;
  const p = q.data;
  if (!p.consent) return <EmptyNote>This farm has not given its data agreement, so its instrument records are not checked.</EmptyNote>;
  const faulty = p.instruments.filter((i) => i.issues.length);
  return (
    <div className="space-y-3">
      <p className="text-[12px] text-[var(--fg-muted)]">{p.audience}</p>
      <Period period={p.period} onChange={setRange} />
      {p.instruments.length === 0 ? <EmptyNote>No instrument records yet. Bring them in under meter and probe records.</EmptyNote>
        : faulty.length === 0 ? <EmptyNote>Nothing to fix: all {p.instruments.length} instruments look as expected from {day(p.period.from)} to {day(p.period.to)}.</EmptyNote> : (
          <ul className="space-y-3">{faulty.map((i) => (
            <li key={i.id} className="border-b border-[var(--border)] pb-3 last:border-b-0">
              <h3 className="text-[13px] font-semibold text-[var(--fg)]">{i.label}</h3>
              <p className="text-[12px] text-[var(--fg-muted)]">{KIND[i.kind] ?? 'Instrument'}{i.zone_name ? `, ${i.zone_name}` : ''}. {i.readings.toLocaleString('en-US')} readings{i.cadence_min ? `, usually ${every(i.cadence_min)}` : ''}.</p>
              {Object.hasOwn(ORIGIN, i.origin) && <p className="text-[12px] font-medium text-[var(--fg)]">{ORIGIN[i.origin]}</p>}
              <ul className="mt-1 space-y-1">{i.issues.map((x) => (
                <li key={x.code} className="text-[13px]">
                  <span className="font-medium text-[var(--fg)]">{x.title}.</span> <span className="tabular-nums text-[var(--fg)]">{detail(x)}</span>
                  <span className="block text-[12px] text-[var(--fg-muted)]">{x.check}</span>
                </li>
              ))}</ul>
            </li>
          ))}</ul>
        )}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">Worked out from the readings alone, with provisional settings. A flag shows what the records look like, not what broke.</p>
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(faulty.map((i) => i.origin))} />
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
      <button type="submit" className="h-9 rounded-[var(--radius-md)] border border-[var(--border-strong)] px-3 text-[13px] text-[var(--fg)]">Check these days</button>
    </form>
  );
}

const ui: FeatureUi = {
  name: 'data-quality-watch',
  farmPanels: [{ id: 'data-quality-watch', tab: 'water', order: 340, title: 'Instrument checks', icon: Wrench, capability: 'data-quality-watch', reading: true, roles: ['farm:onboard'], Panel: QualityPanel }],
};
export default ui;
