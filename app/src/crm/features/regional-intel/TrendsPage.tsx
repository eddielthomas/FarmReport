// /operations.html?view=regional-intel: regional trends for an organization's areas.
// Only groups of farms, never one farm. Server: api/v1/farm/features/regional-intel.
// Notes: docs/features/regional-intel.md. Names are shown only as React text, which escapes them.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { apiGet, ApiError } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { Button } from '@crm/components/ui/button';
import { ShowAllZones, useListLimit } from '@crm/components/farm/ZoneListLimit';
import { AREA_KIND, METRICS, METRIC_WORDS, errorWords, monthName, ofMetric, ruleWords, spread, value, type Areas, type Group, type Metric, type Trends } from './words';

const card = 'min-w-0 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5';
const muted = 'text-[12px] text-[var(--fg-muted)]';
const failed = 'text-[13px] text-[var(--risk-high)]';
const select = 'h-9 w-full max-w-[420px] rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]';

// Asked once per page load at most: the top-bar link and the page share this answer.
export const areasQuery = {
  queryKey: ['farm', 'regional-intel', 'areas'],
  queryFn: () => apiGet<Areas>('/farm/regional-intel'),
  staleTime: 10 * 60_000,
  retry: false,
} as const;

/** Around the top-bar link: shown only to an account that has at least one area. */
export function AreaLink({ children }: { children: React.ReactNode }) {
  const q = useQuery(areasQuery);
  return q.data && q.data.areas.length > 0 ? <>{children}</> : null;
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[880px] px-5 py-6 sm:px-8">
        <nav className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--accent)]">Farms</a><ChevronRight className="size-3" aria-hidden /><span>Regional trends</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Regional trends</h1>
        <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">
          Trends for the areas Report.Farm has set up for your account, made only from farms that chose to take part. You see groups of farms, never a single farm.
        </p>
        {children}
      </div>
    </div>
  );
}

const codeOf = (e: unknown) => (e instanceof ApiError ? e.message : '');

