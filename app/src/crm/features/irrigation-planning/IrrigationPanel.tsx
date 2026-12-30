// How much water each zone's crop is likely to use over the next seven days: an
// estimate from the forecast, with what it leaves out said beside it.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';

// The words for `rain` are in api/v1/farm/features/irrigation-planning/rules.mjs.
type Rain = 'counted' | 'none' | 'no_amount' | 'no_chance' | 'unlikely' | 'small' | null;
interface Day { date: string; complete: boolean; rain_in: number | null; rain_chance: number | null; rain_counted_in: number | null; rain: Rain }
interface ZoneDay { date: string; use_in: number | null; rain_off_in: number | null; need_in: number | null }
interface Zone {
  id: string; name: string; acres: number | null; crop: string | null; stage: string | null; chosen_at: string | null;
  coefficient: { value: number; low: number; high: number } | null; caution: { used: number; may_reach: [number, number] } | null; soil_water: { inches: number; share: number } | null;
  days: ZoneDay[]; total: { use_in: number; rain_off_in: number; need_in: number; days: number; of: number } | null;
}
interface Plan {
  status: 'ok' | 'no_forecast'; tz: string | null; issued_at: string | null; days: Day[]; zones: Zone[];
  crops: { id: string; name: string }[]; stages: { id: string; name: string; about: string }[];
  rain_rule: { share: number; min_chance: number; min_share_of_reference: number };
}

const NAME = 'irrigation-planning';
const inch = (v: number) => `${v.toFixed(2)} in`;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const dayName = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const field = 'mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]';
const small = 'text-[12px] leading-relaxed text-[var(--fg-muted)]';

