// Orchard and vineyard blocks: which are well behind the others in greenness, and which
// sit lowest (a frost hint). Every number comes from /farm/farms/:id/orchard; what is not
// known is said, never filled in.
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import { useMemo } from 'react';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ShowAllZones, byNeed, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import { Fold } from '@crm/components/farm/Fold';

interface Point { date: string; value: number }
interface Block {
  id: string; name: string; acres: number | null;
  reading: Point | null; earlier: Point | null; change: number | null;
  unconfirmed: boolean; fresh: boolean; gap: number | null; lagging: boolean;
}
interface Vigor {
  status: 'ok' | 'too_few_blocks' | 'no_readings' | 'too_few_readings';
  middle: number | null; compared: number; newest: string | null; age_days: number | null; stale: boolean; blocks: Block[];
}
interface FrostBlock { id: string; name: string; low_ft: number | null; high_ft: number | null; mid_ft: number | null; above_lowest_ft: number | null; near_lowest: boolean | null }
interface Frost { status: 'ok' | 'level' | 'too_few' | 'no_heights' | 'unavailable'; spread_ft: number | null; blocks: FrostBlock[] }
interface Orchard {
  vigor: Vigor; frost: Frost; left_out: number;
  settings: { lag_gap: number; min_blocks: number; fresh_days: number; stale_days: number; earlier_days: number; history_days: number; min_spread_ft: number };
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const n2 = (v: number) => Math.abs(v).toFixed(2);
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const list = (names: string[]) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const small = 'text-[12px] leading-relaxed text-[var(--fg-muted)]';
// Up to three blocks by name; more are counted (they lead the list below). Naming every one ran to 15 lines on a phone.
const NAME_UP_TO = 3;
const who = (names: string[]) => (names.length <= NAME_UP_TO ? list(names) : `${names.length.toLocaleString()} blocks, listed first below,`);

export function OrchardPanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'orchard', farmId], queryFn: () => apiGet<Orchard>(`/farm/farms/${farmId}/orchard`), staleTime: 10 * 60_000 });
  if (q.isLoading) return <EmptyNote>Loading your blocks…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load your blocks. Reload the page to try again.</p>;
  const { vigor, frost, left_out, settings } = q.data;
  const leftOut = left_out > 0 && `${count(left_out, 'zone')} drawn as a barn or a wetland ${left_out === 1 ? 'is' : 'are'} left out.`;
  if (!vigor.blocks.length) {
    return <EmptyNote>No blocks yet. Draw each block as its own zone on this farm. It is compared here after its first clear satellite pass. {leftOut}</EmptyNote>;
  }
  return (
    <div className="space-y-6">
      <VigorPart vigor={vigor} settings={settings} />
      <FrostPart frost={frost} minFt={settings.min_spread_ft} />
      <Fold what="how blocks are compared">
      <p className={`max-w-[80ch] ${small}`}>
        Greenness (NDVI) comes from free Sentinel-2 satellite images, averaged over each block. A block is compared when its newest trusted reading is within {settings.fresh_days} days of the newest on the farm.
        “Well behind” means at least {settings.lag_gap.toFixed(2)} below the middle value of the blocks compared: half of them are above it, half below. That level is a starting point and has not been checked in the field.
        It does not say why a block is behind: young trees, another variety or spacing, and ground cover between the rows all change greenness.
        Each dot in these images covers about 33 by 33 ft, so a block's reading mixes the trees or vines with the ground between the rows. When they are bare, the reading is mostly that ground cover.
        Missing trees are not counted: the dots are too coarse to see single trees.
        Every zone counts as a block unless it is drawn as a barn or a wetland, so a pond or yard drawn as a field will look behind. {leftOut}
      </p>
      </Fold>
      {vigor.newest && <p className={small}>Contains modified Copernicus Sentinel data {new Date(vigor.newest).getUTCFullYear()}.</p>}
    </div>
  );
}

