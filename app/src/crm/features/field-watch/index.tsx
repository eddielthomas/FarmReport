// FieldWatch: every zone's newest clear greenness reading, and the readings before it with
// the gaps between them. The server decides what is clear and words every finding
// (api/v1/farm/features/field-watch); this only shows it and adds no claim of its own.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Eye } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ShowAllZones, byNeed, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import { CopernicusCredit } from '@crm/components/farm/Credits';
import { Fold, shared } from '@crm/components/farm/Fold';
import type { FeatureUi } from '../registry';

interface Point { date: string; day: string; value: number; gap_days: number | null }
interface Result {
  state: 'shown' | 'unavailable'; reason?: string; note?: string;
  observation?: string; alternatives?: string[]; ageDays?: number | null; nextCheck?: string | null; provisional?: boolean;
}
interface Zone {
  zone_id: string; name: string; stage: { stage: string; set_at: string } | null; result: Result;
  latest?: Point | null; count?: number; history: Point[]; more: boolean;
  set_aside?: { unconfirmed: number; rejected: number; no_value: number };
  long_gaps?: { from: string; to: string; days: number }[];
}
interface Page { origin: string; history_from: string | null; rules: { long_gap_days: number; stale_days: number }; zones: Zone[] }
interface One { origin: string; history_from: string | null; rules: { long_gap_days: number }; zone: Zone }

