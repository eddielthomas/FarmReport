// "Season so far": the weather that has already happened on a farm's area, beside the
// same dates in the ten years before. The server does the sums (features/season-weather).
import * as React from 'react';
import { CalendarRange } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import type { FeatureUi } from '../registry';

interface Crop { key: string; label: string; base_f: number; cap_f: number | null; early_cap_f: number | null }
interface Settings { season_start: string; crop: string }
interface SeasonWeather {
  status: 'ok' | 'stale' | 'behind' | 'paused' | 'unavailable' | 'no_location';
  settings: Settings; crops: Crop[]; source: { name: string; url: string; about: string }; fetched_at: string | null; rain_day_in: number;
  season: { start: string; through: string | null; days: number; missing_days: number };
  today: string; as_of: string | null; behind_days: number | null; compared_years: number; years_back: number;
  rain: { total_in: number | null; usual_in: number | null };
  gdd: { total: number | null; usual: number | null };
  dry: { days: number; last_rain: string | null; exact: boolean; usual_days: number | null; years: number } | null;
}

const day = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const time = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const days = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'day' : 'days'}`;
const tenth = (v: number) => Math.round(v * 10) / 10;
// Why there is nothing to show, and what to do next. Only managers and owners can draw a boundary.
function why(status: SeasonWeather['status'], canEdit: boolean) {
  if (status === 'no_location') return canEdit ? "Draw the farm's boundary first, so we know where to look."
    : "This farm has no boundary yet. Ask a manager or owner to draw it, so we know where to look.";
  if (status === 'paused') return 'Updates are paused, and no weather history is stored for this farm yet. It fills in by itself when updates start again; look back then.';
  return "We can't get the weather history right now. We try again within the hour, so look again later.";
}

// This season beside the usual, in words: more, less or the same.
function versus(now: number, usual: number | null, years: number, of: number, show: (v: number) => string) {
  if (usual === null) return 'There are too few complete earlier years to say what is usual.';
  const gap = now - usual;
  const than = gap === 0 ? 'This season is the same.' : `This season is ${show(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'}.`;
  const which = years < of ? `${years} of the ${of} years before (the others have days missing)` : `the ${years} years before`;
  return `Usual by this date: ${show(usual)}, the average of ${which}. ${than}`;
}

function method(c: Crop) {
  const held = c.cap_f === null ? `counted as no lower than ${c.base_f}°F` : `held between ${c.base_f}°F and ${c.cap_f}°F`;
  const early = c.early_cap_f === null ? '' : ` Early in the season the high is held at ${c.early_cap_f}°F.`;
  return `Each day's high and low are ${held}, averaged, and ${c.base_f} is taken off.${early}`;
}

function Row({ label, value, children }: { label: string; value: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-[var(--border)] py-3 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <dt className="text-[13px] font-medium text-[var(--fg)]">{label}</dt>
        <dd className="text-[14px] font-semibold tabular-nums text-[var(--fg)]">{value}</dd>
      </div>
      <dd className="mt-1 max-w-[75ch] text-[13px] text-[var(--fg-muted)]">{children}</dd>
    </div>
  );
}

function SeasonPanel({ farmId }: { farmId: string }) {
  const canEdit = useHasRole('farm:onboard');
  const q = useQuery({ queryKey: ['farm', 'season-weather', farmId], queryFn: () => apiGet<SeasonWeather>(`/farm/farms/${farmId}/season-weather`), staleTime: 10 * 60_000 });
  if (q.isLoading) return <EmptyNote>Getting the season's weather…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load the season's weather. Reload the page to try again.</p>;
  const w = q.data;
  const crop = w.crops.find((c) => c.key === w.settings.crop);
  const asOf = w.as_of;
  if (!asOf) return <div className="space-y-4"><EmptyNote>{why(w.status, canEdit)}</EmptyNote><SeasonSettings farmId={farmId} w={w} /></div>;

  const { season, rain, gdd, dry } = w;
  const begun = season.through !== null;
  const behind = w.behind_days ?? 0;
  const notIn = behind > 0 ? ` The ${days(behind)} since then ${behind === 1 ? 'is' : 'are'} not in yet, so rain on ${behind === 1 ? 'it' : 'them'} would not show here.` : '';
  const holes = begun && rain.total_in === null ? `Too many days have no data to add this up: ${days(season.missing_days)} of ${season.days + season.missing_days}.` : null;
  return (
    <div className="space-y-4">
      {w.status === 'stale' && (
        <p role="alert" className="text-[13px] text-[var(--risk-high)]">
          We have not been able to get new weather since {w.fetched_at ? time(w.fetched_at) : 'some days ago'}. These numbers stop at {day(asOf)}. We keep trying.
        </p>
      )}
      {w.status === 'behind' && (
        <p role="alert" className="text-[13px] text-[var(--risk-high)]">
          These numbers stop at {day(asOf)}, {days(behind)} before today. The source has nothing newer yet; it is usually two to three days behind. We keep checking.
        </p>
      )}
      {w.status === 'paused' && <p className="text-[13px] text-[var(--fg-muted)]">Updates are paused. These numbers stop at {day(asOf)}.</p>}
      <p className="text-[13px] text-[var(--fg-muted)]">
        {begun ? `From ${day(season.start)} to ${day(asOf)}, the latest day we have.`
          : w.status === 'ok' ? `Your season started ${day(season.start)}. Its first days of weather arrive two to three days later.`
          : `Your season started ${day(season.start)}. We have no weather for it yet.`}
      </p>
      <dl>
        {begun && (
          <Row label="Rain" value={rain.total_in === null ? 'Not known' : `${tenth(rain.total_in).toFixed(1)} in`}>
            {rain.total_in === null ? holes : versus(tenth(rain.total_in), rain.usual_in === null ? null : tenth(rain.usual_in), w.compared_years, w.years_back, (v) => `${v.toFixed(1)} in`)}
          </Row>
        )}
        {dry && (
          <Row label={`Days without a real rain, up to ${day(asOf)}`} value={!dry.exact ? `At least ${days(dry.days)}` : dry.days === 0 ? 'None' : days(dry.days)}>
            {dry.exact && dry.last_rain
              ? `A real rain here is ${w.rain_day_in} in or more in one day. The last was ${day(dry.last_rain)}${dry.days === 0 ? ', the latest day we have' : `, ${days(dry.days)} before ${day(asOf)}`}.`
              : `None of the ${days(dry.days)} up to ${day(asOf)} had ${w.rain_day_in} in or more in one day. We have no data for the day before them, so it may be longer.`}
            {notIn}
            {dry.usual_days !== null && ` On this date in the ${dry.years} years before, it had been ${days(dry.usual_days)} on average.`}
          </Row>
        )}
        {begun && (
          <Row label={`Growing degree days${crop ? `, ${crop.label.toLowerCase()}` : ''}`} value={gdd.total === null ? 'Not known' : gdd.total.toLocaleString('en-US')}>
            {gdd.total === null ? holes : versus(gdd.total, gdd.usual, w.compared_years, w.years_back, (v) => Math.round(v).toLocaleString('en-US'))}
            {crop && <span className="mt-1 block text-[12px]">{method(crop)}</span>}
          </Row>
        )}
      </dl>
      {begun && season.missing_days > 0 && rain.total_in !== null && (
        <p className="text-[13px] text-[var(--fg-muted)]">
          {days(season.missing_days)} in this season {season.missing_days === 1 ? 'has' : 'have'} no data. {season.missing_days === 1 ? 'It is' : 'They are'} left out here and in the earlier years.
        </p>
      )}
      <SeasonSettings farmId={farmId} w={w} />
      <p className="max-w-[75ch] text-[12px] text-[var(--fg-muted)]">
        This is the weather for the area around your farm, not a gauge in your field: a storm can hit or miss your field and not show here. {w.source.about}{' '}
        {w.fetched_at && `Last updated ${time(w.fetched_at)}. `}
        Source: <a className="underline underline-offset-2" href={w.source.url} target="_blank" rel="noreferrer">{w.source.name}</a>.
      </p>
    </div>
  );
}

const input = 'h-9 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)] disabled:opacity-50';
const cropName = (c: Crop) => `${c.label} (base ${c.base_f}°F${c.cap_f === null ? ', no cap' : `, cap ${c.cap_f}°F`})`;

function SeasonSettings({ farmId, w }: { farmId: string; w: SeasonWeather }) {
  const qc = useQueryClient();
  const canEdit = useHasRole('farm:onboard');
  const id = React.useId();
  const [form, setForm] = React.useState<{ start: string; crop: string } | null>(null);
  const [saved, setSaved] = React.useState(false);
  const save = useMutation({
    mutationFn: () => apiPut<Settings>(`/farm/farms/${farmId}/season-weather`, { season_start: form!.start.slice(5), crop: form!.crop }),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['farm', 'season-weather', farmId] }); setForm(null); setSaved(true); },
  });
  const crop = w.crops.find((c) => c.key === w.settings.crop);
  const open = () => { save.reset(); setSaved(false); setForm({ start: `2023-${w.settings.season_start}`, crop: w.settings.crop }); };
  return (
    <section className="border-t border-[var(--border)] pt-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[13px] font-semibold">What counts as the season</h3>
          {!form && <p className="mt-0.5 text-[13px] text-[var(--fg-muted)]">It starts {day(`2023-${w.settings.season_start}`)} each year. Degree days are counted for {crop ? crop.label.toLowerCase() : 'corn'}.</p>}
          {saved && !form && <p role="status" className="mt-0.5 text-[13px] text-[var(--fg)]">Saved. The numbers above now use it.</p>}
        </div>
        {canEdit && !form && w.status !== 'paused' && <Button size="sm" variant="outline" onClick={open} aria-label="Change the season start and crop">Change</Button>}
      </div>
      {form && (
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <label htmlFor={`${id}-start`} className="min-w-[150px]">Season starts on</label>
            <input id={`${id}-start`} type="date" required min="2023-01-01" max="2023-12-31" className={input} value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <label htmlFor={`${id}-crop`} className="min-w-[150px]">Crop for degree days</label>
            <select id={`${id}-crop`} className={`${input} max-w-full`} value={form.crop} onChange={(e) => setForm({ ...form, crop: e.target.value })}>
              {w.crops.map((c) => <option key={c.key} value={c.key}>{cropName(c)}</option>)}
            </select>
          </div>
          <p className="max-w-[75ch] text-[12px] text-[var(--fg-muted)]">The year does not matter. Use your planting date if you want degree days that follow your crop.</p>
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
            <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={() => setForm(null)}>Cancel</Button>
          </div>
          {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">That didn't save. Check the date and try again.</p>}
        </form>
      )}
    </section>
  );
}

const ui: FeatureUi = {
  name: 'season-weather',
  farmPanels: [{ id: 'season-weather', tab: 'weather', order: 200, title: 'Season so far', icon: CalendarRange, capability: 'weather-alerts', reading: true, Panel: SeasonPanel }],
};
export default ui;