function VigorPart({ vigor, settings }: { vigor: Vigor; settings: Orchard['settings'] }) {
  const { status, blocks } = vigor;
  const months = Math.round(settings.history_days / 30);
  const behind = blocks.filter((b) => b.lagging).map((b) => b.name);
  // Worst first: well behind, then a sharp drop waiting for a second pass, then furthest below the middle.
  const top = useZoneLimit(useMemo(() => byNeed(blocks, (b) => [b.lagging ? 0 : 1, b.unconfirmed ? 0 : 1, b.gap ?? Infinity], (b) => b.name), [blocks]));
  const old = vigor.stale && vigor.age_days !== null && vigor.newest;
  const on = vigor.newest ? day(vigor.newest) : '';
  const why = status === 'too_few_blocks' ? `This farm has ${count(blocks.length, 'block')}, and it takes ${settings.min_blocks} to compare. Draw each block as its own zone.`
    : status === 'no_readings' ? `None of your blocks has had a clear satellite pass in the last ${months} months. New readings arrive by themselves after each clear pass.`
    : status === 'too_few_readings' ? `Only ${vigor.compared} of your ${blocks.length} blocks ${vigor.compared === 1 ? 'has' : 'have'} a clear reading within ${settings.fresh_days} days of the newest on the farm, and it takes ${settings.min_blocks} to compare. This fills in after the next clear pass.`
    : null;
  return (
    <section aria-labelledby="orchard-vigor">
      <h3 id="orchard-vigor" className="text-[14px] font-semibold">Block vigor</h3>
      {old && (
        <p className="mt-2 text-[13px] font-medium text-[var(--fg)]">
          The newest clear reading is {vigor.age_days} days old, from {on}. There has been no clear pass since, so your blocks may have changed. When trees or vines are bare, the reading is mostly the ground cover between the rows.
        </p>
      )}
      {why ? <div className="mt-2"><EmptyNote>Nothing to compare yet. {why}</EmptyNote></div> : (
        <>
          <p className="mt-1 text-[14px]">
            {old
              ? (behind.length ? `On ${on}, ${who(behind)} ${behind.length === 1 ? 'was' : 'were'} well behind the other blocks.` : `On ${on}, no block was well behind the others.`)
              : (behind.length ? `${who(behind)} ${behind.length === 1 ? 'is' : 'are'} well behind the other blocks.` : 'No block is well behind the others.')}
          </p>
          {vigor.middle !== null && vigor.newest && (
            <p className="mt-0.5 text-[13px] tabular-nums text-[var(--fg-muted)]">
              The middle greenness of the {vigor.compared} blocks compared is {vigor.middle.toFixed(2)}, as of {day(vigor.newest)}.
            </p>
          )}
        </>
      )}
      {status !== 'too_few_blocks' && status !== 'no_readings' && (
        <>
        <ul id={top.listId} className="mt-3">
          {top.shown.map((b) => (
            <li key={b.id} className="border-t border-[var(--border)] py-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 break-words text-[14px] font-medium">
                  {b.name}
                  {b.acres !== null && <span className="ml-2 text-[12px] font-normal tabular-nums text-[var(--fg-muted)]">{b.acres.toLocaleString()} acres</span>}
                </span>
                {b.lagging && (old
                  ? <span className="shrink-0 rounded-full border border-[var(--border-strong)] px-2 py-0.5 text-[12px] font-medium text-[var(--fg-muted)]">Was well behind on {on}</span>
                  : <span className="shrink-0 rounded-full border border-[var(--risk-high)] px-2 py-0.5 text-[12px] font-medium text-[var(--risk-high)]">Well behind</span>)}
              </div>
              <p className="mt-0.5 text-[13px] tabular-nums text-[var(--fg-muted)]">{reading(b, months, Math.round(settings.earlier_days / 30))}</p>
              {b.unconfirmed && <p className="mt-0.5 text-[13px] text-[var(--fg)]">Its newest pass shows a sharp drop. That counts once a second clear pass agrees.</p>}
            </li>
          ))}
        </ul>
        <ShowAllZones limit={top} noun="blocks" order="those well behind first" />
        </>
      )}
    </section>
  );
}

// One block in words: its reading, how it sits against the others, and against itself earlier.
function reading(b: Block, months: number, back: number): string {
  if (!b.reading) return `No clear reading in the last ${months} months.`;
  const now = `${b.reading.value.toFixed(2)} on ${day(b.reading.date)}`;
  const others = !b.fresh ? '. Not compared: the other blocks have newer readings'
    : b.gap === null ? ''
    : b.gap === 0 ? ', level with the middle'
    : `, ${n2(b.gap)} ${b.gap < 0 ? 'below' : 'above'} the middle`;
  const itself = b.change === null || !b.earlier ? `No reading from about ${back} months earlier to compare with.`
    : `${b.change === 0 ? 'Unchanged' : `${b.change > 0 ? 'Up' : 'Down'} ${n2(b.change)}`} since ${day(b.earlier.date)}.`;
  return `${now}${others}. ${itself}`;
}

