// When to raise an alert, zone by zone.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { ShowAllZones, useEditing, useMarkEditing, useZoneLimit } from './ZoneListLimit';

type Level = 'off' | 'big' | 'normal' | 'small';
interface Rule { zone_id: string; name: string; level: Level; minimum: number | null; quiet_until: string | null }

// The numbers are LEVELS in api/v1/farm/change-rules.mjs.
const LEVELS: [Level, string][] = [
  ['small', 'Small drops too (0.10)'], ['normal', 'Normal (0.15)'], ['big', 'Only big drops (0.25)'], ['off', 'Never'],
];
const SHORT: Record<Level, string> = { small: 'Small drops too', normal: 'Normal drops', big: 'Only big drops', off: 'No alerts' };
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const today = () => ymd(new Date());
const field = 'mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]';

export function ZoneRules({ farmId }: { farmId: string }) {
  const { readable, usable } = useCapability('zone-rules');
  const canEdit = useHasRole('alert:manage') && usable;
  const q = useQuery({ queryKey: ['farm', 'zone-rules', farmId], enabled: readable, queryFn: () => apiGet<Rule[]>(`/farm/farms/${farmId}/zone-rules`) });
  // Settings, not findings: no attention signal, so the server's order is kept.
  // A rule being changed stays shown when the list is cut short, so a half-made change is not thrown away.
  const { editing, mark } = useEditing();
  const top = useZoneLimit(q.data ?? [], undefined, { key: (r) => r.zone_id, editing });
  if (!readable || !q.data?.length) return q.isError ? <p role="alert" className="mt-4 text-[12px] text-[var(--risk-high)]">Couldn't load alert rules.</p> : null;
  return (
    <section className="mt-5 border-t border-[var(--border)] pt-4">
      <h3 className="text-[13px] font-semibold">When to alert</h3>
      <ul id={top.listId} className="mt-1">{top.shown.map((r) => <Row key={r.zone_id} rule={r} farmId={farmId} canEdit={canEdit} mark={mark} />)}</ul>
      <ShowAllZones limit={top} />
    </section>
  );
}

function Row({ rule, farmId, canEdit, mark }: { rule: Rule; farmId: string; canEdit: boolean; mark: (id: string, on: boolean) => void }) {
  const qc = useQueryClient();
  const [edit, setEdit] = React.useState<{ level: Level; minimum: string; quiet_until: string } | null>(null);
  const save = useMutation({
    mutationFn: () => apiPut(`/farm/farms/${farmId}/zone-rules/${rule.zone_id}`, {
      level: edit!.level, minimum: edit!.minimum === '' ? null : Number(edit!.minimum), quiet_until: edit!.quiet_until || null }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['farm', 'zone-rules', farmId] }); refocus.current = true; setEdit(null); },
  });
  useMarkEditing(mark, rule.zone_id, edit !== null || save.isPending);
  // "Change" goes away while the form is open: back to it after Save or Cancel, so a keyboard user keeps their place.
  const changeBtn = React.useRef<HTMLButtonElement>(null);
  const refocus = React.useRef(false);
  React.useEffect(() => {
    if (edit || !refocus.current) return;
    refocus.current = false;
    if (!document.activeElement || document.activeElement === document.body) changeBtn.current?.focus();
  }, [edit]);
  const quiet = rule.quiet_until && rule.quiet_until >= today() ? rule.quiet_until : null;
  return (
    <li className="border-b border-[var(--border)] py-2.5 last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[12px] font-medium">{rule.name}</div>
          <div className="text-[12px] text-[var(--fg-muted)]">
            {SHORT[rule.level]}{rule.level !== 'off' && rule.minimum !== null && `, or below ${rule.minimum.toFixed(2)}`}
            {quiet && `. Quiet until ${new Date(`${quiet}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}`}
          </div>
        </div>
        {canEdit && !edit && <Button ref={changeBtn} size="sm" variant="outline" aria-label={`Change alert rule for ${rule.name}`}
          onClick={() => { save.reset(); setEdit({ level: rule.level, minimum: rule.minimum?.toString() ?? '', quiet_until: quiet ?? '' }); }}>Change</Button>}
      </div>
      {edit && (
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <label className="block text-[12px]">Alert me about drops in greenness
            <select autoFocus className={field} value={edit.level} onChange={(e) => setEdit({ ...edit, level: e.target.value as Level })}>
              {LEVELS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
          {edit.level !== 'off' && <>
            <label className="block text-[12px]">Also when it falls below (optional)
              <input className={field} type="number" min="0.05" max="0.95" step="0.01" placeholder="For example 0.40" value={edit.minimum} onChange={(e) => setEdit({ ...edit, minimum: e.target.value })} />
            </label>
            <label className="block text-[12px]">Harvest or other work planned? Stay quiet until
              <input className={field} type="date" min={today()} max={ymd(new Date(Date.now() + 180 * 86_400_000))} value={edit.quiet_until} onChange={(e) => setEdit({ ...edit, quiet_until: e.target.value })} />
            </label>
          </>}
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
            <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={() => { refocus.current = true; setEdit(null); }}>Cancel</Button>
          </div>
          <p className="text-[12px] text-[var(--fg-muted)]">Used from the next satellite pass.</p>
          {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">That didn't save. Check the values and try again.</p>}
        </form>
      )}
    </li>
  );
}
