// "How sure is this?" on a farm's crop, weather and land tabs: for each number shown
// there, how fresh it is and how much stands behind it. Every word of a label comes from
// GET /farm/farms/:id/certainty-labels/:kind; nothing is worked out here.
import * as React from 'react';
import { CircleHelp } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ShowAllZones, byNeed, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import type { FeatureUi } from '../registry';
import { Certainty, CertaintyNote, LEVELS, type CertaintyLabel } from './Certainty';

interface Off { kind: string; available: false }
interface On { kind: string; available: true; checked_at: string }
interface ZoneLabel extends CertaintyLabel { id: string; name: string }
interface FieldLabels { id: string; name: string | null; soil: CertaintyLabel; crops: CertaintyLabel; slope: CertaintyLabel }
type Greenness = Off | (On & { zones: ZoneLabel[] });
type Forecast = Off | (On & CertaintyLabel);
type Land = Off | (On & { pending: boolean; fields: FieldLabels[] });

// The platform panel on the same tab keeps its numbers under `beside`. Ours sit under it,
// so the platform invalidating its key refreshes ours too.
const beside = (part: 'crop-health' | 'weather' | 'land', farmId: string) => ['farm', part, farmId];
const key = (part: 'crop-health' | 'weather' | 'land', farmId: string) => [...beside(part, farmId), 'certainty-labels'];
// A label's ages ("2 hours ago") are worked out when it is fetched, so it must be fetched
// again whenever the numbers beside it are: the platform panels mostly refresh by polling
// their own key (a running scan, a land lookup, the half-hourly forecast), which does not
// touch ours. This watches the platform's key and asks again each time new data lands there.
// If the platform renames its keys this simply stops; the interval on each query remains.
function useFollow(part: 'crop-health' | 'weather' | 'land', farmId: string) {
  const qc = useQueryClient();
  const subscribe = React.useCallback((tell: () => void) => qc.getQueryCache().subscribe(tell), [qc]);
  const landed = React.useSyncExternalStore(subscribe, () => qc.getQueryState(beside(part, farmId))?.dataUpdatedAt ?? 0);
  React.useEffect(() => {
    const mine = key(part, farmId);
    // Only when theirs is newer than ours, and never cutting short a fetch of ours already under way.
    if (landed > (qc.getQueryState(mine)?.dataUpdatedAt ?? 0)) void qc.invalidateQueries({ queryKey: mine, exact: true }, { cancelRefetch: false });
  }, [landed, qc, part, farmId]);
}
const HALF_HOUR = 30 * 60_000;
const url = (farmId: string, kind: string) => `/farm/farms/${farmId}/certainty-labels/${kind}`;

// Loading, failed, or the part itself is not available to this customer. → what to show, or null when ready.
function waiting(q: { isLoading: boolean; isError: boolean; data?: { available: boolean } }, what: string): React.ReactNode {
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load this. Reload the page to try again.</p>;
  if (!q.data.available) {
    return (
      <EmptyNote>
        {what} not available on this farm right now, so there is nothing to label here.{' '}
        <a className="underline underline-offset-2" href="/operations.html?view=features">See what your plan includes</a>
      </EmptyNote>
    );
  }
  return null;
}

// When these labels were worked out: every "days ago" and "hours ago" above counts from here.
function Checked({ at }: { at: string }) {
  const t = new Date(at);
  if (Number.isNaN(t.getTime())) return null;
  const when = t.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return <p className="text-[12px] text-[var(--fg-muted)]">Labels worked out <time dateTime={at} className="tabular-nums">{when}</time>.</p>;
}