function FrostPart({ frost, minFt }: { frost: Frost; minFt: number }) {
  // Already ranked by the server, lowest (usually coldest) first; only cut short.
  const top = useZoneLimit(frost.blocks);
  const lowest = frost.blocks.find((b) => b.above_lowest_ft === 0) ?? null;
  const nearLowest = frost.blocks.filter((b) => b !== lowest && (b.above_lowest_ft === 0 || b.near_lowest)).length;
  const why = frost.status === 'unavailable' ? 'This hint uses the heights in the soil and land profile, which your account cannot use at the moment. The Features page shows what your plan includes.'
    : frost.status === 'no_heights' ? 'We have no heights for your blocks yet. Open the Land tab to fill them in. It covers farms in the United States.'
    : frost.status === 'too_few' ? 'Only one of your blocks has a height so far, so there is nothing to rank yet.'
    : frost.status === 'level' ? `${frost.spread_ft ? `The middle heights of your blocks are within ${frost.spread_ft} ft of each other` : 'Your blocks sit at the same middle height'}. That is too close for height to hint at which block is coldest.`
    : null;
  return (
    <section aria-labelledby="orchard-frost">
      <h3 id="orchard-frost" className="flex flex-wrap items-baseline gap-x-2 text-[14px] font-semibold">
        Frost: which blocks sit lowest
        <span className="rounded-full border border-[var(--border-strong)] px-2 py-0.5 text-[12px] font-medium text-[var(--fg-muted)]">A hint, not a forecast</span>
      </h3>
      {why ? <p className="mt-2 text-[13px] text-[var(--fg-muted)]">{why}</p> : (
        <>
          <p className="mt-1 max-w-[80ch] text-[13px] text-[var(--fg-muted)]">
            On still, clear nights cold air drains downhill and settles on the lowest ground. So the lowest blocks are usually the coldest.
          </p>
          <Fold what="how blocks are ranked" className="mt-1">
          <p className="max-w-[80ch] text-[13px] text-[var(--fg-muted)]">
            Blocks are ranked by the middle of each one's height range. A block less than {minFt} ft above the lowest is shown as about as low: the map cannot tell them apart. In a block that runs down a slope, its lower end is the colder part.
          </p>
          <p className={`mt-2 max-w-[80ch] ${small}`}>
            We get one forecast for the whole farm, so frost is not forecast block by block. Heights come from a public elevation map (U.S. Geological Survey). It does not show trees, hedges, buildings or wind machines, which also change where cold air settles.
          </p>
          </Fold>
          {lowest && (
            <p className="mt-2 text-[13px] text-[var(--fg)]">
              Lowest: <span className="font-medium">{lowest.name}</span>{lowest.low_ft !== null && `, ground from ${lowest.low_ft.toLocaleString()}${lowest.high_ft !== null && lowest.high_ft !== lowest.low_ft ? ` to ${lowest.high_ft.toLocaleString()}` : ''} ft above sea level`}.
              {nearLowest > 0 && ` ${count(nearLowest, 'more block')} ${nearLowest === 1 ? 'is' : 'are'} about as low.`}
            </p>
          )}
          {/* The full ranking behind a button: it repeats the blocks listed above, ten more rows on a phone. */}
          <Fold what="the blocks, lowest first" className="mt-1">
            <ol id={top.listId} className="mt-2">
              {top.shown.map((b) => (
                <li key={b.id} className="flex flex-wrap items-baseline justify-between gap-x-3 border-t border-[var(--border)] py-2 text-[13px]">
                  <span className="min-w-0 break-words font-medium">{b.name}</span>
                  <span className="tabular-nums text-[var(--fg-muted)]">
                    {b.low_ft === null || b.above_lowest_ft === null ? 'Height not known yet'
                      : `${b.above_lowest_ft === 0 ? 'Lowest' : b.near_lowest ? 'About as low as the lowest' : `${b.above_lowest_ft.toLocaleString()} ft higher`}: ground from ${b.low_ft.toLocaleString()}${b.high_ft !== null && b.high_ft !== b.low_ft ? ` to ${b.high_ft.toLocaleString()}` : ''} ft above sea level`}
                  </span>
                </li>
              ))}
            </ol>
            <ShowAllZones limit={top} noun="blocks" order="the lowest first" />
          </Fold>
        </>
      )}
      {why && (
        <p className={`mt-2 max-w-[80ch] ${small}`}>
          We get one forecast for the whole farm, so frost is not forecast block by block. Heights come from a public elevation map (U.S. Geological Survey). It does not show trees, hedges, buildings or wind machines, which also change where cold air settles.
        </p>
      )}
    </section>
  );
}
