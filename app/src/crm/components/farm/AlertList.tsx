// Alerts for one farm, or for every farm when no farm is given. Live ones first, most
// urgent first; a long list shows its first 10 and keeps the rest behind "Show all".
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { FeatureGate } from '@crm/components/farm/FeatureGate';
import { useFeatures, useMaySee } from '@crm/features/registry';
import type { FarmAlert } from '@crm/lib/farm-types';
import { Button } from '@crm/components/ui/button';
import { ShowAllZones, useEditing, useListLimit, useMarkEditing } from './ZoneListLimit';
import { NEWEST_ORDER, URGENT_ORDER, byNewest, byUrgency } from './alert-order';

const GREEN: [string, string][] = [
  ['harvest', 'Harvest, mowing or planned work'], ['dealt_with', 'Found a problem and dealt with it'],
  ['false_alarm', 'Nothing was wrong'], ['other', 'Something else'],
];
const WEATHER: [string, string][] = [['dealt_with', 'We prepared for it'], ['false_alarm', "It didn't happen"], ['other', 'Something else']];
const OTHER: [string, string][] = [['dealt_with', 'We dealt with it'], ['false_alarm', 'Nothing was wrong'], ['other', 'Something else']];
const isWeather = (a: FarmAlert) => ['frost', 'heat', 'wind', 'rain'].includes(a.category);
const isGreenness = (a: FarmAlert) => ['greenness-drop', 'below-minimum'].includes(a.category);
// What closing an alert can mean depends on what raised it. Features' alerts get the plain list.
const reasons = (a: FarmAlert) => (isGreenness(a) ? GREEN : isWeather(a) ? WEATHER : OTHER);
const AUTO: Record<string, string> = { recovered: 'Closed by itself: greenness came back', passed: 'Over', forecast_changed: 'Withdrawn: the forecast changed' };
const closed = (a: FarmAlert) => AUTO[a.close_reason ?? ''] ?? reasons(a).find(([k]) => k === a.close_reason)?.[1] ?? 'Closed';
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const live = (a: FarmAlert) => a.status === 'open' || a.status === 'ack';

// Two features make alerts. Either one is enough to show the list.
export function useAlertFeatures() {
  const green = useCapability('change-alerts'); const weather = useCapability('weather-alerts');
  const { farmPanels, homePanels } = useFeatures(); const maySee = useMaySee();
  // A feature may raise alerts of its own; its panel being visible means its alerts are too.
  const other = [...farmPanels, ...homePanels].some((p) => maySee(p));
  return { green, weather, readable: green.readable || weather.readable || other };
}

export function useAlerts(farmId?: string) {
  const { readable } = useAlertFeatures();
  return useQuery({
    queryKey: ['farm', 'alerts', farmId ?? 'all'], enabled: readable,
    queryFn: () => apiGet<FarmAlert[]>(`/farm/alerts${farmId ? `?farm_id=${farmId}` : ''}`),
  });
}

export function AlertList({ farmId }: { farmId?: string }) {
  const q = useAlerts(farmId);
  const { green, weather, readable } = useAlertFeatures();
  const now = React.useMemo(() => byUrgency((q.data ?? []).filter(live)), [q.data]);
  const past = React.useMemo(() => byNewest((q.data ?? []).filter((a) => !live(a))), [q.data]);
  // An alert with its close form open stays shown when the list is cut short.
  const { editing, mark } = useEditing();
  const top = useListLimit(now, undefined, { key: (a) => a.id, editing });
  const pastTop = useListLimit(past);
  if (!readable) return <FeatureGate feature="change-alerts" reading>{null}</FeatureGate>;
  const usable = green.usable || weather.usable;
  if (q.isLoading) return <p className="py-6 text-center text-[13px] text-[var(--fg-muted)]">Loading…</p>;
  if (q.isError) return <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load alerts. Reload the page to try again.</p>;
  return (
    <div className="space-y-3">
      {!usable && <p className="text-[12px] text-[var(--fg-muted)]">Alerts are paused, so nothing new will appear. Old ones stay here.</p>}
      {now.length === 0 ? (
        <p className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] px-4 py-5 text-center text-[13px] text-[var(--fg-muted)]">
          No open alerts.{green.usable && ' We raise one when a zone loses greenness and two clear satellite passes agree.'}{weather.usable && ' We also warn about the weather, up to three days ahead.'}
        </p>
      ) : (
        <div>
          <ul id={top.listId} className="space-y-2.5">{top.shown.map((a) => <Alert key={a.id} a={a} showFarm={!farmId} mark={mark} />)}</ul>
          <ShowAllZones limit={top} noun="alerts" order={URGENT_ORDER} />
        </div>
      )}
      {past.length > 0 && (
        <details className="text-[12px]">
          <summary className="cursor-pointer text-[var(--fg-muted)]">{past.length} closed</summary>
          <ul id={pastTop.listId} className="mt-2 space-y-2">
            {pastTop.shown.map((a) => (
              <li key={a.id} className="border-t border-[var(--border)] pt-2">
                <span className="font-medium">{farmId ? '' : `${a.farm_name}: `}{a.title}</span>
                <span className="text-[var(--fg-muted)]">, {day(a.created_at)}. {closed(a)}.{a.close_note && ` "${a.close_note}"`}</span>
              </li>
            ))}
          </ul>
          <ShowAllZones limit={pastTop} noun="closed alerts" order={NEWEST_ORDER} />
        </details>
      )}
      {usable && <EmailToggle />}
    </div>
  );
}

