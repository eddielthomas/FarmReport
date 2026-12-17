// The week ahead for one farm, hours that suit spraying, and when to warn.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { Button } from '@crm/components/ui/button';

interface Day { date: string; low_f: number | null; high_f: number | null; gust_mph: number | null; rain_chance: number | null; rain_in: number | null }
interface Rule { frost_f: number | null; frost_from: string; frost_to: string; heat_f: number | null; gust_mph: number | null; rain_in: number | null }
interface Weather {
  status: 'ok' | 'stale' | 'unsupported' | 'no_location' | 'unavailable';
  rule: Rule; source: string; tz: string | null; issued_at: string | null; official_url: string | null;
  days: Day[]; spray: { start: string; end: string }[] | null;
}

const WHY: Partial<Record<Weather['status'], string>> = {
  unsupported: 'Weather covers farms in the United States only for now.',
  no_location: "Draw the farm's boundary first, so we know where to look.",
  unavailable: "We can't get a forecast right now, so no weather warnings are being sent. We keep trying.",
};
const dash = (v: number | null, unit = '') => (v === null ? '–' : `${v}${unit}`);

export function WeatherPanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'weather', farmId], queryFn: () => apiGet<Weather>(`/farm/farms/${farmId}/weather`), staleTime: 10 * 60_000, refetchInterval: 30 * 60_000 });
  if (q.isLoading) return <p className="py-6 text-center text-[13px] text-[var(--fg-muted)]">Getting the forecast…</p>;
  if (q.isError || !q.data) return <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load the forecast. Reload the page to try again.</p>;
  const w = q.data; const tz = w.tz ?? undefined;
  const at = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString(undefined, { timeZone: tz, ...o });
  const dayName = (d: string, i: number) => (i === 0 ? 'Today' : `${new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' })} ${Number(d.slice(8))}`);
  return (
    <div className="space-y-5">
      {WHY[w.status] && <p className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] px-4 py-5 text-center text-[13px] text-[var(--fg-muted)]">{WHY[w.status]}</p>}
      {w.status === 'stale' && <p role="alert" className="text-[13px] text-[var(--risk-high)]">This forecast is old and we can't get a new one right now. No weather warnings are being sent until we can.</p>}
      {w.days.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-[13px] tabular-nums">
            <thead><tr className="text-left text-[12px] text-[var(--fg-muted)]">
              {['', 'Low', 'High', 'Rain', 'Gusts'].map((h) => <th key={h} scope="col" className="pb-1.5 pr-2 sm:pr-4 font-medium">{h}</th>)}
            </tr></thead>
            <tbody>
              {w.days.map((d, i) => (
                <tr key={d.date} className="border-t border-[var(--border)]">
                  <th scope="row" className="py-1.5 pr-2 sm:pr-4 text-left font-medium">{dayName(d.date, i)}</th>
                  <td className="pr-2 sm:pr-4">{dash(d.low_f, '°F')}</td><td className="pr-2 sm:pr-4">{dash(d.high_f, '°F')}</td>
                  <td className="pr-2 sm:pr-4">{dash(d.rain_chance, '%')}{!!d.rain_in && <span className="block text-[var(--fg-muted)] sm:ml-2 sm:inline">{d.rain_in.toFixed(2)} in</span>}</td>
                  <td>{dash(d.gust_mph, ' mph')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {w.spray && (
        <section>
          <h3 className="text-[13px] font-semibold">Hours that may suit spraying, next three days</h3>
          {w.spray.length === 0 ? <p className="mt-1 text-[13px] text-[var(--fg-muted)]">None. Wind, humidity, rain or cold rule out every daytime hour.</p> : (
            <ul className="mt-2 flex flex-wrap gap-2">
              {w.spray.map((s) => (
                <li key={s.start} className="rounded-[var(--radius-md)] border border-[var(--border-strong)] px-2.5 py-1 text-[13px] tabular-nums">
                  {at(s.start, { weekday: 'short', hour: 'numeric' })} to {at(s.end, { hour: 'numeric' })}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 max-w-[75ch] text-[12px] text-[var(--fg-muted)]">
            A guide only: wind 4 to 10 mph, moderate drying, no rain for four hours, away from sunrise and sunset. The product label and your state's rules decide. Measure the wind at the field before you start.
          </p>
        </section>
      )}
      <Limits farmId={farmId} rule={w.rule} />
      {w.issued_at && (
        <p className="text-[12px] text-[var(--fg-muted)]">
          Forecast from the {w.source}, issued {at(w.issued_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. One forecast for the whole farm; low spots can be colder.{' '}
          {w.official_url && <a className="underline underline-offset-2" href={w.official_url} target="_blank" rel="noreferrer">See official warnings</a>}
        </p>
      )}
    </div>
  );
}

type Key = 'frost_f' | 'heat_f' | 'gust_mph' | 'rain_in';
type Form = Record<Key, { on: boolean; v: string }> & { from: string; to: string };
const FIELDS: { key: Key; label: string; unit: string; min: number; max: number; step: number; def: number }[] = [
  { key: 'frost_f', label: 'Cold, at or below', unit: '°F', min: 10, max: 45, step: 1, def: 36 },
  { key: 'heat_f', label: 'Heat, at or above', unit: '°F', min: 70, max: 120, step: 1, def: 95 },
  { key: 'gust_mph', label: 'Wind gusts, at or above', unit: 'mph', min: 15, max: 100, step: 1, def: 40 },
  { key: 'rain_in', label: 'Rain in 24 hours, at or above', unit: 'in', min: 0.25, max: 10, step: 0.25, def: 1.5 },
];
const season = (mmdd: string) => new Date(`2024-${mmdd}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const input = 'h-9 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] disabled:opacity-50';

function Limits({ farmId, rule }: { farmId: string; rule: Rule }) {
  const qc = useQueryClient();
  const canEdit = useHasRole('alert:manage');
  const [form, setForm] = React.useState<Form | null>(null);
  const save = useMutation({
    mutationFn: () => apiPut(`/farm/farms/${farmId}/weather-rules`, {
      ...Object.fromEntries(FIELDS.map(({ key }) => [key, form![key].on ? Number(form![key].v) : null])), frost_from: form!.from.slice(5), frost_to: form!.to.slice(5) }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['farm', 'weather', farmId] }); setForm(null); },
  });
  const open = () => { save.reset(); setForm({
    ...(Object.fromEntries(FIELDS.map(({ key, def }) => [key, { on: rule[key] !== null, v: String(rule[key] ?? def) }])) as Pick<Form, Key>),
    from: `2024-${rule.frost_from}`, to: `2024-${rule.frost_to}` }); };
  const parts = [
    rule.frost_f !== null && `${rule.frost_f}°F or colder (${season(rule.frost_from)} to ${season(rule.frost_to)})`, rule.heat_f !== null && `${rule.heat_f}°F or hotter`,
    rule.gust_mph !== null && `gusts of ${rule.gust_mph} mph`, rule.rain_in !== null && `${rule.rain_in} in of rain in a day`].filter(Boolean);
  return (
    <section className="border-t border-[var(--border)] pt-4">
      <div className="flex items-start justify-between gap-3">
        <div><h3 className="text-[13px] font-semibold">When to warn, up to three days ahead</h3>
          {!form && <p className="mt-0.5 text-[13px] text-[var(--fg-muted)]">{parts.length ? parts.join(', ') : 'Warnings are off.'}</p>}</div>
        {canEdit && !form && <Button size="sm" variant="outline" onClick={open} aria-label="Change weather warnings">Change</Button>}
      </div>
      {form && (
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {FIELDS.map((f) => (
            <div key={f.key} className="flex flex-wrap items-center gap-2 text-[13px]">
              <label className="flex min-w-[210px] items-center gap-2"><input type="checkbox" className="size-4" checked={form[f.key].on} onChange={(e) => setForm({ ...form, [f.key]: { ...form[f.key], on: e.target.checked } })} />{f.label}</label>
              <input aria-label={`${f.label}, ${f.unit}`} type="number" required min={f.min} max={f.max} step={f.step} disabled={!form[f.key].on} className={`${input} w-20`} value={form[f.key].v}
                onChange={(e) => setForm({ ...form, [f.key]: { ...form[f.key], v: e.target.value } })} /><span className="text-[var(--fg-muted)]">{f.unit}</span>
            </div>
          ))}
          <fieldset className="text-[13px]" disabled={!form.frost_f.on}>
            <legend className="mb-1 text-[12px] text-[var(--fg-muted)]">Warn about cold only between (the year does not matter)</legend>
            <div className="flex flex-wrap items-center gap-2">
              <input aria-label="Cold warnings from" type="date" required min="2024-01-01" max="2024-12-31" className={input} value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /> and
              <input aria-label="Cold warnings to" type="date" required min="2024-01-01" max="2024-12-31" className={input} value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} />
            </div>
          </fieldset>
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
            <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={() => setForm(null)}>Cancel</Button>
          </div>
          <p className="text-[12px] text-[var(--fg-muted)]">Used from the next forecast, within about an hour.</p>
          {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">That didn't save. Check the values and try again.</p>}
        </form>
      )}
    </section>
  );
}
