// The green-cover evidence report, and the form that makes one. The report is the same
// page for the customer, for paper, and for someone who opened a shared link.
// Everything shown was stored when the report was made: api/v1/farm/features/stewardship/report.mjs.
import * as React from 'react';
import { useMutation } from '@tanstack/react-query';
import { ApiError, apiPost } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { ReportDoc, ReportSection, reportDay } from '@crm/components/farm/ReportDoc';
import type { StoredReport } from '../registry';
import { PassTable, day, seasonLabel, useEvidence, type Looked, type Pass, type Verdict } from './shared';

interface Body {
  account: string | null; farm: { name: string; acres: number | null }; season: number; green_line: number; about: string;
  highlights: string[]; cannot_tell: string[]; missing: string[]; sources: string[];
  fields: {
    name: string; acres: number; cash_off: string; next_in: string; is_default: boolean; looked: Looked;
    verdict: Verdict; clear: number; green: number; says: string; passes: Pass[];
  }[];
}

export function GreenCoverReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as Body;
  const fields = b.fields ?? [];
  return (
    <ReportDoc r={r} heading={b.farm.name} kind="Green cover evidence" missing={b.missing ?? []} sources={b.sources ?? []}
      facts={[b.farm.acres !== null && `${b.farm.acres.toLocaleString()} acres`, `after the ${b.season} harvest`, !!b.account && `for ${b.account}`]}>
      <p className="mt-5 max-w-[75ch]">{b.about}</p>

      <ReportSection title="In short">
        <ul className="list-disc space-y-1.5 pl-5">{(b.highlights ?? []).map((h) => <li key={h}>{h}</li>)}</ul>
        <p className="mt-3 text-[13px] text-[var(--fg-muted)]">A satellite pass counts as green cover when the field's greenness is {b.green_line.toFixed(2)} or more.</p>
      </ReportSection>

      {fields.map((f, i) => (
        <ReportSection key={i} title={f.name}>
          <div className="break-inside-avoid">
            <p className="text-[13px] tabular-nums text-[var(--fg-muted)]">
              {f.acres.toLocaleString()} acres. Cash crop off {day(f.cash_off, true)}. Next crop in {day(f.next_in, true)}.
              {f.is_default ? ' These are default dates: none were given for this field.' : ' Dates given by the account holder.'}
            </p>
            <p className="mt-2 text-[16px] font-semibold">{f.says}</p>
            <p className="mt-1 text-[13px] tabular-nums text-[var(--fg-muted)]">
              Satellite passes from {day(f.looked.start, true)} to {day(f.looked.end, true)} were looked at.
              {!f.looked.whole && ' That is only part of the time between the two crops.'}
            </p>
          </div>
          {f.passes.length > 0 && <div className="mt-3"><PassTable passes={f.passes} /></div>}
        </ReportSection>
      ))}

      <ReportSection title="What this cannot tell">
        <ul className="list-disc space-y-1 pl-5 text-[13px]">{(b.cannot_tell ?? []).map((c) => <li key={c}>{c}</li>)}</ul>
      </ReportSection>
    </ReportDoc>
  );
}

const WHY: Record<string, string> = {
  not_enough_credits: 'Not enough credits for this report. See Billing for your balance.',
  nothing_to_report: 'No clear satellite pass fell between these dates, so there is nothing to report. You were not charged.',
};
const LONGEST = 400 * 86_400_000;   // the longest period a report may cover

// Choose a season; the report then covers the days between the two crops on every zone.
export function MakeGreenCoverReport({ farmId, onMade }: { farmId?: string; onMade: (reportId: string) => void }) {
  const [season, setSeason] = React.useState<number | null>(null);
  const q = useEvidence(farmId, season);
  const d = q.data;
  // From the first cash crop off to the last next crop in, or to now if that is still ahead.
  const period = React.useMemo(() => {
    if (!d?.zones.length) return null;
    const now = Date.now();
    const end = Math.min(now, Math.max(...d.zones.map((z) => Date.parse(`${z.next_in}T00:00:00Z`))));
    const start = Math.max(Math.min(...d.zones.map((z) => Date.parse(`${z.cash_off}T00:00:00Z`))), end - LONGEST);
    return start < end ? { start: new Date(start).toISOString(), end: new Date(end).toISOString() } : null;
  }, [d]);
  const make = useMutation({
    mutationFn: () => apiPost<{ id: string }>('/farm/reports/generate', { farm_id: farmId, type: 'verification', period, input: { season: d!.season } }),
    onSuccess: (r) => onMade(r.id),
  });

  if (!farmId) return null;
  if (q.isLoading) return <p className="text-[var(--fg-muted)]">Loading…</p>;
  if (q.isError || !d) return <p role="alert" className="text-[var(--risk-high)]">Couldn't load the seasons. Reload the page to try again.</p>;
  if (!d.zones.length) return <p className="text-[var(--fg-muted)]">Draw a zone first. This report goes zone by zone.</p>;
  const defaults = d.zones.filter((z) => z.is_default).length;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="block text-[12px] text-[var(--fg-muted)]">Season
          <select className="mt-1 block h-9 max-w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]"
            value={season ?? d.season} onChange={(e) => { make.reset(); setSeason(Number(e.target.value)); }}>
            {[...new Set([d.season, ...d.seasons])].sort((a, b) => b - a).map((y) => <option key={y} value={y}>{seasonLabel(y)}</option>)}
          </select>
        </label>
        {period && <Button disabled={q.isPlaceholderData || make.isPending || make.isSuccess} onClick={() => make.mutate()}>{make.isPending ? 'Making it…' : 'Make report'}</Button>}
      </div>
      {q.isPlaceholderData ? <p role="status" className="text-[var(--fg-muted)]">Loading that season…</p> : period
        ? <p className="text-[12px] tabular-nums text-[var(--fg-muted)]">Covers {reportDay(period.start, true)} to {reportDay(period.end, true)}.
            {defaults > 0 && ` ${defaults} of ${d.zones.length} ${d.zones.length === 1 ? 'zone uses' : 'zones use'} our default dates. Set each zone's own dates on the Crop tab first for a truer report.`}</p>
        : <p className="text-[var(--fg-muted)]">No cash crop is off yet in this season, so there is nothing to report.</p>}
      {make.isError && <p role="alert" className="text-[var(--risk-high)]">{WHY[(make.error as ApiError).message] ?? "That didn't work, and you were not charged. Try again."}</p>}
    </div>
  );
}
