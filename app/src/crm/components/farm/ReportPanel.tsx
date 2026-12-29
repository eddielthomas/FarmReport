// Make a report, find earlier ones, and have one made and emailed on a schedule.
// With a farm: the reports about that farm. Without: every report, and the kinds that
// are about the whole account. Features add kinds through features/registry.tsx.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiDel, apiGet, apiPost } from '@crm/lib/api';
import { useAuthStore, useHasRole } from '@crm/lib/auth-store';
import { creditPrice, useCatalogue } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { Guard, useFeatures, type ReportKind } from '@crm/features/registry';

export interface Row { id: string; kind: string | null; title: string; farm_name: string | null; farm_archived?: boolean; period_start: string; period_end: string; created_at: string; supplier_id?: string | null; supplier_name?: string | null }
export interface Schedule { id: string; farm_id: string | null; report_type: string; cadence: 'daily' | 'weekly' | 'monthly'; recipients: string[]; next_run_at: string; last_skip_reason: string | null; supplier_id?: string | null; supplier_name?: string | null }
// An account report or schedule made by someone who sees one supplier's farms covers only those.
export const partOf = (x: { supplier_id?: string | null; supplier_name?: string | null }) => (x.supplier_id ? `only ${x.supplier_name ?? 'one supplier'}'s farms` : null);
export const every = (c: Schedule['cadence']) => (c === 'weekly' ? 'week' : c === 'monthly' ? 'month' : 'day');
export type Kind = Pick<ReportKind, 'kind' | 'label' | 'about' | 'scope' | 'capability' | 'Make'>;

export const FIELD: Kind = { kind: 'field', label: 'Field report', about: 'Crop health, alerts, weather, soil and crop history for every field.', scope: 'farm', capability: 'report.field' };
export const EXECUTIVE: Kind = { kind: 'executive-monthly', label: 'Executive summary', about: 'Open alerts, weather warnings and the change in greenness of each field, and how this farm compares with your other farms that grow the same crop. No risk scores.', scope: 'farm', capability: 'report.executive' };
const WHY: Record<string, string> = {
  not_enough_credits: 'Not enough credits for this report. See Billing for your balance.',
  nothing_to_report: 'There is nothing to report yet, so you were not charged.',
  whole_account_only: 'This report covers every supplier, so only people who see every farm can make it.',
};
// The server's own words for a refusal that trying again will not fix (a read-only account,
// a trial whose card is not checked yet).
const ACCOUNT_REFUSALS = new Set(['account_read_only', 'card_check_required']);
const accountWords = (e: unknown) => (e instanceof ApiError && ACCOUNT_REFUSALS.has(e.message) && e.detail ? e.detail : null);
export const SKIPPED: Record<string, string> = { not_enough_credits: 'not enough credits', nothing_to_report: 'there was nothing to report', paused: 'reports are paused', not_in_plan: 'it is not in your plan',
  retired: 'this report is no longer offered', not_released: 'this report is not available yet', not_available: 'this kind of report is no longer offered',
  read_only: 'your account is read-only until you choose a plan' };
export const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
export const pick = 'h-9 max-w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]';
const open = (id: string) => window.location.assign(`/report.html?report=${id}`);

