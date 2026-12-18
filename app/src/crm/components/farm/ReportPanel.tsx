// Make a field report, find earlier ones, and have it made and emailed on a schedule.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiDel, apiGet, apiPost } from '@crm/lib/api';
import { useAuthStore, useHasRole } from '@crm/lib/auth-store';
import { creditPrice, useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';

interface Row { id: string; kind: string | null; title: string; period_start: string; period_end: string; created_at: string; type: string }
interface Schedule { id: string; farm_id: string; report_type: string; cadence: 'daily' | 'weekly' | 'monthly'; recipients: string[]; next_run_at: string; last_run_at: string | null; last_skip_reason: string | null }

const WHY: Record<string, string> = {
  not_enough_credits: 'Not enough credits for this report. See Billing for your balance.',
  nothing_to_report: 'There is nothing to report yet, so you were not charged. Draw a zone and try again after the first satellite readings.',
};
const SKIPPED: Record<string, string> = { not_enough_credits: 'not enough credits', nothing_to_report: 'there was nothing to report', paused: 'reports are paused', not_in_plan: 'reports are not in your plan' };
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const pick = 'h-9 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]';

export function ReportPanel({ farmId }: { farmId: string }) {
  const qc = useQueryClient();
  const canMake = useHasRole('report:generate');
  const cap = useCapability('report.field'); const price = cap.item ? creditPrice(cap.item) : null;
  const [days, setDays] = React.useState(30);
  const list = useQuery({ queryKey: ['farm', 'reports', farmId], queryFn: () => apiGet<Row[]>(`/farm/reports?farm_id=${farmId}`) });
  const make = useMutation({
    mutationFn: () => apiPost<{ id: string }>('/farm/reports/generate', { farm_id: farmId, type: 'field', period: { start: new Date(Date.now() - days * 86_400_000).toISOString(), end: new Date().toISOString() } }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['farm', 'reports', farmId] }); window.location.assign(`/report.html?report=${r.id}`); },
  });
  return (
    <div className="space-y-4 text-[13px]">
      <p className="text-[var(--fg-muted)]">Crop health, alerts, weather, soil and crop history for every field, ready to print or share.</p>
      {canMake && cap.usable && (
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Period" className={pick} value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={365}>Last 12 months</option>
            </select>
            <Button disabled={make.isPending || make.isSuccess} onClick={() => make.mutate()}>{make.isPending ? 'Making it…' : 'Make report'}</Button>
          </div>
          {price && <p className="mt-1.5 text-[12px] text-[var(--fg-muted)]">{price} each</p>}
          {make.isError && <p role="alert" className="mt-1.5 text-[var(--risk-high)]">{WHY[(make.error as ApiError).message] ?? "That didn't work, and you were not charged. Try again."}</p>}
        </div>
      )}
      {!!list.data?.length && (
        <ul>{list.data.slice(0, 5).map((r) => (
          <li key={r.id} className="border-t border-[var(--border)] py-1.5"><a className="underline-offset-2 hover:underline" href={`/report.html?report=${r.id}`}>{day(r.period_start)} to {day(r.period_end)}</a>
            <span className="text-[var(--fg-muted)]">, made {day(r.created_at)}{r.kind && r.kind !== 'field' ? ', executive' : ''}</span></li>))}</ul>
      )}
      {canMake && cap.usable && <Plan farmId={farmId} price={price} />}
    </div>
  );
}

function Plan({ farmId, price }: { farmId: string; price: string | null }) {
  const qc = useQueryClient(); const key = ['farm', 'report-schedules'];
  const me = useAuthStore((s) => s.user); const owner = useHasRole('account:owner');
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Schedule[]>('/farm/reports/schedules') });
  const team = useQuery({ queryKey: ['team'], enabled: owner, queryFn: () => apiGet<{ people: { email: string; name: string }[] }>('/team') });
  const s = q.data?.find((x) => x.farm_id === farmId && x.report_type === 'field');
  const [form, setForm] = React.useState<{ cadence: 'weekly' | 'monthly'; to: string[] } | null>(null);
  const done = () => { setForm(null); void qc.invalidateQueries({ queryKey: key }); };
  const save = useMutation({ mutationFn: () => apiPost('/farm/reports/schedule', { farm_id: farmId, report_type: 'field', cadence: form!.cadence, recipients: form!.to }), onSuccess: done });
  const stop = useMutation({ mutationFn: () => apiDel(`/farm/reports/schedule/${s!.id}`), onSuccess: done });
  if (!q.data) return null;
  const mine = me?.email.toLowerCase() ?? '';
  const people = [...new Map([...(me ? [[mine, `${me.display_name} (you)`]] : []), ...(team.data?.people ?? []).filter((p) => p.email.toLowerCase() !== mine).map((p) => [p.email.toLowerCase(), p.name]),
    ...(s?.recipients ?? []).filter((e) => e !== mine && !team.data?.people.some((p) => p.email.toLowerCase() === e)).map((e) => [e, e])] as [string, string][])];
  return (
    <section className="border-t border-[var(--border)] pt-3">
      <h3 className="font-semibold">Regular report</h3>
      {!form && <>
        <p className="mt-0.5 text-[var(--fg-muted)]">{s ? <>Every {s.cadence === 'weekly' ? 'week' : s.cadence === 'monthly' ? 'month' : 'day'}, {s.recipients.length ? `emailed to ${s.recipients.join(', ')}` : 'not emailed to anyone'}. Next on {day(s.next_run_at)}.
          {s.last_skip_reason && <span role="alert" className="block text-[var(--risk-high)]">The last one was not made: {SKIPPED[s.last_skip_reason] ?? 'it could not be checked'}.</span>}</> : 'Off.'}</p>
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="outline" onClick={() => { save.reset(); setForm({ cadence: s?.cadence === 'monthly' ? 'monthly' : 'weekly', to: s?.recipients ?? [mine] }); }}>{s ? 'Change' : 'Set up'}</Button>
          {s && <Button size="sm" variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate()}>Stop</Button>}
        </div>
      </>}
      {form && (
        <form className="mt-2 space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <label className="block">Make one <select className={pick} value={form.cadence} onChange={(e) => setForm({ ...form, cadence: e.target.value as 'weekly' })}><option value="weekly">every week</option><option value="monthly">every month</option></select></label>
          <fieldset><legend className="text-[var(--fg-muted)]">Email it to</legend>
            {people.map(([email, name]) => (
              <label key={email} className="mt-1 flex items-center gap-2"><input type="checkbox" className="size-4" checked={form.to.includes(email)} onChange={(e) => setForm({ ...form, to: e.target.checked ? [...form.to, email] : form.to.filter((x) => x !== email) })} />{name}</label>))}
          </fieldset>
          <p className="text-[12px] text-[var(--fg-muted)]">{!s && 'The first one is made right away. '}{price && price !== 'Free' ? `${price} for each report.` : ''}</p>
          <div className="flex gap-2"><Button size="sm" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button><Button size="sm" type="button" variant="ghost" onClick={() => setForm(null)}>Cancel</Button></div>
          {save.isError && <p role="alert" className="text-[var(--risk-high)]">{(save.error as ApiError).message === 'not_on_the_team' ? 'Someone on this list is no longer on the team. Untick them and save again.' : "That didn't save. Try again."}</p>}
        </form>
      )}
    </section>
  );
}
