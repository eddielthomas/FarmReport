// Heat stress for the animals on one farm, day by day, from the farm's stored forecast.
// Every number and sentence comes from /farm/farms/:id/livestock/heat; the levels are the
// published ones in api/v1/farm/features/livestock/rules.mjs.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';

interface Choice { key: string; name: string; scale: string; caveat: string | null; levels: { name: string; from: number }[] }
interface Day { date: string; level: string | null; serious: boolean; peak: number | null; hot_hours: number | null; missing_hours: number; text: string }
interface Heat {
  species: string | null; status: 'choose' | 'no_forecast' | 'ok'; choices: Choice[]; lead_days: number; tz: string | null; issued_at: string | null;
  days: Day[]; unknown_hours: number | null; next: { level: string; serious: boolean; title: string; summary: string } | null;
  forecast_kept: boolean;
}

const dayName = (d: string, i: number) => (i === 0 ? 'Rest of today'
  : new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }));
// What a day comes to, in words. A day we know nothing about is never called fine.
const verdict = (d: Day) => (d.level ?? (d.peak === null ? 'Not known' : d.missing_hours ? 'No level in the hours we have' : 'Below the first level'));

export function HeatPanel({ farmId }: { farmId: string }) {
  const { item, loading } = useCapability('livestock');
  // Decided only once the catalogue has arrived: loading is not the same as paused.
  const usable = item?.status === 'available';
  const paused = !loading && item?.status === 'paused';
  const q = useQuery({ queryKey: ['farm', 'livestock', 'heat', farmId], queryFn: () => apiGet<Heat>(`/farm/farms/${farmId}/livestock/heat`), staleTime: 10 * 60_000, refetchInterval: 30 * 60_000 });
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load this. Reload the page to try again.</p>;
  const h = q.data;
  const chosen = h.choices.find((c) => c.key === h.species) ?? null;
  const animals = chosen?.name.toLowerCase() ?? 'your animals';
  return (
    <div className="space-y-5">
      <Animals farmId={farmId} heat={h} usable={usable} paused={paused} />
      {paused && <p className="text-[12px] text-[var(--fg-muted)]">Heat warnings are paused, so no new alert will be raised. The days below still follow the forecast.</p>}

      {h.status === 'no_forecast' && (h.forecast_kept ? (
        <EmptyNote>
          There is no current forecast for this farm, so we can't show heat levels and no heat warnings are being sent.
          Forecasts cover farms in the United States only, and are renewed about every hour when they can be.
        </EmptyNote>
      ) : (
        <EmptyNote>
          Heat levels need this farm's weather forecast, which comes with Weather alerts. Weather alerts are not on for your account,
          so there is no forecast to read and no heat warnings are being sent.
        </EmptyNote>
      ))}
      {h.status === 'ok' && !h.forecast_kept && (
        <p role="alert" className="text-[13px] text-[var(--risk-high)]">
          This forecast is no longer being renewed, because Weather alerts are not on for your account. Heat levels and warnings stop when it is 12 hours old.
        </p>
      )}

      {h.status === 'ok' && <>
        <section>
          <h3 className="text-[13px] font-semibold">The next {h.lead_days} days</h3>
          {h.next ? <>
            <p className={`mt-1 text-[14px] font-semibold ${h.next.serious ? 'text-[var(--risk-high)]' : 'text-[var(--fg)]'}`}>{h.next.title}</p>
            <p className="mt-1 max-w-[75ch] text-[13px] text-[var(--fg-muted)]">{h.next.summary}</p>
          </> : h.unknown_hours ? (
            <p role="alert" className="mt-1 max-w-[75ch] text-[13px] text-[var(--risk-high)]">
              No heat stress level is reached in the hours we have a forecast for. But {h.unknown_hours} {h.unknown_hours === 1 ? 'hour has' : 'hours have'} no forecast, so we can't say those are fine.
            </p>
          ) : <p className="mt-1 text-[13px] text-[var(--fg-muted)]">No heat stress level is forecast for {animals}.</p>}
        </section>

        <ul>
          {h.days.map((d, i) => (
            <li key={d.date} className="flex flex-col gap-x-4 gap-y-0.5 border-t border-[var(--border)] py-2 text-[13px] sm:flex-row">
              <span className="w-28 shrink-0 font-medium">{dayName(d.date, i)}</span>
              <span className={`w-44 shrink-0 font-semibold ${d.serious ? 'text-[var(--risk-high)]' : d.level ? 'text-[var(--fg)]' : 'text-[var(--fg-muted)]'}`}>{verdict(d)}</span>
              <span className="min-w-0 tabular-nums text-[var(--fg-muted)]">{d.text}</span>
            </li>
          ))}
        </ul>
      </>}

      {chosen && (
        <p className="max-w-[75ch] text-[12px] tabular-nums text-[var(--fg-muted)]">
          Levels for {animals}: {chosen.levels.map((l) => `${l.name} from ${l.from}`).join(', ')}. Source: {chosen.scale}.
          {chosen.caveat && ` ${chosen.caveat}`}
          The temperature-humidity index combines the air temperature and humidity in your farm's forecast.
          It is for shade: sun, still air and warm nights make it harder on animals, and animals differ in how they cope.
          A forecast can be wrong, so watch the animals themselves.
          {h.issued_at && ` Forecast issued ${new Date(h.issued_at).toLocaleString(undefined, { timeZone: h.tz ?? undefined, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`}
          {h.status === 'ok' && ` Warnings look ${h.lead_days} days ahead; later days change more.`}
        </p>
      )}
    </div>
  );
}

