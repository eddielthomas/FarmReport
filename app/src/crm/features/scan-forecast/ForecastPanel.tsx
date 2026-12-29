// The farm page's forecasts: for each field, where greenness, harvest timing and yield are
// likely heading, each as a range. The server decides what may be shown
// (api/v1/farm/features/scan-forecast/contract.mjs present()); this only draws it.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiGet, apiPost } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import { CertaintyNote, GreennessBand, OriginNote, cap, day, rangeWords, type Common, type Greenness, type Harvest, type Yield } from './shared';

interface Field { id: string; name: string; acres: number | null; greenness: Greenness; harvest_window: Harvest; yield: Yield }
interface Answer { available: boolean; note: string | null; draft: string; min_seasons: number; demo: boolean; any: boolean; fields: Field[] }

const muted = 'text-[13px] text-[var(--fg-muted)]';
const REFRESH_NOT: Record<string, string> = {
  not_available_yet: 'Forecasts are not available yet: the forecast service has not been connected.',
  no_zones: 'Draw a field first: forecasts are made for fields.',
  forecast_not_answering: 'The forecast service did not give a usable answer. Nothing was changed. Try again later.',
};

function Part({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="min-w-0 break-inside-avoid"><h4 className="text-[12px] font-semibold uppercase tracking-wide text-[var(--fg-muted)]">{title}</h4><div className="mt-1 space-y-1">{children}</div></div>;
}

// A forecast that is not shown says why, in words. Nothing stands in for it.
function NotShown({ p }: { p: { state: string; words?: string } }) {
  return <p className={muted}>{p.words ?? 'No forecast for this yet.'}</p>;
}

function FieldForecast({ f }: { f: Field }) {
  const g = f.greenness; const h = f.harvest_window; const y = f.yield;
  const first = [y, h, g].find((p) => p.state === 'shown' || p.state === 'abstain') as Common | undefined;
  return (
    <section aria-label={`Forecasts for ${f.name}`} className="border-t border-[var(--border)] pt-3 first:border-t-0 first:pt-0">
      <h3 className="break-words text-[14px] font-semibold text-[var(--fg)]">{f.name}</h3>
      <div className="mt-2 grid gap-3 sm:grid-cols-3">
        <Part title="Yield">
          {y.state === 'shown'
            ? <><p className="text-[14px] tabular-nums text-[var(--fg)]">Likely {rangeWords(y.low, y.high, y.unit)}</p>
              <p className={muted}>{cap(y.crop)}, {y.season} harvest</p></>
            : <NotShown p={y} />}
        </Part>
        <Part title="Harvest timing">
          {h.state === 'shown'
            ? <><p className="text-[14px] tabular-nums text-[var(--fg)]">Likely {day(h.from)} to {day(h.to, true)}</p><p className={muted}>{cap(h.crop)}</p></>
            : <NotShown p={h} />}
        </Part>
        <Part title="Greenness ahead">
          {g.state === 'shown'
            ? <><GreennessBand steps={g.steps} label={`Likely greenness for ${f.name} from ${day(g.horizon.from)} to ${day(g.horizon.to)}, between ${Math.min(...g.steps.map((s) => s.low)).toFixed(2)} and ${Math.max(...g.steps.map((s) => s.high)).toFixed(2)}`} />
              <p className={muted}>Likely between {Math.min(...g.steps.map((s) => s.low)).toFixed(2)} and {Math.max(...g.steps.map((s) => s.high)).toFixed(2)}, {day(g.horizon.from)} to {day(g.horizon.to)}. The band is the likely range.</p></>
            : <NotShown p={g} />}
        </Part>
      </div>
      {first?.issued_at && (
        <div className="mt-2 space-y-1">
          <p className="text-[12px] text-[var(--fg-muted)]">Forecast made {day(first.issued_at, true)}{first.model_version ? `, model ${first.model_version}` : ''}{first.seasons != null ? `, from ${first.seasons} past seasons` : ''}.
            {first.basis?.inputs?.length ? ` Based on: ${first.basis.inputs.join('; ')}.` : ''}</p>
          <CertaintyNote c={first.certainty} />
          <OriginNote origin={first.origin} />
        </div>
      )}
    </section>
  );
}

export function ForecastPanel({ farmId }: { farmId: string }) {
  const qc = useQueryClient();
  const canAsk = useHasRole('farm:onboard');
  const usable = useCapability('scan.forecast').usable;
  const q = useQuery({ queryKey: ['farm', 'scan-forecast', farmId], queryFn: () => apiGet<Answer>(`/farm/farms/${farmId}/forecast`) });
  const ask = useMutation({
    mutationFn: () => apiPost<{ fresh: number }>(`/farm/farms/${farmId}/forecast/refresh`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['farm', 'scan-forecast', farmId] }); },
  });
  if (q.isLoading) return <EmptyNote>Loading forecasts…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the forecasts. Reload the page to try again.</p>;
  const a = q.data;
  return (
    <div className="space-y-4 text-[13px]">
      <p className="max-w-[80ch] text-[12px] text-[var(--fg-muted)]">
        Every forecast is a likely range: about 8 times in 10 the result lands inside it. A forecast is not a measurement, and it does not say why a field does better or worse.
        Fields with fewer than {a.min_seasons} past seasons get no forecast.
      </p>
      {!a.available && <p role="status" className="rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface-sunken)] p-3 text-[13px] text-[var(--fg)]">{a.note}</p>}
      {!a.fields.length
        ? <EmptyNote>This farm has no fields yet. Draw one on the farm's map, and its forecasts will show here.</EmptyNote>
        : !a.any && a.available
          ? <EmptyNote>No forecasts for this farm yet.{canAsk && usable ? ' Ask for them now with the button below.' : ' They come in on their own once a day.'}</EmptyNote>
          : a.any && <div className="space-y-4">{a.fields.map((f) => <FieldForecast key={f.id} f={f} />)}</div>}
      {canAsk && usable && a.available && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" disabled={ask.isPending} onClick={() => ask.mutate()}>{ask.isPending ? 'Asking…' : 'Get the newest forecasts'}</Button>
          {ask.isSuccess && <span role="status">{ask.data.fresh ? 'New forecasts are in.' : 'No newer forecasts yet.'}</span>}
          {ask.isError && <span role="alert" className="text-[var(--risk-high)]">{ask.error instanceof ApiError ? REFRESH_NOT[ask.error.message] ?? "That didn't work. Try again later." : "That didn't work. Try again later."}</span>}
        </div>
      )}
    </div>
  );
}
