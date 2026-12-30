// Green cover between crops, zone by zone: the two dates, the satellite passes between
// them, and what those passes show. Every number and sentence comes from the server.
import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ShowAllZones, byNeed, useEditing, useMarkEditing, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import { PassTable, day, seasonLabel, useEvidence, type ZoneEvidence } from './shared';
import { CopernicusCredit } from '@crm/components/farm/Credits';
import { Fold, shared } from '@crm/components/farm/Fold';

const field = 'mt-1 block h-9 w-full max-w-[220px] rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px]';
const NEED: Record<string, number> = { no_green_cover: 0, not_enough: 1, green_cover: 2, none: 3 };
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function GreenCoverPanel({ farmId }: { farmId: string }) {
  const [season, setSeason] = React.useState<number | null>(null);
  const q = useEvidence(farmId, season);
  const live = useCapability('stewardship').usable;
  // While another season is on its way the last one stays up, and cannot be edited by mistake.
  const canEdit = useHasRole('farm:onboard') && live && !q.isPlaceholderData;
  // Worst first: no green cover seen, then not enough clear passes to tell, then green cover, then seasons not begun.
  // A row whose dates are being edited stays shown when the list is cut short, and a row just
  // saved stays shown even if its new answer moves it down, until the list is next opened or cut short.
  const shownSeason = q.data?.season;
  const { editing, mark } = useEditing();
  const top = useZoneLimit(React.useMemo(() => byNeed(q.data?.zones ?? [], (z) => [NEED[z.verdict ?? 'none'] ?? 3], (z) => z.name), [q.data]),
    undefined, { key: (z) => `${z.zone_id}-${shownSeason}`, editing });

  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load this. Reload the page to try again.</p>;
  const d = q.data;
  if (!d.zones.length) return <EmptyNote>Draw a zone first. Green cover is looked at zone by zone.</EmptyNote>;
  const byDefault = d.zones.find((z) => z.is_default);
  // Said once for the list, not in every zone (it was the same two sentences 262 times on a big farm).
  const defaults = d.zones.filter((z) => z.is_default).length;
  const open = d.zones.some((z) => z.phase === 'open');
  const sameDates = shared(d.zones, datesLine, 2, true);

  return (
    <div className="space-y-4 text-[13px]">
      <label className="block text-[12px] text-[var(--fg-muted)]">Season
        <select className={`${field} text-[var(--fg)]`} value={season ?? d.season} onChange={(e) => setSeason(Number(e.target.value))}>
          {[...new Set([d.season, ...d.seasons])].sort((a, b) => b - a).map((y) => <option key={y} value={y}>{seasonLabel(y)}</option>)}
        </select>
      </label>

      {(defaults > 0 || open) && !q.isPlaceholderData && (
        <p className="text-[12px] text-[var(--fg)]">
          {defaults > 0 && <>{defaults === d.zones.length ? (d.zones.length === 1 ? 'This zone uses' : `All ${d.zones.length.toLocaleString('en-US')} zones use`) : `${defaults.toLocaleString('en-US')} of ${d.zones.length.toLocaleString('en-US')} zones use`} our default dates, not yours.{canEdit && ' Set your own for a truer answer.'} </>}
          {open && 'A zone whose next crop is not in yet can change until it goes in.'}
        </p>
      )}
      {sameDates && !q.isPlaceholderData && <p className="text-[12px] tabular-nums text-[var(--fg-muted)]">Every zone: {sameDates}</p>}

      {q.isPlaceholderData
        ? <p role="status" className="text-[var(--fg-muted)]">Loading that season…</p>
        : <div>
            <ul id={top.listId}>{top.shown.map((z) => <Zone key={`${z.zone_id}-${d.season}`} z={z} farmId={farmId} season={d.season} canEdit={canEdit} mark={mark} pin={top.pin} sameDates={!!sameDates} />)}</ul>
            <ShowAllZones limit={top} order="those with no green cover seen first" />
          </div>}

      {!live && <p className="text-[12px] text-[var(--fg-muted)]">This is paused. What you already have stays here, and dates can't be changed for now.</p>}
      <Fold what="how this is made, and what it cannot tell">
      <p className="max-w-[80ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">
        How this is made: greenness (the NDVI index) from Sentinel-2 satellite passes with a clear view, averaged over the zone, on the days between
        the two dates. A pass counts as green cover at {d.green_line.toFixed(2)} or more. That line comes from published work on winter cover and is a
        starting point: it has not been checked on your farm.{byDefault && ` Our default dates, ${day(byDefault.cash_off)} to ${day(byDefault.next_in)}, follow the usual end of corn harvest and start of planting in Iowa and Illinois. They may not fit your zone.`}
      </p>
      <p className="max-w-[80ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">
        What it cannot tell: which plant is green (a sown cover crop, weeds, volunteer grain and winter wheat look alike), whether it was sown, how much
        of the zone is covered, or anything about tillage. A thin, young or late-sown cover crop can stay under the {d.green_line.toFixed(2)} line all
        season, so &quot;no green cover seen&quot; does not mean nothing was sown. Cloud, haze and snow hide the ground, so a day with no clear pass says nothing either way.
      </p>
      </Fold>
      <CopernicusCredit dates={d.zones.flatMap((z) => z.passes.map((p) => p.date))} />
    </div>
  );
}

const REFUSED: Record<string, string> = {
  invalid_cash_off: 'The day the cash crop came off must be in the year of this season.',
  invalid_next_in: 'The next crop must go in after the cash crop came off, and within a year of it.',
  feature_not_available: "This is paused, so dates can't be changed for now.",
};

/** A zone's two dates and the passes looked at, in words. */
function datesLine(z: ZoneEvidence): string {
  const passes = !z.looked || z.phase === 'ahead' ? ''
    : z.phase === 'open' ? ` Passes from ${day(z.looked.start)} to today.` : ` Passes from ${day(z.looked.start)} to ${day(z.looked.end)}.`;
  return `Cash crop off ${day(z.cash_off, true)}, next crop in ${day(z.next_in, true)}${z.is_default ? ' (our default dates)' : ''}.${passes}`;
}

function Zone({ z, farmId, season, canEdit, mark, pin, sameDates }: {
  z: ZoneEvidence; farmId: string; season: number; canEdit: boolean; sameDates: boolean;
  mark: (id: string, on: boolean) => void; pin: (id: string) => void;
}) {
  const rowId = `${z.zone_id}-${season}`;
  const qc = useQueryClient();
  const [edit, setEdit] = React.useState<{ cash_off: string; next_in: string } | null>(null);
  const [saved, setSaved] = React.useState(false);
  const save = useMutation({
    mutationFn: () => apiPut(`/farm/farms/${farmId}/stewardship/${z.zone_id}`, { season, cash_off: edit!.cash_off, next_in: edit!.next_in }),
    // Pinned before the new answers arrive, so the row cannot drop out of a cut-short list on the way.
    onSuccess: async () => { pin(rowId); await qc.invalidateQueries({ queryKey: ['farm', 'stewardship', farmId] }); refocus.current = true; setEdit(null); setSaved(true); },
  });
  useMarkEditing(mark, rowId, edit !== null || save.isPending);
  // The dates button goes away while the form is open: back to it after Save or Cancel, so a keyboard user keeps their place.
  const editBtn = React.useRef<HTMLButtonElement>(null);
  const refocus = React.useRef(false);
  React.useEffect(() => {
    if (edit || !refocus.current) return;
    refocus.current = false;
    if (!document.activeElement || document.activeElement === document.body) editBtn.current?.focus();
  }, [edit]);
  const counted = z.passes.filter((p) => p.counted).length;
  return (
    <li className="border-t border-[var(--border)] py-3 first:border-t-0 first:pt-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-[14px] font-semibold">{z.name} <span className="text-[12px] font-normal tabular-nums text-[var(--fg-muted)]">{z.acres.toLocaleString()} acres</span></h3>
        </div>
        {canEdit && !edit && <Button ref={editBtn} size="sm" variant="outline" aria-label={`${z.is_default ? 'Set' : 'Change'} dates for ${z.name}`}
          onClick={() => { save.reset(); setSaved(false); setEdit({ cash_off: z.cash_off, next_in: z.next_in }); }}>{z.is_default ? 'Set dates' : 'Change dates'}</Button>}
      </div>

      {edit ? (
        <form className="mt-3 space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <label className="block text-[12px]">The cash crop came off on
            <input autoFocus className={field} type="date" required min={`${season}-01-01`} max={`${season}-12-31`} value={edit.cash_off} onChange={(e) => setEdit({ ...edit, cash_off: e.target.value })} />
          </label>
          <label className="block text-[12px]">The next crop goes in on
            <input className={field} type="date" required min={edit.cash_off ? plusDays(edit.cash_off, 1) : undefined} max={edit.cash_off ? plusDays(edit.cash_off, 366) : undefined}
              value={edit.next_in} onChange={(e) => setEdit({ ...edit, next_in: e.target.value })} />
          </label>
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save dates'}</Button>
            <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={() => { refocus.current = true; setEdit(null); }}>Cancel</Button>
          </div>
          <p className="text-[12px] text-[var(--fg-muted)]">Only satellite passes between these two days are looked at. If the next crop is not in yet, give the day you expect.</p>
          {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{REFUSED[(save.error as ApiError).message] ?? "That didn't save. Check the dates and try again."}</p>}
        </form>
      ) : (
        <>
          {saved && <p role="status" className="mt-2 text-[12px]">Saved. The answer below uses your dates for {z.name}.</p>}
          {z.phase === 'ahead'
            ? <p className="mt-2 text-[var(--fg-muted)]">Nothing to show yet: the cash crop comes off {day(z.cash_off)}.</p>
            : <p className="mt-1 text-[14px] font-medium">{z.says}</p>}
          {/* The two dates and the passes looked at, in one line; said once above the list instead when every zone has the same. */}
          {!sameDates && <p className="mt-0.5 text-[12px] tabular-nums text-[var(--fg-muted)]">{datesLine(z)}</p>}
          {z.looked && z.phase !== 'ahead' && counted < z.passes.length && (
            <p className="mt-0.5 text-[12px] tabular-nums text-[var(--fg-muted)]">
              {`${z.passes.length - counted} of the ${z.passes.length} listed ${z.passes.length - counted === 1 ? 'is' : 'are'} not counted.`}
            </p>
          )}
          {z.passes.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer text-[12px] text-[var(--fg-muted)]">{z.passes.length === 1 ? 'The pass and its greenness' : `All ${z.passes.length} passes and their greenness`}</summary>
              <div className="mt-2"><PassTable passes={z.passes} /></div>
            </details>
          )}
        </>
      )}
    </li>
  );
}
