// The Reports page's library: every report the person can see, filtered by farm and kind,
// newest first, a page at a time; and every schedule in the account, with Stop.
// Reports are never deleted from here: shared links to them would stop working.
// Notes: docs/core/report-library.md.
import * as React from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiDel, apiGet } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { Button } from '@crm/components/ui/button';
import { useFeatures } from '@crm/features/registry';
import { EXECUTIVE, FIELD, SKIPPED, every, partOf, pick, type Kind, type Row, type Schedule } from './ReportPanel';

const PAGE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// "Dec 18", with the year when it is not this year.
const date = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
};

// Every kind the page knows, whether or not it can be made now, so older reports keep their names.
function useKinds(): Kind[] {
  const { reports } = useFeatures();
  return React.useMemo(() => {
    const all = [FIELD, EXECUTIVE, ...reports];
    return all.filter((k, i) => all.findIndex((x) => x.kind === k.kind) === i);
  }, [reports]);
}

export function ReportLibrary({ farm: start }: { farm?: string | null }) {
  const kinds = useKinds();
  const label = (k: string | null) => kinds.find((x) => x.kind === k)?.label ?? 'Report';
  const [farm, setFarm] = React.useState(start && UUID.test(start) ? start : '');
  const [kind, setKind] = React.useState('');
  const farms = useQuery({ queryKey: ['farm', 'reports', 'farm-choices'], queryFn: () => apiGet<{ id: string; name: string }[]>('/farm/farms') });
  // One more than a page is asked for, to learn whether there is another page.
  const q = useInfiniteQuery({
    queryKey: ['farm', 'reports', 'library', farm, kind],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: String(PAGE + 1) });
      if (farm) p.set('farm_id', farm); if (kind) p.set('kind', kind); if (pageParam) p.set('before', pageParam);
      return apiGet<Row[]>(`/farm/reports?${p}`);
    },
    getNextPageParam: (last) => (last.length > PAGE ? last[PAGE - 1].id : undefined),
  });
  const rows = q.data?.pages.flatMap((p) => p.slice(0, PAGE)) ?? [];
  const named = farms.data?.slice().sort((a, b) => a.name.localeCompare(b.name)) ?? [];
  const filtered = !!(farm || kind);

  return (
    <section className="space-y-3 text-[13px]" aria-labelledby="report-library">
      <h2 id="report-library" className="text-[15px] font-semibold">All reports</h2>
      <div className="flex flex-wrap gap-2">
        <label className="flex flex-col gap-1 text-[12px] text-[var(--fg-muted)]">Farm
          <select className={pick} value={farm} disabled={farms.isLoading} onChange={(e) => setFarm(e.target.value)}>
            <option value="">All farms</option>
            {farm && !named.some((f) => f.id === farm) && <option value={farm}>{farms.isLoading ? 'Loading farms…' : 'A farm not in your list'}</option>}
            {named.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-[var(--fg-muted)]">Kind
          <select className={pick} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All kinds</option>
            {kinds.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
          </select>
        </label>
      </div>
      {farm && farms.isSuccess && !named.some((f) => f.id === farm) && (
        <p className="text-[12px] text-[var(--fg-muted)]">The chosen farm is not among the farms you can see, or is older than the 500 listed. Choose All farms to see every report you can open.</p>
      )}
      {farms.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">Couldn't load your farms for the filter. Reload the page to try again.</p>}
      {q.isLoading && <p className="text-[var(--fg-muted)]">Loading reports…</p>}
      {q.isError && <p role="alert" className="text-[var(--risk-high)]">Couldn't load your reports. Reload the page to try again.</p>}
      {q.isSuccess && rows.length === 0 && (
        <p className="text-[var(--fg-muted)]">{filtered ? 'No reports match these choices. Choose All farms and All kinds to see every report.' : 'No reports yet. Open a farm and choose Reports to make one.'}</p>
      )}
      {rows.length > 0 && (
        <ul>{rows.map((r) => (
          <li key={r.id} className="border-t border-[var(--border)] py-1.5">
            <a className="underline-offset-2 hover:underline" href={`/report.html?report=${r.id}`}>{label(r.kind)}, {r.farm_name ?? (r.farm_archived ? 'an archived farm' : 'whole account')}{partOf(r) ? `, ${partOf(r)}` : ''}</a>
            <span className="text-[var(--fg-muted)]">, {date(r.period_start)} to {date(r.period_end)}, made {date(r.created_at)}</span>
          </li>))}</ul>
      )}
      {q.hasNextPage && (
        <Button size="sm" variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : `Show ${PAGE} older reports`}</Button>
      )}
      {q.isFetchNextPageError && <p role="alert" className="text-[var(--risk-high)]">Couldn't load older reports. Try again.</p>}
      {kind && <p className="text-[12px] text-[var(--fg-muted)]">Some older reports have no kind recorded. They show only under All kinds.</p>}
    </section>
  );
}

// run_state: what the scheduler would decide now ('ok', or why it would skip). made_by: a
// display name, only for someone still in the account; made_by_recorded: anyone was recorded.
type ScheduleRow = Schedule & { farm_name: string | null; made_by: string | null; made_by_recorded: boolean; run_state: string };
const KEY = ['farm', 'report-schedules'];   // the same list the farm page's schedule uses
const IDLE: Record<string, string> = {
  paused: 'None are being made now: this report is paused.',
  not_in_plan: 'None are being made now: this report is not in your plan.',
  read_only: 'None are being made now: your account is read-only until you choose a plan.',
  retired: 'None are being made: this report is no longer offered.',
  not_released: 'None are being made now: this report is not available yet.',
  not_available: 'None are being made: this kind of report is no longer offered.',
  check_failed: "Couldn't check whether these are being made. Reload the page to try again.",
};

export function AllSchedules() {
  const qc = useQueryClient();
  const kinds = useKinds();
  const canStop = useHasRole('report:generate');
  const q = useQuery({ queryKey: KEY, queryFn: () => apiGet<ScheduleRow[]>('/farm/reports/schedules') });
  const [asking, setAsking] = React.useState<string | null>(null);
  const [said, setSaid] = React.useState<string | null>(null);
  const stop = useMutation({
    mutationFn: (s: ScheduleRow) => apiDel(`/farm/reports/schedule/${s.id}`),
    onSuccess: (_r, s) => { setAsking(null); setSaid(`Stopped the ${name(s)}. Reports it already made are kept.`); void qc.invalidateQueries({ queryKey: KEY }); },
    onError: () => { void qc.invalidateQueries({ queryKey: KEY }); },
  });
  const kindOf = (s: ScheduleRow) => kinds.find((k) => k.kind === s.report_type);
  const name = (s: ScheduleRow) => `${(kindOf(s)?.label ?? 'report').toLowerCase()} for ${s.farm_name ?? 'the whole account'}`;
  // Not being made now, from the server's own check (the one the scheduler makes): a next
  // date is shown only when it says 'ok'.
  const idle = (s: ScheduleRow) => (s.run_state === 'ok' ? null : IDLE[s.run_state] ?? IDLE.check_failed);

  return (
    <section className="space-y-3 text-[13px]" aria-labelledby="all-schedules">
      <h2 id="all-schedules" className="text-[15px] font-semibold">All schedules</h2>
      <p className="text-[var(--fg-muted)]">Reports that are made and emailed on their own. To start one, open a farm and choose Reports.</p>
      {said && <p role="status" className="text-[var(--fg)]">{said}</p>}
      {q.isLoading && <p className="text-[var(--fg-muted)]">Loading schedules…</p>}
      {q.isError && <p role="alert" className="text-[var(--risk-high)]">Couldn't load schedules. Reload the page to try again.</p>}
      {q.data?.length === 0 && <p className="text-[var(--fg-muted)]">No reports are scheduled.</p>}
      {!!q.data?.length && (
        <ul>{q.data.map((s) => {
          const note = idle(s);
          return (
            <li key={s.id} className="space-y-1 border-t border-[var(--border)] py-2">
              <p><span className="font-medium">{kindOf(s)?.label ?? 'Report'}, {s.farm_name ?? 'whole account'}</span>{partOf(s) ? `, ${partOf(s)}` : ''}, every {every(s.cadence)}</p>
              <p className="text-[var(--fg-muted)]">
                {s.recipients.length ? `Emailed to ${s.recipients.join(', ')}.` : 'Not emailed to anyone.'}{' '}
                {s.made_by ? `Set up by ${s.made_by}.` : s.made_by_recorded ? 'Set up by someone who has left or has no name set.' : 'Who set it up was not recorded.'}{' '}
                {!note && (Date.parse(s.next_run_at) <= Date.now() ? 'Next one is due now.' : `Next on ${date(s.next_run_at)}.`)}
              </p>
              {note && <p className="text-[var(--fg-muted)]">{note}</p>}
              {s.last_skip_reason && <p role="alert" className="text-[var(--risk-high)]">The last one was not made: {SKIPPED[s.last_skip_reason] ?? 'it could not be made'}.</p>}
              {canStop && asking !== s.id && (
                <Button size="sm" variant="outline" onClick={() => { stop.reset(); setSaid(null); setAsking(s.id); }}>Stop</Button>
              )}
              {canStop && asking === s.id && (
                <div className="rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface-sunken)] p-3">
                  <p>Stop the {name(s)}? No more of these will be made or emailed. Reports it already made are kept.</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" disabled={stop.isPending} onClick={() => stop.mutate(s)}>{stop.isPending ? 'Stopping…' : 'Yes, stop it'}</Button>
                    <Button size="sm" variant="ghost" disabled={stop.isPending} onClick={() => setAsking(null)}>Keep it</Button>
                  </div>
                  {stop.isError && <p role="alert" className="mt-2 text-[var(--risk-high)]">That didn't stop it. It may already have been stopped; the list has been refreshed. Try again if it is still here.</p>}
                </div>
              )}
            </li>);
        })}</ul>
      )}
    </section>
  );
}
