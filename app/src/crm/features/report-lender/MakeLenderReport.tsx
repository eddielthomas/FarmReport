// Making a lender report: pick the field, then make it. It covers this calendar year up to
// the moment it is made (the server's clock: no end is sent). While the field's soil, slope
// and crop history are still being looked up, the button waits, so nobody pays the full
// price for a report that would leave them out only because they were a minute late.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiGet, apiPost } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { Label } from '@crm/components/ui/input';
import { useCapability } from '@crm/lib/catalogue';

interface Zone { id: string; name: string }
type Part = { data?: unknown; none?: string; failed?: boolean } | null;
interface LandField { id: string; soil: Part; crops: Part; terrain: Part }

const MADE_NOT: Record<string, string> = {
  not_enough_credits: 'Not enough credits for this report. See Billing for your balance.',
  nothing_to_report: 'We hold nothing about this field yet: no soil or crop history, no greenness readings and no alerts. No report was made and you were not charged.',
  not_found: 'That field is no longer on this farm. Reload the page and pick it again. You were not charged.',
  feature_not_available: 'This report cannot be made on your account right now. You were not charged.',
  feature_not_in_plan: 'This report is not in your plan. You were not charged.',
};
const pick = 'mt-1 h-9 w-full max-w-[360px] rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]';

export function MakeLenderReport({ farmId, onMade }: { farmId?: string; onMade: (reportId: string) => void }) {
  const qc = useQueryClient();
  const id = React.useId();
  const zones = useQuery({ queryKey: ['farm', 'zones', farmId], enabled: !!farmId, queryFn: () => apiGet<Zone[]>(`/farm/farms/${farmId}/zones`) });
  const [chosen, choose] = React.useState('');
  const zone = zones.data?.find((z) => z.id === chosen) ?? zones.data?.[0];
  // The same list the farm's Land tab shows. Asking for it also starts any lookup that is due.
  const landOn = useCapability('land-profile').usable;
  const land = useQuery({
    queryKey: ['farm', 'land', farmId], enabled: !!farmId && landOn,
    queryFn: () => apiGet<{ working: boolean; fields: LandField[] }>(`/farm/farms/${farmId}/land`),
    refetchInterval: (s) => (s.state.data?.working ? 3000 : false),
  });
  const lf = zone && land.data?.fields.find((f) => f.id === zone.id);
  const unasked = !!zone && !!land.data && (!lf || [lf.soil, lf.crops, lf.terrain].some((p) => p === null));
  const waiting = unasked && !!land.data?.working;
  const make = useMutation({
    mutationFn: () => {
      const today = new Date();
      return apiPost<{ id: string }>('/farm/reports/generate', { farm_id: farmId, type: 'lender', input: { zone_id: zone!.id },
        period: { start: new Date(Date.UTC(today.getUTCFullYear(), 0, 1)).toISOString() } });
    },
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['farm', 'reports'] }); onMade(r.id); },
  });

  if (!farmId) return null;
  if (zones.isLoading) return <p className="text-[13px] text-[var(--fg-muted)]">Loading your fields…</p>;
  if (zones.isError) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load your fields. Reload the page to try again.</p>;
  if (!zone) return <p className="text-[13px] text-[var(--fg-muted)]">This report is about one field, and this farm has no fields drawn yet. Draw one on the farm's map first.</p>;

  return (
    <form className="space-y-3 text-[13px]" onSubmit={(e) => { e.preventDefault(); if (!make.isPending && !waiting) make.mutate(); }}>
      <div>
        <Label htmlFor={`${id}-zone`} className="text-[13px] font-medium normal-case tracking-normal text-[var(--fg)]">Field</Label>
        <select id={`${id}-zone`} className={pick} value={zone.id} onChange={(e) => { make.reset(); choose(e.target.value); }}>
          {zones.data!.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
        </select>
        <p className="mt-1 text-[12px] text-[var(--fg-muted)]">It covers this year to today, and compares it with earlier years where we hold readings. The field's name and your farm's name are in the report, and anyone you share it with will see them.</p>
      </div>
      {waiting && <p role="status" className="text-[var(--fg-muted)]">We are looking up this field's soil, slope and crop history. This takes about a minute. You can make the report as soon as they are in.</p>}
      {unasked && !waiting && <p className="text-[var(--fg-muted)]">Some of this field's soil, slope or crop history has not been looked up yet. The report will say which parts are missing. To wait for them, open the farm's Land tab and come back in a few minutes.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={make.isPending || make.isSuccess || waiting}>{make.isPending ? 'Making it…' : 'Make lender report'}</Button>
        {make.isSuccess && <span role="status">Report made. Opening it…</span>}
      </div>
      {make.isError && (
        <p role="alert" className="text-[var(--risk-high)]">
          {make.error instanceof ApiError ? MADE_NOT[make.error.message] ?? "That didn't work, and you were not charged. Try again."
            : 'We lost the connection while the report was being made. Reload the page and look at the list of reports before trying again: it may have been made.'}
        </p>
      )}
    </form>
  );
}
