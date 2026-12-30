// PersistenceIQ: zones that kept reading lower than the farm's other zones of the same
// kind, pass after pass. The server applies the rule and words every finding
// (api/v1/farm/features/persistence-iq); this only shows it and adds no claim of its own.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Repeat } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ShowAllZones, byNeed, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import { Fold, sharedList } from '@crm/components/farm/Fold';
import type { FeatureUi } from '../registry';

interface WindowRow { day: string; value: number; peer: number | null; peers: number; deficit: number | null; below: boolean }
interface Result {
  state: 'shown' | 'unavailable'; reason?: string; note?: string;
  observation?: string; inference?: string | null; alternatives?: string[]; nextCheck?: string | null; provisional?: boolean;
}
interface Zone { zone_id: string; name: string; flag: boolean | null; result: Result; window: WindowRow[] }
interface Page {
  origin: string; as_of: string; history_from: string | null; zones: Zone[];
  rule: { deficit: number; window_days: number; count: number; need: number; min_peers: number };
}

const day = (ymd: string) => new Date(`${ymd.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', timeZone: 'UTC', ...(ymd.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }),
});
const small = 'text-[12px] text-[var(--fg-muted)]';
const signed = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`;
// Words first, never color alone.
const status = (z: Zone) => (z.flag === true ? 'Keeps reading low' : z.flag === false ? 'Not flagged' : 'Cannot tell yet');

// One zone: its name and status in a line; what the server found, what to check next and the
// readings compared sit behind one button (a flagged zone's finding ran to 500 px on a phone).
function ZoneCard({ z, sharedAlternatives }: { z: Zone; sharedAlternatives: boolean }) {
  const r = z.result;
  const more = r.state === 'shown' && (r.observation || r.inference || r.nextCheck || z.window.length > 0);
  return (
    <li className="py-2 border-b border-[var(--border)] last:border-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-[13px] font-medium text-[var(--fg)]">{z.name}</span>
        <span className={`text-[13px] ${z.flag ? 'font-medium text-[var(--risk-high)]' : 'text-[var(--fg-muted)]'}`}>{status(z)}</span>
      </div>
      {r.state !== 'shown' && <p className={small}>{r.note}</p>}
      {more && (
        <Fold about={z.name}>
          <div className="space-y-1">
            {r.observation && <p className="text-[13px] text-[var(--fg)]">{r.observation}</p>}
            {r.inference && <p className="text-[13px] text-[var(--fg)]">{r.inference}</p>}
            {r.nextCheck && <p className={small}>Next: {r.nextCheck}</p>}
            {z.flag && !sharedAlternatives && !!r.alternatives?.length && <Alternatives list={r.alternatives} />}
            {z.window.length > 0 && <Readings z={z} />}
          </div>
        </Fold>
      )}
    </li>
  );
}

function Alternatives({ list }: { list: string[] }) {
  return (
    <div>
      <p className={small}>Other things that can look like this:</p>
      <ul className="list-disc pl-5">{list.map((a) => <li key={a} className={small}>{a}</li>)}</ul>
    </div>
  );
}

function Readings({ z }: { z: Zone }) {
  return (
    <div className="mt-1 overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)]">
      <table className="w-full text-[13px] tabular-nums">
        <caption className="sr-only">Readings compared for {z.name}</caption>
        <thead className="bg-[var(--surface-sunken)] text-left text-[12px] text-[var(--fg-muted)]">
          <tr>
            <th className="px-2 py-1 font-normal">Date</th><th className="px-2 py-1 font-normal">This zone</th>
            <th className="px-2 py-1 font-normal">Other zones (middle)</th><th className="px-2 py-1 font-normal">Difference</th>
          </tr>
        </thead>
        <tbody>
          {z.window.map((w) => (
            <tr key={w.day} className="border-t border-[var(--border)]">
              <td className="px-2 py-1">{day(w.day)}</td>
              <td className="px-2 py-1">{w.value.toFixed(2)}</td>
              <td className="px-2 py-1">{w.peer == null ? 'Missing' : `${w.peer.toFixed(2)} (${w.peers} zones)`}</td>
              <td className="px-2 py-1">{w.deficit == null ? 'Missing' : `${signed(w.deficit)}${w.below ? ', well below' : ''}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PersistencePanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'persistence-iq', farmId], queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/persistence-iq`) });
  // Worst first: keeps reading low, then cannot tell yet, then not flagged.
  const top = useZoneLimit(React.useMemo(() => byNeed(q.data?.zones ?? [], (z) => [z.flag === true ? 0 : z.flag === null ? 1 : 2], (z) => z.name), [q.data]));
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load this comparison. Reload the page to try again.</p>;
  const { zones, rule, origin } = q.data;
  if (!zones.length) return <EmptyNote>Draw your zones first. Each zone is compared with your other zones of the same kind.</EmptyNote>;
  const flagged = zones.filter((z) => z.flag === true);
  // Every flagged zone gets the same list of look-alikes: said once, under the list.
  const alternatives = sharedList(flagged, (z) => z.result.alternatives, 2, true);
  return (
    <div className="space-y-3">
      {origin !== 'observed' && <p className="text-[12px] font-medium text-[var(--fg)]">Demonstration: this is a public reference farm, not a customer's farm.</p>}
      <p className="text-[13px] text-[var(--fg)]">
        {flagged.length === 0 ? 'No zone keeps reading low right now.' : `${flagged.length} ${flagged.length === 1 ? 'zone keeps' : 'zones keep'} reading lower than your other zones.`}
      </p>
      <div>
        <ul id={top.listId}>{top.shown.map((z) => <ZoneCard key={z.zone_id} z={z} sharedAlternatives={!!alternatives} />)}</ul>
        <ShowAllZones limit={top} order="those that keep reading low first" />
      </div>
      {alternatives && (
        <Fold what="other things that can look like a flagged zone"><Alternatives list={alternatives} /></Fold>
      )}
      <Fold what="how this works">
      <p className={small}>
        How this works: each clear satellite pass, a zone's greenness is compared with the middle of your other zones of the same kind
        that day (at least {rule.min_peers} of them). A zone is flagged when it was {Math.abs(rule.deficit).toFixed(2)} or more below
        in {rule.need} of its last {rule.count} comparable passes within {rule.window_days} days. These settings are provisional starting
        points, not field-tested. Crop, variety, planting date and management are not matched, and a flag does not say why.
      </p>
      </Fold>
    </div>
  );
}

const ui: FeatureUi = {
  name: 'persistence-iq',
  farmPanels: [{ id: 'persistence-iq', tab: 'crop', order: 220, title: 'PersistenceIQ: zones that keep reading low', icon: Repeat, capability: 'persistence-iq', reading: true, Panel: PersistencePanel }],
};
export default ui;