export default function TrendsPage() {
  const q = useQuery(areasQuery);
  const [chosen, setChosen] = React.useState<string | null>(null);
  if (q.isPending) return <Frame><EmptyNote>Loading your areas…</EmptyNote></Frame>;
  if (q.isError || !q.data) {
    return (
      <Frame>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <p role="alert" className={failed}>{codeOf(q.error) === 'whole_account_only' ? errorWords('whole_account_only') : "Couldn't load your areas."}</p>
          {codeOf(q.error) !== 'whole_account_only' && <Button size="sm" variant="outline" onClick={() => { void q.refetch(); }} disabled={q.isFetching}>{q.isFetching ? 'Trying…' : 'Try again'}</Button>}
        </div>
      </Frame>
    );
  }
  const { areas, rule } = q.data;
  if (!areas.length) {
    return <Frame><p className="mt-4 text-[13px]">No areas are set up for your account yet. Ask Report.Farm to add the county, district or cooperative area you want trends for.</p></Frame>;
  }
  const areaId = chosen && areas.some((a) => a.id === chosen) ? chosen : areas[0].id;
  return (
    <Frame>
      {areas.length > 1 && (
        <div className="mt-4 space-y-1">
          <label htmlFor="ri-area" className="block text-[13px] font-medium">Area</label>
          <select id="ri-area" className={select} value={areaId} onChange={(e) => setChosen(e.target.value)}>
            {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
      )}
      <AreaTrends areaId={areaId} ruleText={ruleWords(rule)} />
    </Frame>
  );
}

function AreaTrends({ areaId, ruleText }: { areaId: string; ruleText: string }) {
  const q = useQuery({ queryKey: ['farm', 'regional-intel', 'area', areaId], queryFn: () => apiGet<Trends>(`/farm/regional-intel/areas/${areaId}`), staleTime: 5 * 60_000 });
  if (q.isPending) return <EmptyNote>Loading trends…</EmptyNote>;
  if (q.isError || !q.data) {
    return (
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <p role="alert" className={failed}>Couldn't load the trends for this area.</p>
        <Button size="sm" variant="outline" onClick={() => { void q.refetch(); }} disabled={q.isFetching}>{q.isFetching ? 'Trying…' : 'Try again'}</Button>
      </div>
    );
  }
  const { area, groups } = q.data;
  return (
    <div className="mt-4 grid gap-5">
      <section className={card} aria-labelledby="ri-about">
        <h2 id="ri-about" className="text-[16px] font-semibold">{area.name}</h2>
        <p className={muted}>{AREA_KIND[area.kind] ?? 'Area'}, about {area.acres.toLocaleString('en-US')} acres. The last 12 months, newest first.</p>
        <ul className="mt-2 max-w-[75ch] list-disc space-y-1 pl-5 text-[13px]">
          <li>{ruleText}</li>
          <li>Numbers are rounded and farm counts are given as bands, so a small change does not show.</li>
          <li>&ldquo;Middle&rdquo; is the value half the farms are above and half below. &ldquo;Middle half&rdquo; is the range the middle half of farms fall in: the wider it is, the more farms differ.</li>
          <li>The farms in a group can change from month to month, so a change in the middle value can be a change of farms, not of crops.</li>
          <li>Only zones whose grower set a crop and growth stage are counted. These numbers do not say why one group differs from another.</li>
        </ul>
      </section>
      {groups.length === 0 && (
        <section className={card}>
          <p className="text-[13px]">No group in this area has enough farms to show yet. A group appears once enough farms from enough different customers take part.</p>
        </section>
      )}
      {METRICS.map((m) => {
        const list = ofMetric(groups, m);
        return list.length ? <MetricSection key={m} m={m} list={list} /> : null;
      })}
    </div>
  );
}

// One measure: its crops and stages by name, the first 10 shown, the rest behind one button.
function MetricSection({ m, list }: { m: Metric; list: Group[] }) {
  const top = useListLimit(list);
  return (
    <section className={card} aria-labelledby={`ri-${m}`}>
      <h2 id={`ri-${m}`} className="text-[16px] font-semibold">{METRIC_WORDS[m].name}</h2>
      <p className={`${muted} max-w-[75ch]`}>{METRIC_WORDS[m].about}</p>
      <div id={top.listId} className="mt-3 grid gap-4">{top.shown.map((g) => <GroupTable key={`${g.crop}|${g.stage}`} g={g} />)}</div>
      <ShowAllZones limit={top} noun="crops and stages" order="by crop name" />
    </section>
  );
}

function GroupTable({ g }: { g: Group }) {
  const title = `${g.crop_name}${g.stage_name ? `, ${g.stage_name.toLowerCase()}` : ''}`;
  return (
    <div className="break-inside-avoid">
      <h3 className="text-[14px] font-semibold">{title}</h3>
      {/* A wide table scrolls inside its own box, not the page. */}
      <div className="mt-1 overflow-x-auto">
        <table className="w-full min-w-[340px] text-[13px]">
          <caption className="sr-only">{title}: farms, middle value and middle half, by month</caption>
          <thead>
            <tr className="text-left text-[12px] text-[var(--fg-muted)]">
              <th scope="col" className="py-1.5 pr-3 font-medium">Month</th>
              <th scope="col" className="py-1.5 pr-3 font-medium">Farms</th>
              <th scope="col" className="py-1.5 pr-3 text-right font-medium">Middle</th>
              <th scope="col" className="py-1.5 text-right font-medium">Middle half</th>
            </tr>
          </thead>
          <tbody>
            {g.months.map((m) => (
              <tr key={m.month} className="border-t border-[var(--border)]">
                <th scope="row" className="py-1.5 pr-3 text-left font-medium">{monthName(m.month)}</th>
                <td className="py-1.5 pr-3">{m.farms}</td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{value(g.metric, m.middle)}</td>
                <td className="py-1.5 text-right tabular-nums">{spread(g.metric, m.low, m.high)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