const STAGE: Record<string, string> = { initial: 'just planted', development: 'growing', mid: 'mid-season', late: 'late season' };
const day = (ymd: string) => new Date(`${ymd.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', timeZone: 'UTC', ...(ymd.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }),
});
const ago = (n: number | null | undefined) => (n == null ? '' : n === 0 ? 'today' : n === 1 ? '1 day ago' : `${n} days ago`);
const small = 'text-[12px] text-[var(--fg-muted)]';

// One zone in two lines: its newest clear reading, then its crop stage and gaps. The advice
// the server gives every zone alike is said once above the list (see FieldWatchPanel).
const stageLine = (z: Zone) => (z.stage ? `Crop stage: ${STAGE[z.stage.stage] ?? z.stage.stage} (you set this on ${day(z.stage.set_at)}).` : 'No crop stage set.');

function ZoneLine({ z, sharedNext, sharedStage }: { z: Zone; sharedNext: string | null; sharedStage: boolean }) {
  const r = z.result;
  const gaps = r.state === 'shown' && !!z.long_gaps?.length
    && `${z.long_gaps.length === 1 ? 'One long gap' : `${z.long_gaps.length} long gaps`} with no clear reading, the longest ${Math.max(...z.long_gaps.map((g) => g.days))} days.`;
  const stage = !sharedStage && stageLine(z);
  return (
    <li className="py-2 border-b border-[var(--border)] last:border-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-[13px] font-medium text-[var(--fg)]">{z.name}</span>
        {r.state === 'shown' && z.latest ? (
          <span className="text-[13px] tabular-nums text-[var(--fg)]">
            {z.latest.value.toFixed(2)} <span className={small}>on {day(z.latest.day)}, {ago(r.ageDays)}</span>
          </span>
        ) : <span className={small}>No clear reading</span>}
      </div>
      {r.state === 'shown' && r.nextCheck && r.nextCheck !== sharedNext && <p className={small}>{r.nextCheck}</p>}
      {r.state !== 'shown' && r.note && r.note !== sharedNext && <p className={small}>{r.note}</p>}
      {(stage || gaps) && <p className={small}>{[stage, gaps].filter(Boolean).join(' ')}</p>}
    </li>
  );
}

function History({ farmId, zoneId }: { farmId: string; zoneId: string }) {
  const q = useQuery({ queryKey: ['farm', 'field-watch', farmId, zoneId], queryFn: () => apiGet<One>(`/farm/farms/${farmId}/field-watch/zones/${zoneId}`) });
  if (q.isLoading) return <EmptyNote>Loading the readings…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load this zone's readings. Choose it again to retry.</p>;
  const { zone, rules } = q.data;
  if (!zone.history.length) return <EmptyNote>{zone.result.note ?? 'No clear reading yet. Readings appear after the next clear satellite pass.'}</EmptyNote>;
  const rows = [...zone.history].reverse();
  return (
    <div>
      <div className="max-h-72 overflow-auto rounded-[var(--radius-md)] border border-[var(--border)]">
        <table className="w-full text-[13px] tabular-nums">
          <caption className="sr-only">Clear greenness readings for {zone.name}, newest first</caption>
          <thead className="sticky top-0 bg-[var(--surface-sunken)] text-left text-[12px] text-[var(--fg-muted)]">
            <tr><th className="px-2 py-1 font-normal">Date</th><th className="px-2 py-1 font-normal">Greenness</th><th className="px-2 py-1 font-normal">Days since the one before</th></tr>
          </thead>
          <tbody>
            {rows.map((h) => (
              <tr key={h.date} className="border-t border-[var(--border)]">
                <td className="px-2 py-1">{day(h.day)}</td>
                <td className="px-2 py-1">{h.value.toFixed(2)}</td>
                <td className="px-2 py-1">
                  {h.gap_days == null ? 'First shown' : h.gap_days}
                  {h.gap_days != null && h.gap_days > rules.long_gap_days ? ' (long gap)' : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {zone.more && <p className={small}>Older readings are not listed here.</p>}
      {!!zone.set_aside && zone.set_aside.unconfirmed + zone.set_aside.rejected > 0 && (
        <p className={small}>
          {zone.set_aside.unconfirmed + zone.set_aside.rejected} reading(s) were set aside as possibly hazy and are not listed.
        </p>
      )}
    </div>
  );
}

function FieldWatchPanel({ farmId }: { farmId: string }) {
  const [picked, setPicked] = React.useState('');
  const q = useQuery({ queryKey: ['farm', 'field-watch', farmId], queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/field-watch`) });
  // Worst first: no clear reading at all, then the oldest newest reading.
  const top = useZoneLimit(React.useMemo(() => byNeed(q.data?.zones ?? [], (z) => (z.result.state === 'shown' && z.latest ? [1, -(z.result.ageDays ?? 0)] : [0]), (z) => z.name), [q.data]));
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load your zones' readings. Reload the page to try again.</p>;
  const { zones, history_from: from, origin } = q.data;
  if (!zones.length) return <EmptyNote>Draw a zone first. Readings are kept zone by zone.</EmptyNote>;
  const id = `fw-zone-${farmId}`;
  // What the server says to every zone alike (the next check, or why there is no reading) is said once.
  const sharedNext = shared(zones.filter((z) => z.result.state === 'shown'), (z) => z.result.nextCheck, 2, true);
  const noStage = zones.every((z) => !z.stage);
  const sharedNote = shared(zones.filter((z) => z.result.state !== 'shown'), (z) => z.result.note, 2, true);
  return (
    <div className="space-y-3">
      {origin !== 'observed' && <p className="text-[12px] font-medium text-[var(--fg)]">Demonstration: this is a public reference farm, not a customer's farm.</p>}
      {(sharedNext || sharedNote || noStage) && (
        <p className="text-[12px] text-[var(--fg)]">
          {sharedNext && <>For every zone with a reading: {sharedNext} </>}
          {sharedNote && <>Zones with no clear reading: {sharedNote} </>}
          {noStage && 'No crop stage is set for any zone.'}
        </p>
      )}
      <div>
        <ul id={top.listId}>{top.shown.map((z) => <ZoneLine key={z.zone_id} z={z} sharedNext={z.result.state === 'shown' ? sharedNext : sharedNote} sharedStage={noStage} />)}</ul>
        <ShowAllZones limit={top} order="those with no clear reading or the oldest one first" />
      </div>
      <div>
        <label htmlFor={id} className="block text-[13px] text-[var(--fg)]">See every clear reading for one zone</label>
        <select
          id={id} value={picked} onChange={(e) => setPicked(e.target.value)}
          className="mt-1 block h-9 w-full max-w-xs rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]"
        >
          <option value="">Choose a zone</option>
          {zones.map((z) => <option key={z.zone_id} value={z.zone_id}>{z.name}</option>)}
        </select>
      </div>
      {picked && <History farmId={farmId} zoneId={picked} />}
      <Fold what="how this is read">
      <p className={small}>
        Greenness (NDVI) from free Sentinel-2 satellite passes. Passes are irregular: clouds leave gaps, and nothing is filled in.
        Greenness does not say why a crop looks the way it does.
        {from ? ` Your plan shows readings from ${day(from)}.` : ''} The gap and age settings are provisional.
      </p>
      </Fold>
      <CopernicusCredit dates={zones.flatMap((z) => [z.latest?.date, ...z.history.map((p) => p.date)])} />
    </div>
  );
}

const ui: FeatureUi = {
  name: 'field-watch',
  farmPanels: [{ id: 'field-watch', tab: 'crop', order: 210, title: 'FieldWatch: newest clear readings', icon: Eye, capability: 'field-watch', reading: true, Panel: FieldWatchPanel }],
};
export default ui;
