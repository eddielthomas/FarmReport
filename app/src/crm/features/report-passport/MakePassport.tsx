// Making a field passport: choose the field, then make it.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiGet, apiPost } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { Label } from '@crm/components/ui/input';

interface Zone { id: string; name: string; acres: number | null }

const MADE_NOT: Record<string, string> = {
  not_enough_credits: 'Not enough credits for this passport. See Billing for your balance.',
  nothing_to_report: 'We hold nothing about this field yet beyond its outline, so no passport was made and you were not charged.',
  feature_not_available: 'Passports cannot be made on your account right now. You were not charged.',
  feature_not_in_plan: 'Passports are not in your plan. You were not charged.',
  not_found: 'This field could not be found. Reload the page and choose it again. You were not charged.',
};
const pick = 'mt-1 h-9 w-full max-w-[420px] rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]';

export default function MakePassport({ farmId, onMade }: { farmId?: string; onMade: (reportId: string) => void }) {
  const qc = useQueryClient();
  const id = React.useId();
  const zones = useQuery({
    queryKey: ['farm', 'report-passport', 'zones', farmId], enabled: !!farmId,
    queryFn: () => apiGet<Zone[]>(`/farm/farms/${farmId}/report-passport/zones`),
  });
  const [chosen, choose] = React.useState('');
  const zoneId = chosen || zones.data?.[0]?.id || '';
  const make = useMutation({
    // A passport has no period: it is everything we hold up to the moment the server makes it.
    mutationFn: () => apiPost<{ id: string }>('/farm/reports/generate', { farm_id: farmId, type: 'passport', input: { zone_id: zoneId } }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['farm', 'reports'] }); onMade(r.id); },
  });

  if (!farmId) return null;
  if (zones.isLoading) return <p className="text-[13px] text-[var(--fg-muted)]">Loading your fields…</p>;
  if (zones.isError) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load your fields. Reload the page to try again.</p>;
  if (!zones.data?.length) return <p className="text-[13px] text-[var(--fg-muted)]">A passport is about one field. Draw a field on this farm first, then come back here.</p>;

  return (
    <form className="space-y-3 text-[13px]" onSubmit={(e) => { e.preventDefault(); if (zoneId && !make.isPending) make.mutate(); }}>
      <div>
        <Label htmlFor={`${id}-zone`} className="text-[13px] font-medium normal-case tracking-normal text-[var(--fg)]">Field</Label>
        <select id={`${id}-zone`} className={pick} value={zoneId} onChange={(e) => { make.reset(); choose(e.target.value); }}>
          {zones.data.map((z) => <option key={z.id} value={z.id}>{z.name}{z.acres !== null ? `, ${z.acres.toLocaleString('en-US')} acres` : ''}</option>)}
        </select>
        <p className="mt-1 text-[12px] text-[var(--fg-muted)]">Everything we hold about this field, oldest first, sealed so a copy can be checked. Anyone you share it with sees the field's and the farm's names.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!zoneId || make.isPending || make.isSuccess}>{make.isPending ? 'Making it…' : 'Make passport'}</Button>
        {make.isSuccess && <span role="status">Passport made. Opening it…</span>}
      </div>
      {make.isError && (
        <p role="alert" className="text-[var(--risk-high)]">
          {make.error instanceof ApiError ? MADE_NOT[make.error.status === 404 ? 'not_found' : make.error.message] ??"That didn't work, and you were not charged. Try again."
            : 'We lost the connection while the passport was being made. Reload the page and look at the list of reports before trying again: it may have been made.'}
        </p>
      )}
    </form>
  );
}