export function IrrigationPanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', NAME, farmId], queryFn: () => apiGet<Plan>(`/farm/farms/${farmId}/${NAME}`), staleTime: 10 * 60_000, refetchInterval: 30 * 60_000 });
  const [picked, pick] = React.useState<string | null>(null);
  // The forecast is fetched only for accounts where Weather alerts is in use (farm/weather/weather.mjs).
  const weather = useCapability('weather-alerts');
  if (q.isLoading) return <EmptyNote>Working out the week ahead…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load the irrigation estimate. Reload the page to try again.</p>;
  const plan = q.data;
  if (!plan.zones.length) return <EmptyNote>Draw a zone on this farm first. Then choose its crop here to see how much water it is likely to need.</EmptyNote>;
  const z = plan.zones.find((x) => x.id === picked) ?? plan.zones[0];
  const crop = plan.crops.find((c) => c.id === z.crop); const stage = plan.stages.find((s) => s.id === z.stage);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3 text-[13px]">
        {plan.zones.length > 1 ? (
          <select aria-label="Zone" value={z.id} onChange={(e) => pick(e.target.value)} className="h-9 max-w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]">
            {plan.zones.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        ) : <span className="font-semibold">{z.name}</span>}
        {z.acres !== null && <span className="tabular-nums text-[var(--fg-muted)]">{z.acres.toLocaleString()} acres</span>}
      </div>

      <Choice key={z.id} farmId={farmId} zone={z} plan={plan} />

      {plan.status === 'no_forecast' ? (
        weather.loading ? null : weather.item?.status !== 'available' ? (
          <EmptyNote>There is no forecast for this farm, so there is no estimate. The estimate is worked out from the farm's forecast, and a forecast is kept only while Weather alerts is in use on the account, and it is not in use now. Coming back later will not change this: ask the owner of the account about Weather alerts.</EmptyNote>
        ) : (
          <EmptyNote>There is no current forecast for this farm, so there is no estimate. Forecasts cover farms in the United States and are renewed about every hour. Look at the Weather tab, or come back later.</EmptyNote>
        )
      ) : !crop || !stage ? (
        <EmptyNote>No crop is chosen for this zone, so it has no estimate yet.</EmptyNote>
      ) : !z.total ? (
        <EmptyNote>The forecast does not cover a whole day yet, so there is no estimate. Come back in a few hours.</EmptyNote>
      ) : (
        <Week zone={z} days={plan.days} total={z.total} />
      )}

      {z.soil_water && (
        <p className="text-[13px] text-[var(--fg-muted)]">
          The soil in this zone can hold about <span className="tabular-nums text-[var(--fg)]">{z.soil_water.inches.toFixed(1)} in</span> of water that plants can use in its top 3 ft
          (USDA soil survey{z.soil_water.share < 0.995 ? `, which rates ${pct(z.soil_water.share)} of the zone` : ''}). Shown to help you judge the numbers above. It is not used in them.
        </p>
      )}

      {plan.status === 'ok' && crop && stage && z.coefficient && (
        <div className="max-w-[85ch] space-y-2 border-t border-[var(--border)] pt-4">
          <p className={small}>
            <span className="font-medium text-[var(--fg)]">How this is made.</span> Each day's lowest and highest forecast temperature, with the strength of the sun at your latitude on that date,
            give what well-watered short grass would use (the Hargreaves method in FAO Irrigation and Drainage Paper 56). That is multiplied by the paper's figure for {crop.name.toLowerCase()} at
            this stage, <span className="tabular-nums">{z.coefficient.value.toFixed(2)}</span>
            {z.coefficient.low !== z.coefficient.high && <> (it runs from <span className="tabular-nums">{z.coefficient.low.toFixed(2)} to {z.coefficient.high.toFixed(2)}</span> through the stage, and we use the middle)</>}.
            Then {pct(plan.rain_rule.share)} of a day's forecast rain is taken off, but only when the chance of rain reaches {plan.rain_rule.min_chance}%, the amount is more
            than {pct(plan.rain_rule.min_share_of_reference)} of that day's grass figure, and never more than the crop uses that day.
          </p>
          <p className={small}>
            <span className="font-medium text-[var(--fg)]">What it leaves out.</span> This is an estimate from a forecast. It does not measure the water your crop actually used. It does not know your
            irrigation system or its losses, what you have already applied, or how wet the soil is now. Rain is not carried from one day to the next, so after a soaking rain you need less than
            this says. The method works from temperature alone: it tends to read high in humid weather and low in windy weather. The crop figures are for a healthy crop that is not short of water,
            in a moderately humid climate with light wind; in dry or windy places a crop at full cover or ripening can use more. Just after planting, a field whose soil surface is wetted often
            (frequent sprinkling or daily rain) can use much more than the figure for that stage gives.
          </p>
          {plan.issued_at && (
            <p className={small}>
              From the forecast on the Weather tab, issued {new Date(plan.issued_at).toLocaleString(undefined, { timeZone: plan.tz ?? undefined, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.
              One forecast for the whole farm.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function rainWords(day: Day | undefined, off: number | null): { main: string; note?: string } {
  if (!day || day.rain === null) return { main: '–' };
  const amount = day.rain_in === null ? '' : `${inch(day.rain_in)} forecast`;
  if (day.rain === 'none') return { main: 'No rain forecast' };
  if (day.rain === 'no_amount') return { main: 'None taken off', note: `The forecast gives no amount${day.rain_chance === null ? '' : ` (${day.rain_chance}% chance of rain)`}.` };
  if (day.rain === 'no_chance') return { main: 'None taken off', note: `${amount}, but no chance of rain is given.` };
  if (day.rain === 'unlikely') return { main: 'None taken off', note: `${amount}, but the chance is only ${day.rain_chance}%.` };
  if (day.rain === 'small') return { main: 'None taken off', note: `${amount}: so little that it usually dries off before the crop can use it, so none is taken off.` };
  const capped = off !== null && day.rain_counted_in !== null && off < day.rain_counted_in;
  return { main: off === null ? '–' : `${inch(off)} taken off`, note: `${amount}${capped ? '. No more is taken off than the crop uses that day.' : '.'}` };
}

function Week({ zone, days, total }: { zone: Zone; days: Day[]; total: NonNullable<Zone['total']> }) {
  const all = total.days === total.of;
  return (
    <section aria-label={`Estimate for ${zone.name}`}>
      <p className="text-[13px] text-[var(--fg-muted)]">Estimated water to supply, {all ? `next ${total.of} days` : `${total.days} of the next ${total.of} days`}</p>
      <p className="mt-0.5 text-[18px] font-semibold tabular-nums">{inch(total.need_in)}</p>
      <p className="mt-0.5 text-[13px] tabular-nums">
        The crop is estimated to use {inch(total.use_in)}{total.rain_off_in > 0 ? `, and ${inch(total.rain_off_in)} of forecast rain is taken off.` : '. No forecast rain is taken off.'}
        {!all && ' Days the forecast does not fully cover are left out, not guessed.'}
      </p>
      {zone.caution && (
        <p role="note" className="mt-2 max-w-[85ch] rounded-[var(--radius-md)] border border-[var(--border-strong)] px-3 py-2 text-[13px]">
          <span className="font-medium">May be well short just after planting.</span> This uses the paper's figure of <span className="tabular-nums">{zone.caution.used.toFixed(2)}</span> for
          this stage, which assumes the soil surface is wetted only now and then. If you water often, for example with frequent sprinkling, the paper says the figure can approach{' '}
          <span className="tabular-nums">{zone.caution.may_reach[0].toFixed(1)} to {zone.caution.may_reach[1].toFixed(1)}</span>, so the crop and wet soil together can use up to about <span className="tabular-nums">{(zone.caution.may_reach[1] / zone.caution.used).toFixed(1)}</span> times what is shown here.
        </p>
      )}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[420px] text-[13px] tabular-nums">
          <thead><tr className="text-left text-[12px] text-[var(--fg-muted)]">
            {['Day', 'Crop use', 'Forecast rain', 'To supply'].map((h) => <th key={h} scope="col" className="pb-1.5 pr-3 font-medium">{h}</th>)}
          </tr></thead>
          <tbody>
            {zone.days.map((d) => {
              const rain = rainWords(days.find((x) => x.date === d.date), d.rain_off_in);
              return (
                <tr key={d.date} className="border-t border-[var(--border)] align-top">
                  <th scope="row" className="whitespace-nowrap py-1.5 pr-3 text-left font-medium">{dayName(d.date)}</th>
                  {d.use_in === null || d.need_in === null ? (
                    <td colSpan={3} className="py-1.5 text-[var(--fg-muted)]">No estimate: the forecast does not cover this whole day.</td>
                  ) : <>
                    <td className="py-1.5 pr-3">{inch(d.use_in)}</td>
                    <td className="py-1.5 pr-3">{rain.main}{rain.note && <span className="block text-[12px] text-[var(--fg-muted)]">{rain.note}</span>}</td>
                    <td className="py-1.5 font-semibold">{inch(d.need_in)}</td>
                  </>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// The crop and growth stage of one zone, and the form that changes them.
function Choice({ farmId, zone, plan }: { farmId: string; zone: Zone; plan: Plan }) {
  const qc = useQueryClient();
  const { usable, item, loading } = useCapability(NAME);
  const paused = item?.status === 'paused';
  const mayEdit = useHasRole('farm:onboard');
  const [form, setForm] = React.useState<{ crop: string; stage: string } | null>(null);
  const [saved, setSaved] = React.useState<string | null>(null);
  const crop = plan.crops.find((c) => c.id === zone.crop); const stage = plan.stages.find((s) => s.id === zone.stage);
  const save = useMutation({
    mutationFn: (f: { crop: string; stage: string }) => apiPut(`/farm/farms/${farmId}/${NAME}/zones/${zone.id}`, f.crop ? f : { crop: null, stage: null }),
    onSuccess: async (_r, f) => {
      await qc.invalidateQueries({ queryKey: ['farm', NAME, farmId] });
      const c = plan.crops.find((x) => x.id === f.crop); const s = plan.stages.find((x) => x.id === f.stage);
      setSaved(c && s ? `Saved. ${zone.name} is now estimated as ${c.name.toLowerCase()}, ${s.name.toLowerCase()}.` : `Saved. ${zone.name} has no crop now, so it has no estimate.`);
      setForm(null);
    },
  });
  const open = () => { save.reset(); setSaved(null); setForm({ crop: zone.crop ?? '', stage: zone.stage ?? plan.stages[0]?.id ?? '' }); };
  const about = form ? plan.stages.find((s) => s.id === form.stage)?.about : null;
  return (
    <section className="rounded-[var(--radius-lg)] bg-[var(--surface-sunken)] px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 text-[13px]">
          {crop && stage ? <>
            <p><span className="font-semibold">{crop.name}</span>, {stage.name.toLowerCase()}</p>
            <p className="text-[12px] text-[var(--fg-muted)]">
              {stage.about}{zone.chosen_at && ` Chosen ${new Date(zone.chosen_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}.`} Change the stage as the crop grows: the estimate does not follow it by itself.
            </p>
          </> : loading ? null : (
            <p className="text-[var(--fg-muted)]">
              {!mayEdit ? 'No crop is chosen for this zone. A manager or owner of your account can choose it.'
                : usable ? 'Say what grows in this zone and how far along it is. The estimate needs both.'
                : 'No crop is chosen for this zone.'}
            </p>
          )}
        </div>
        {mayEdit && usable && !form && <Button size="sm" variant="outline" onClick={open} aria-label={`${crop ? 'Change' : 'Choose'} the crop and stage for ${zone.name}`}>{crop ? 'Change crop or stage' : 'Choose crop and stage'}</Button>}
      </div>
      {mayEdit && paused && <p className="mt-2 text-[12px] text-[var(--fg-muted)]">Irrigation planning is paused, so crops and stages cannot be changed for now.</p>}
      {saved && !form && <p role="status" className="mt-2 text-[13px]">{saved}</p>}
      {form && (
        <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(form); }}>
          <label className="block text-[12px]">Crop in this zone
            <select className={field} value={form.crop} onChange={(e) => setForm({ ...form, crop: e.target.value })}>
              <option value="">No crop, or one not listed (no estimate)</option>
              {plan.crops.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label className="block text-[12px]">Growth stage now
            <select className={field} value={form.stage} disabled={!form.crop} onChange={(e) => setForm({ ...form, stage: e.target.value })}>
              {plan.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          {form.crop && about && <p className="text-[12px] text-[var(--fg-muted)] sm:col-span-2">{about}</p>}
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button size="sm" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : form.crop ? 'Save crop and stage' : 'Save with no crop'}</Button>
            <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={() => setForm(null)}>Cancel</Button>
          </div>
          {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)] sm:col-span-2">That didn't save. Check your connection and try again.</p>}
        </form>
      )}
    </section>
  );
}