function CropCertainty({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: key('crop-health', farmId), queryFn: () => apiGet<Greenness>(url(farmId, 'greenness')), staleTime: 60_000, refetchInterval: HALF_HOUR });
  useFollow('crop-health', farmId);
  // Least sure first: no label, then thin, fair, strong (by the level's bars).
  const top = useZoneLimit(React.useMemo(() => byNeed(q.data?.available ? q.data.zones : [], (z) => [z.level ? LEVELS[z.level].bars : -1], (z) => z.name), [q.data]));
  const wait = waiting(q, 'Crop health is');
  if (wait || !q.data?.available) return <>{wait}</>;
  const { zones } = q.data;
  if (!zones.length) return <EmptyNote>Draw a zone first. Greenness is read for each zone, and each zone gets its own label.</EmptyNote>;
  return (
    <div className="space-y-4">
      <div>
        <ul id={top.listId} className="space-y-4">
          {top.shown.map((z, i) => (
            <li key={z.id} className={i ? 'border-t border-[var(--border)] pt-4' : ''}><Certainty name={z.name} label={z} /></li>
          ))}
        </ul>
        <ShowAllZones limit={top} order="the least sure first" />
      </div>
      <Checked at={q.data.checked_at} />
      <CertaintyNote />
    </div>
  );
}

function WeatherCertainty({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: key('weather', farmId), queryFn: () => apiGet<Forecast>(url(farmId, 'forecast')), staleTime: 60_000, refetchInterval: HALF_HOUR });
  useFollow('weather', farmId);
  const wait = waiting(q, 'Weather is');
  if (wait || !q.data?.available) return <>{wait}</>;
  return (
    <div className="space-y-4">
      <Certainty name="The forecast" label={q.data} />
      <Checked at={q.data.checked_at} />
      <CertaintyNote />
    </div>
  );
}

const PARTS: [keyof Pick<FieldLabels, 'soil' | 'crops' | 'slope'>, string][] = [['soil', 'Soil'], ['crops', 'What grew here'], ['slope', 'Lay of the land']];

function LandCertainty({ farmId }: { farmId: string }) {
  const q = useQuery({
    queryKey: key('land', farmId), queryFn: () => apiGet<Land>(url(farmId, 'land')), staleTime: 60_000,
    // A lookup takes about a minute. Ask again while one is still to come, for two minutes at most.
    refetchInterval: (query) => (query.state.data?.available && query.state.data.pending && query.state.dataUpdateCount < 24 ? 5000 : HALF_HOUR),
  });
  useFollow('land', farmId);
  const [picked, pick] = React.useState<string | null>(null);
  const wait = waiting(q, 'Soil and land facts are');
  if (wait || !q.data?.available) return <>{wait}</>;
  const { fields } = q.data;
  if (!fields.length) return <EmptyNote>Draw the farm's boundary or a zone first. The land facts and their labels fill in by themselves after that.</EmptyNote>;
  const f = fields.find((x) => x.id === picked) ?? fields[0];
  return (
    <div className="space-y-4">
      {fields.length > 1 ? (
        <select aria-label="Field" value={f.id} onChange={(e) => pick(e.target.value)} className="h-9 max-w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]">
          {fields.map((x) => <option key={x.id} value={x.id}>{x.name ?? 'This field'}</option>)}
        </select>
      ) : <p className="text-[13px] font-semibold text-[var(--fg)]">{f.name ?? 'This field'}</p>}
      <ul className="space-y-4">
        {PARTS.map(([part, name], i) => (
          <li key={part} className={i ? 'border-t border-[var(--border)] pt-4' : ''}><Certainty name={name} label={f[part]} /></li>
        ))}
      </ul>
      <Checked at={q.data.checked_at} />
      <CertaintyNote />
    </div>
  );
}

// Last on each tab: these are the notes to the numbers above them.
const panel = { order: 900, title: 'How sure is this?', icon: CircleHelp, capability: 'certainty-labels', reading: true };

const ui: FeatureUi = {
  name: 'certainty-labels',
  farmPanels: [
    { ...panel, id: 'certainty-labels-crop', tab: 'crop', Panel: CropCertainty },
    { ...panel, id: 'certainty-labels-weather', tab: 'weather', Panel: WeatherCertainty },
    { ...panel, id: 'certainty-labels-land', tab: 'land', Panel: LandCertainty },
  ],
};
export default ui;
