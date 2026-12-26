// Making a season review: pick the year, and the season's first and last day. The usual
// dates for the farm's crops come from the server and are said to be a default.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiGet, apiPost } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { Input, Label } from '@crm/components/ui/input';
import { EmptyNote } from '@crm/components/farm/Panel';

interface Usual { year: number; start: string; end: string; basis: string; years: number[]; today: string; first_year?: number }

// The same limits as the server (api/v1/farm/features/report-season/rules.mjs).
const FIRST_YEAR = 2016; const MIN_DAYS = 28; const MAX_DAYS = 399;
const DAY = 86_400_000;
const span = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY) + 1;
const MADE_NOT: Record<string, string> = {
  not_enough_credits: 'Not enough credits for this report. See Billing for your balance.',
  // The server gives this one answer for several reasons, so it names them all.
  nothing_to_report: 'There was nothing this review could use between these dates: no clear satellite pass that counts, or crop health is not part of this account. No report was made and you were not charged.',
  feature_not_available: 'This report cannot be made on your account right now. You were not charged.',
  feature_not_in_plan: 'This report is not in your plan. You were not charged.',
  invalid_period: 'These dates cannot be used. The season can be at most 399 days long.',
};
const label = 'text-[13px] font-medium normal-case tracking-normal text-[var(--fg)]';
const pick = 'h-9 max-w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]';

// → what is wrong with the dates, in words, or null.
function problem(start: string, end: string, today: string) {
  if (!start || !end) return 'Choose the first and the last day of the season.';
  if (start < `${FIRST_YEAR}-01-01`) return `Satellite passes go back to ${FIRST_YEAR}. Choose a later start.`;
  if (start > today) return 'This season has not started yet. Choose an earlier start.';
  const n = span(start, end);
  if (n < MIN_DAYS) return `The season must be at least ${MIN_DAYS} days long, and end after it starts.`;
  if (n > MAX_DAYS) return `The season can be at most ${MAX_DAYS} days long.`;
  return null;
}

export default function MakeSeasonReview({ farmId, onMade }: { farmId?: string; onMade: (reportId: string) => void }) {
  const qc = useQueryClient();
  const id = React.useId();
  const [year, setYear] = React.useState<number | null>(null);
  const [dates, setDates] = React.useState<{ start: string; end: string } | null>(null);
  const usual = useQuery({
    queryKey: ['farm', 'report-season', farmId, year], enabled: !!farmId,
    queryFn: () => apiGet<Usual>(`/farm/farms/${farmId}/report-season/season${year ? `?year=${year}` : ''}`),
  });
  // A new year brings its usual dates.
  React.useEffect(() => { if (usual.data) setDates({ start: usual.data.start, end: usual.data.end }); }, [usual.data]);
  const make = useMutation({
    mutationFn: () => apiPost<{ id: string }>('/farm/reports/generate', {
      farm_id: farmId, type: 'season', period: { start: `${dates!.start}T00:00:00.000Z`, end: `${dates!.end}T23:59:59.999Z` },
      // The same days again: the server makes nothing for dates nobody chose.
      input: { start: dates!.start, end: dates!.end },
    }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['farm', 'reports'] }); onMade(r.id); },
  });

  if (!farmId) return null;
  if (usual.isError) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn&rsquo;t load the usual season for this farm. Reload the page to try again.</p>;
  if (!usual.data || !dates) return <EmptyNote>Loading…</EmptyNote>;

  const u = usual.data;
  const thisYear = Number(u.today.slice(0, 4));
  // From the first year whose usual dates start in or after ${FIRST_YEAR} (winter wheat and
  // farms south of the equator start the year before).
  const first = Math.max(FIRST_YEAR, u.first_year ?? FIRST_YEAR);
  const years = Array.from({ length: Math.max(0, thisYear - first + 1) }, (_, i) => thisYear - i);
  const isUsual = dates.start === u.start && dates.end === u.end;
  const wrong = problem(dates.start, dates.end, u.today);
  const change = (next: Partial<{ start: string; end: string }>) => { make.reset(); setDates({ ...dates, ...next }); };

  return (
    <form className="space-y-3 text-[13px]" onSubmit={(e) => { e.preventDefault(); if (!wrong && !make.isPending) make.mutate(); }}>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor={`${id}-year`} className={label}>Season</Label>
          <select id={`${id}-year`} className={`${pick} mt-1 block`} value={u.year} onChange={(e) => { make.reset(); setYear(Number(e.target.value)); }}>
            {years.map((y) => <option key={y} value={y}>{y}{u.years.includes(y) ? '' : ' (no readings held)'}</option>)}
          </select>
        </div>
        <div>
          <Label htmlFor={`${id}-start`} className={label}>First day</Label>
          <Input id={`${id}-start`} type="date" className="mt-1 w-[10.5rem]" value={dates.start} min={`${FIRST_YEAR}-01-01`} max={u.today} onChange={(e) => change({ start: e.target.value })} />
        </div>
        <div>
          <Label htmlFor={`${id}-end`} className={label}>Last day</Label>
          <Input id={`${id}-end`} type="date" className="mt-1 w-[10.5rem]" value={dates.end} min={dates.start || undefined} onChange={(e) => change({ end: e.target.value })} />
        </div>
      </div>
      <p className="text-[12px] text-[var(--fg-muted)]">
        {isUsual ? <>These dates are a default: {u.basis} Change them to match your own season.</>
          : <>You changed the dates. <button type="button" className="underline underline-offset-2" onClick={() => change({ start: u.start, end: u.end })}>Use the usual dates</button> ({u.basis})</>}
      </p>
      {dates.end > u.today && !wrong && <p className="text-[12px] text-[var(--fg-muted)]">This season has not ended. The review will cover it up to today.</p>}
      {wrong && <p role="alert" className="text-[var(--risk-high)]">{wrong}</p>}
      <Button type="submit" disabled={!!wrong || make.isPending || make.isSuccess}>{make.isPending ? 'Making it…' : 'Make season review'}</Button>
      {make.isError && <p role="alert" className="text-[var(--risk-high)]">{MADE_NOT[(make.error as ApiError).message] ?? "That didn't work, and you were not charged. Try again."}</p>}
    </form>
  );
}