const field = 'h-9 max-w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]';

function Animals({ farmId, heat, usable, paused }: { farmId: string; heat: Heat; usable: boolean; paused: boolean }) {
  const manager = useHasRole('alert:manage');
  const qc = useQueryClient();
  const canEdit = manager && usable;
  // The kinds in the order their first level is reached.
  const order = [...heat.choices].sort((x, y) => x.levels[0].from - y.levels[0].from).map((c) => `${c.name.toLowerCase()} (${c.levels[0].from})`).join(', ');
  const [pick, setPick] = React.useState<string | null>(null);        // null: not changing. '': no animals.
  const [done, setDone] = React.useState<string | null>(null);
  const name = (key: string | null) => heat.choices.find((c) => c.key === key)?.name ?? null;
  const save = useMutation({
    mutationFn: (species: string | null) => apiPut(`/farm/farms/${farmId}/livestock/species`, { species }),
    onSuccess: async (_data, species) => {
      await qc.invalidateQueries({ queryKey: ['farm', 'livestock', 'heat', farmId] });
      void qc.invalidateQueries({ queryKey: ['farm', 'alerts'] });
      setPick(null);
      setDone(species ? `Saved. Heat levels now use the numbers for ${name(species)!.toLowerCase()}. Warnings follow within about 15 minutes.` : 'Saved. No animals are chosen, so there are no heat warnings for this farm.');
    },
  });
  const current = name(heat.species);
  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px]">
          {current ? <>Animals on this farm: <span className="font-semibold">{current}</span></>
            : canEdit ? 'Choose the animals on this farm to see heat stress levels and to be warned before a hot spell.'
            : manager && paused ? 'No animals are chosen for this farm yet. You can choose them once heat warnings are back on.'
            : manager ? 'No animals are chosen for this farm yet.'
            : 'No animals are chosen for this farm yet. A manager or owner can choose them here.'}
        </p>
        {canEdit && pick === null && (
          <Button size="sm" variant="outline" onClick={() => { save.reset(); setDone(null); setPick(heat.species ?? heat.choices[0]?.key ?? ''); }}>
            {current ? 'Change animals' : 'Choose animals'}
          </Button>
        )}
      </div>
      {pick !== null && (
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(pick || null); }}>
          <label className="block text-[12px]">Animals on this farm
            <select className={`${field} mt-1 block`} value={pick} onChange={(e) => setPick(e.target.value)}>
              {heat.choices.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
              <option value="">None, and no heat warnings</option>
            </select>
          </label>
          <p className="max-w-[75ch] text-[12px] text-[var(--fg-muted)]">
            One kind per farm. With more than one, choose the kind whose first level is lowest: {order}.
            {heat.species && ' Changing this closes an open heat alert for this farm; a new one is raised if the new levels are reached.'}
          </p>
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save animals'}</Button>
            <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={() => setPick(null)}>Cancel</Button>
          </div>
          {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">That didn't save. Reload the page and try again.</p>}
        </form>
      )}
      {done && pick === null && <p role="status" className="mt-2 text-[12px] text-[var(--fg-muted)]">{done}</p>}
    </section>
  );
}
