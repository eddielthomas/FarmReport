// Contract and quota risk: for each contract, the volume against the supplier's forecast
// range, as likely / at risk / not enough data. Stored whole when made
// (api/v1/farm/features/scan-forecast/rules.mjs composeContract).
import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiPost } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { Input, Label } from '@crm/components/ui/input';
import { ReportDoc, ReportSection } from '@crm/components/farm/ReportDoc';
import type { StoredReport } from '../registry';
import { rangeWords, UNIT_WORDS } from './shared';

interface Row {
  supplier: string; crop: string; season: number; contracted: { volume: number; unit: string };
  status: 'likely' | 'at_risk' | 'not_enough_data'; status_words: string; why: string;
  forecast: { unit: string; low: number; high: number } | null; farms_counted: number; unqualified: boolean;
}
interface Body { made_at: string; season: number | null; contracts: Row[]; highlights: string[]; not: string[]; missing: string[]; sources: string[] }

// Words always beside the mark: never colour alone.
const MARK: Record<Row['status'], string> = { likely: '✓', at_risk: '!', not_enough_data: '?' };

export function ContractReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as Body;
  return (
    <ReportDoc r={r} heading="Contract and quota risk" kind={b.season ? `Season ${b.season}` : 'Every season'} missing={b.missing ?? []} sources={b.sources ?? []}
      facts={[`${b.contracts.length} contract${b.contracts.length === 1 ? '' : 's'}`]}>
      <section className="mt-6 break-inside-avoid border-2 border-[var(--fg)] p-4">
        <h2 className="text-[16px] font-semibold">What this is, and what it is not</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">{b.not.map((s) => <li key={s}>{s}</li>)}</ul>
      </section>
      <section className="mt-6"><h2 className="text-[18px] font-semibold">In short</h2><ul className="mt-2 list-disc space-y-1.5 pl-5">{b.highlights.map((h) => <li key={h}>{h}</li>)}</ul></section>
      <ReportSection title="Supplier by supplier">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-left text-[13px]">
            <thead className="text-[12px] text-[var(--fg-muted)]"><tr className="border-b border-[var(--border-strong)]"><th className="py-2 pr-3 font-medium">Supplier</th><th className="py-2 pr-3 font-medium">Crop, season</th><th className="py-2 pr-3 text-right font-medium">Contracted</th><th className="py-2 pr-3 text-right font-medium">Forecast range</th><th className="py-2 font-medium">Outlook</th></tr></thead>
            <tbody>
              {b.contracts.map((c) => (
                <tr key={`${c.supplier}|${c.crop}|${c.season}`} className="break-inside-avoid border-b border-[var(--border)] align-top">
                  <td className="py-2 pr-3">{c.supplier}</td>
                  <td className="py-2 pr-3">{c.crop}, {c.season}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{c.contracted.volume.toLocaleString('en-US')} {UNIT_WORDS[c.contracted.unit] ?? c.contracted.unit}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{c.forecast ? rangeWords(c.forecast.low, c.forecast.high, c.forecast.unit) : <span className="text-[var(--fg-muted)]">No range</span>}</td>
                  <td className="py-2">
                    <p className="font-semibold"><span aria-hidden className="mr-1">{MARK[c.status]}</span>{c.status_words}</p>
                    <p className="text-[12px] text-[var(--fg-muted)]">{c.why}</p>
                    {c.unqualified && <p className="mt-0.5 text-[12px]"><span className="rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] px-1.5 py-px font-medium">Not yet qualified</span> <span className="text-[var(--fg-muted)]">It rests on forecasts the service has not qualified.</span></p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ReportSection>
    </ReportDoc>
  );
}

const MADE_NOT: Record<string, string> = {
  nothing_to_report: 'There are no contracted volumes for that season yet. Add them on the Contracted volumes page. No report was made and you were not charged.',
  whole_account_only: 'This report is for people who see every supplier in the account.',
  feature_not_available: 'This report cannot be made on your account right now. You were not charged.',
  feature_not_in_plan: 'This report is not in your plan. You were not charged.',
  not_enough_credits: 'Not enough credits for this report. See Billing for your balance.',
};

export function MakeContractReport({ onMade }: { farmId?: string; onMade: (reportId: string) => void }) {
  const qc = useQueryClient();
  const id = React.useId();
  const [season, setSeason] = React.useState(String(new Date().getUTCFullYear() + 1));
  const valid = /^20[0-9]{2}$/.test(season);
  const make = useMutation({
    mutationFn: () => apiPost<{ id: string }>('/farm/reports/generate', { type: 'contract', input: { season: Number(season) } }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['farm', 'reports'] }); onMade(r.id); },
  });
  return (
    <form className="space-y-3 text-[13px]" onSubmit={(e) => { e.preventDefault(); if (valid && !make.isPending) make.mutate(); }}>
      <div className="max-w-[220px]">
        <Label htmlFor={`${id}-season`} className="text-[13px] font-medium normal-case tracking-normal text-[var(--fg)]">Season (harvest year)</Label>
        <Input id={`${id}-season`} inputMode="numeric" value={season} onChange={(e) => { make.reset(); setSeason(e.target.value.trim()); }} aria-invalid={!valid} />
        {!valid && <p className="mt-1 text-[12px] text-[var(--risk-high)]">Give a year, such as 2027.</p>}
      </div>
      <p className="text-[12px] text-[var(--fg-muted)]">Every contract you entered for that season, against the newest forecasts for each supplier's farms. Supplier names are in the report, and anyone you share it with will see them.</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!valid || make.isPending || make.isSuccess}>{make.isPending ? 'Making it…' : 'Make contract risk report'}</Button>
        {make.isSuccess && <span role="status">Report made. Opening it…</span>}
      </div>
      {make.isError && <p role="alert" className="text-[var(--risk-high)]">{make.error instanceof ApiError ? MADE_NOT[make.error.message] ?? "That didn't work, and you were not charged. Try again." : 'We lost the connection. Look at the list of reports before trying again: it may have been made.'}</p>}
    </form>
  );
}