// history: false leaves the list of earlier reports out (the Reports page shows its own library).
export function ReportPanel({ farmId, history = true }: { farmId?: string; history?: boolean }) {
  const qc = useQueryClient();
  const canMake = useHasRole('report:generate');
  const catalogue = useCatalogue();
  const { reports } = useFeatures();
  const scope = farmId ? 'farm' : 'account';
  const item = (id: string) => catalogue.data?.find((c) => c.id === id);
  const kinds = [...(farmId ? [FIELD, EXECUTIVE] : []), ...reports.filter((k) => k.scope === scope)].filter((k) => item(k.capability)?.status === 'available');
  const [chosen, choose] = React.useState<string | null>(null);
  const kind = kinds.find((k) => k.kind === chosen) ?? kinds[0];
  const [days, setDays] = React.useState(30);
  const key = ['farm', 'reports', farmId ?? 'all'];
  const list = useQuery({ queryKey: key, enabled: history, queryFn: () => apiGet<Row[]>(`/farm/reports${farmId ? `?farm_id=${farmId}` : ''}`) });
  const make = useMutation({
    mutationFn: () => apiPost<{ id: string }>('/farm/reports/generate', { farm_id: farmId, type: kind!.kind, period: { start: new Date(Date.now() - days * 86_400_000).toISOString(), end: new Date().toISOString() } }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: key }); open(r.id); },
  });
  const price = kind && item(kind.capability) ? creditPrice(item(kind.capability)!) : null;
  const label = (k: string | null) => [FIELD, EXECUTIVE, ...reports].find((x) => x.kind === k)?.label ?? 'Report';

  return (
    <div className="space-y-4 text-[13px]">
      {canMake && kind && (
        <div className="space-y-2">
          {kinds.length > 1 && (
            <select aria-label="Report" className={pick} value={kind.kind} onChange={(e) => { make.reset(); choose(e.target.value); }}>
              {kinds.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
            </select>
          )}
          <p className="text-[var(--fg-muted)]">{kind.about}</p>
          {kind.Make ? <Guard><kind.Make farmId={farmId} onMade={open} /></Guard> : (
            <div className="flex flex-wrap items-center gap-2">
              <select aria-label="Period" className={pick} value={days} onChange={(e) => setDays(Number(e.target.value))}>
                <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option><option value={365}>Last 12 months</option>
              </select>
              <Button disabled={make.isPending || make.isSuccess} onClick={() => make.mutate()}>{make.isPending ? 'Making it…' : 'Make report'}</Button>
            </div>
          )}
          {price && <p className="text-[12px] text-[var(--fg-muted)]">{price} each</p>}
          {make.isError && <p role="alert" className="text-[var(--risk-high)]">{accountWords(make.error) ?? WHY[(make.error as ApiError).message] ?? "That didn't work, and you were not charged. Try again."}</p>}
        </div>
      )}
      {history && list.isError && <p role="alert" className="text-[var(--risk-high)]">Couldn't load earlier reports. Reload the page to try again.</p>}
      {history && list.data?.length === 0 && <p className="text-[var(--fg-muted)]">No reports yet.</p>}
      {history && !!list.data?.length && (
        <ul>{list.data.slice(0, farmId ? 5 : 50).map((r) => (
          <li key={r.id} className="border-t border-[var(--border)] py-1.5">
            <a className="underline-offset-2 hover:underline" href={`/report.html?report=${r.id}`}>{label(r.kind)}{!farmId && r.farm_name ? `, ${r.farm_name}` : ''}{partOf(r) ? `, ${partOf(r)}` : ''}</a>
            <span className="text-[var(--fg-muted)]">, {day(r.period_start)} to {day(r.period_end)}, made {day(r.created_at)}</span>
          </li>))}</ul>
      )}
      {history && farmId && !!list.data?.length && (
        <a className="inline-block underline underline-offset-2" href={`/operations.html?view=reports&farm=${farmId}`}>See all reports for this farm</a>
      )}
      {canMake && kind && !kind.Make && <Plan farmId={farmId} kind={kind} price={price} />}
    </div>
  );
}

function Plan({ farmId, kind, price }: { farmId?: string; kind: Kind; price: string | null }) {
  const qc = useQueryClient(); const key = ['farm', 'report-schedules'];
  const me = useAuthStore((s) => s.user); const owner = useHasRole('account:owner');
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Schedule[]>('/farm/reports/schedules') });
  const team = useQuery({ queryKey: ['team'], enabled: owner, queryFn: () => apiGet<{ people: { email: string; name: string }[] }>('/team') });
  // One schedule per farm (or account) and kind; beside it, account schedules that people limited to one supplier set up for their part.
  const same = q.data?.filter((x) => (x.farm_id ?? undefined) === farmId && x.report_type === kind.kind) ?? [];
  // Saving makes or changes the schedule of the person's own scope (report-schedule.mjs), so that is the one shown as theirs.
  const s = same.find((x) => (x.supplier_id ?? null) === (farmId ? null : me?.supplier_id ?? null));
  const parts = same.filter((x) => x !== s);
  const [form, setForm] = React.useState<{ cadence: 'weekly' | 'monthly'; to: string[] } | null>(null);
  const done = () => { setForm(null); void qc.invalidateQueries({ queryKey: key }); };
  const save = useMutation({ mutationFn: () => apiPost('/farm/reports/schedule', { farm_id: farmId, report_type: kind.kind, cadence: form!.cadence, recipients: form!.to }), onSuccess: done });
  const stop = useMutation({ mutationFn: (id: string) => apiDel(`/farm/reports/schedule/${id}`), onSuccess: done });
  React.useEffect(() => setForm(null), [kind.kind]);
  if (!q.data) return null;
  const mine = me?.email.toLowerCase() ?? '';
  const people = [...new Map([...(me ? [[mine, `${me.display_name} (you)`]] : []), ...(team.data?.people ?? []).filter((p) => p.email.toLowerCase() !== mine).map((p) => [p.email.toLowerCase(), p.name]),
    ...(s?.recipients ?? []).filter((e) => e !== mine && !team.data?.people.some((p) => p.email.toLowerCase() === e)).map((e) => [e, e])] as [string, string][])];
  return (
    <section className="border-t border-[var(--border)] pt-3">
      <h3 className="font-semibold">Regular {kind.label.toLowerCase()}</h3>
      {!form && <>
        <p className="mt-0.5 text-[var(--fg-muted)]">{s ? <>Every {every(s.cadence)}{partOf(s) ? `, ${partOf(s)}` : ''}, {s.recipients.length ? `emailed to ${s.recipients.join(', ')}` : 'not emailed to anyone'}. Next on {day(s.next_run_at)}.
          {s.last_skip_reason && <span role="alert" className="block text-[var(--risk-high)]">The last one was not made: {SKIPPED[s.last_skip_reason] ?? 'it could not be made'}.</span>}</> : 'Off.'}</p>
        <div className="mt-2 flex gap-2">
          <Button size="sm" variant="outline" onClick={() => { save.reset(); setForm({ cadence: s?.cadence === 'monthly' ? 'monthly' : 'weekly', to: s?.recipients ?? [mine] }); }}>{s ? 'Change' : 'Set up'}</Button>
          {s && <Button size="sm" variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate(s.id)}>Stop</Button>}
        </div>
        {parts.length > 0 && <ul className="mt-2 text-[var(--fg-muted)]">{parts.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center gap-x-2">Also every {every(x.cadence)}, {partOf(x)}, {x.recipients.length ? `emailed to ${x.recipients.join(', ')}` : 'not emailed to anyone'}.
            <Button size="sm" variant="ghost" disabled={stop.isPending} onClick={() => stop.mutate(x.id)}>Stop</Button></li>))}</ul>}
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
          {save.isError && <p role="alert" className="text-[var(--risk-high)]">{accountWords(save.error) ?? ((save.error as ApiError).message === 'not_on_the_team' ? 'Someone on this list is no longer on the team. Untick them and save again.'
            : (save.error as ApiError).message === 'cannot_see_this_report' ? 'Someone on this list sees only another supplier\'s farms, so they cannot get this report. Untick them and save again.'
            : "That didn't save. Try again.")}</p>}
        </form>
      )}
    </section>
  );
}