function Alert({ a, showFarm, mark }: { a: FarmAlert; showFarm: boolean; mark: (id: string, on: boolean) => void }) {
  const qc = useQueryClient();
  const canAct = useHasRole('alert:manage');
  const [closing, setClosing] = React.useState(false);
  const [form, setForm] = React.useState({ reason: reasons(a)[0][0], note: '' });
  const refresh = () => qc.invalidateQueries({ queryKey: ['farm', 'alerts'] });
  const ack = useMutation({ mutationFn: () => apiPost(`/farm/alerts/${a.id}/ack`), onSettled: refresh });
  const close = useMutation({ mutationFn: () => apiPost(`/farm/alerts/${a.id}/resolve`, form), onSuccess: refresh });
  const busy = ack.isPending || close.isPending;
  useMarkEditing(mark, a.id, closing || busy);
  // "Mark as seen" and "Cancel" go away once pressed: put focus on "Close" so a keyboard user keeps their place.
  const closeBtn = React.useRef<HTMLButtonElement>(null);
  const refocus = React.useRef(false);
  React.useEffect(() => {
    if (!refocus.current || !closeBtn.current || busy) return;
    refocus.current = false;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost) closeBtn.current.focus();
  }, [a.status, closing, busy]);
  return (
    <li className="rounded-[var(--radius-lg)] border border-[var(--border)] p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-[13px] font-semibold">
          {showFarm ? <a className="underline-offset-2 hover:underline" href={`/operations.html?farm=${a.farm_id}`}>{a.farm_name}: {a.title}</a> : a.title}
        </h3>
        <span className="text-[12px] text-[var(--fg-muted)]">{a.severity === 'high' ? (isGreenness(a) ? 'Big drop, ' : 'Serious, ') : ''}{day(a.created_at)}{a.status === 'ack' ? ', seen' : ''}</span>
      </div>
      {a.summary && <p className="mt-1 max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">{a.summary}</p>}
      {canAct && !closing && (
        <div className="mt-2.5 flex gap-2">
          {a.status === 'open' && <Button size="sm" variant="outline" disabled={busy} onClick={() => { refocus.current = true; ack.mutate(); }}>Mark as seen</Button>}
          <Button ref={closeBtn} size="sm" variant="outline" disabled={busy} onClick={() => setClosing(true)}>Close</Button>
        </div>
      )}
      {closing && (
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); close.mutate(); }}>
          <label className="block text-[12px]">{isGreenness(a) ? 'What was it?' : 'What happened?'}
            <select autoFocus value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })}
              className="mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] sm:w-80">
              {reasons(a).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
          <label className="block text-[12px]">Note (optional)
            <input value={form.note} maxLength={500} onChange={(e) => setForm({ ...form, note: e.target.value })}
              className="mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] sm:w-80" />
          </label>
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={busy}>Close alert</Button>
            <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={() => { refocus.current = true; setClosing(false); }}>Cancel</Button>
          </div>
        </form>
      )}
      {(ack.isError || close.isError) && <p role="alert" className="mt-2 text-[12px] text-[var(--risk-high)]">That didn't save. Reload the page and try again.</p>}
    </li>
  );
}

function EmailToggle() {
  const qc = useQueryClient();
  const key = ['farm', 'alert-emails'];
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<{ enabled: boolean; email: string | null }>('/farm/alert-emails') });
  const set = useMutation({ mutationFn: (enabled: boolean) => apiPut('/farm/alert-emails', { enabled }), onSettled: () => qc.invalidateQueries({ queryKey: key }) });
  if (!q.data?.email) return null;
  return (
    <label className="flex items-center gap-2 pt-1 text-[12px] text-[var(--fg-muted)]">
      <input type="checkbox" className="size-4" checked={set.isPending ? !!set.variables : q.data.enabled} disabled={set.isPending} onChange={(e) => set.mutate(e.target.checked)} />
      Email new alerts to {q.data.email}
      {set.isError && <span role="alert" className="text-[var(--risk-high)]">That didn't save.</span>}
    </label>
  );
}
