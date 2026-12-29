// Buildings and ponds that public US maps already show inside the farm. The server reads the
// maps and does the measuring (api/v1/farm/features/structures); this only says it in words.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';

type Status = 'ok' | 'pending' | 'paused' | 'no_outline' | 'outside_us' | 'too_large' | 'too_spread_out' | 'place_failed';
interface Building { kind: string | null; use: string | null; sqft: number | null; imaged: string | null }
interface Kind { kind: string | null; count: number; sqft: number | null; unsized: number }
interface Pond { name: string | null; mapped: string | null; acres: number | null; acres_inside: number; crosses_edge: boolean }
interface Kept { at: string | null; retrying: boolean }
interface State { state: string; name: string }
type PartOf<T> = { status: 'pending' | 'failed' } | { status: 'none'; why: string; max_acres?: number }
  | { status: 'not_loaded'; missing: State[]; loaded: State[] } | ({ status: 'ok' | 'old' } & Kept & T);
interface Buildings { count: number; total_sqft: number | null; unsized: number; unplaced: number; by_kind: Kind[]; largest: Building[]; imaged_from: string | null; imaged_to: string | null }
interface Ponds { count: number; acres_inside: number; largest: Pond[]; unreadable?: number }
interface Answer {
  status: Status; working: boolean; acres?: number | null; max_acres?: number; max_miles?: number; us_share?: number | null;
  buildings?: PartOf<Buildings>; ponds?: PartOf<Ponds>;
  missing: { what: string; why: string }[];
  sources: { part: string; name: string; licence: string; licence_url: string | null; url: string }[];
}

const FIRST = 10;
const small = 'text-[12px] text-[var(--fg-muted)]';
const muted = 'text-[13px] text-[var(--fg-muted)]';
const num = (n: number) => n.toLocaleString('en-US');
const day = (iso: string | null, year = true) => (iso
  ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' })
  : null);
const acres = (a: number) => (a < 0.1 ? 'under 0.1 acre' : `${a.toLocaleString('en-US', { maximumFractionDigits: 1 })} acre${a === 1 ? '' : 's'}`);
const kindName = (k: string | null) => k ?? 'Use not given';
const and = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const SLOW_MS = 30 * 60_000;   // a state's file being loaded is a rare event: look again now and then, not every few seconds

const WHY: Record<Exclude<Status, 'ok' | 'too_large' | 'too_spread_out'>, string> = {
  pending: 'We are looking your farm up on the public maps. This can take a few minutes.',
  paused: 'This is paused for now, and we have nothing kept for your farm yet. It will fill in when it is switched back on.',
  no_outline: "Your farm has no boundary or zones on the map yet, so we can't tell which buildings and ponds are yours. Draw the boundary or a zone first.",
  outside_us: "Your farm is outside the United States, so nothing is listed. The maps this reads are US government maps and show nothing elsewhere, so an empty list would not mean there is nothing there.",
  place_failed: "We couldn't reach the map we use to check that your farm is in the United States, so nothing is listed yet. We try again within the hour.",
};
function whyNot(a: Answer): string {
  if (a.status === 'too_large') return `Your farm's outline is larger than ${num(a.max_acres ?? 0)} acres, which is more than we read from these maps at once, so nothing is listed. Nothing is counted for it.`;
  if (a.status === 'too_spread_out') return `Your farm's outline is spread over more than roughly ${num(a.max_miles ?? 0)} miles from one side to the other, which is more than we read from these maps at once, so nothing is listed. Nothing is counted for it.`;
  return WHY[a.status as keyof typeof WHY];
}

export function StructuresPanel({ farmId }: { farmId: string }) {
  const q = useQuery({
    queryKey: ['farm', 'structures', farmId], queryFn: () => apiGet<Answer>(`/farm/farms/${farmId}/structures`), staleTime: 60 * 60_000,
    refetchInterval: (s) => (s.state.data?.working || s.state.data?.status === 'pending' ? 15_000
      : s.state.data?.buildings?.status === 'not_loaded' ? SLOW_MS : false),
  });
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load your buildings and ponds. Reload the page to try again.</p>;
  const a = q.data;
  if (a.status !== 'ok') {
    return (
      <div className="space-y-3">
        <p className={muted}>{whyNot(a)}</p>
        <Notes a={a} />
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {typeof a.us_share === 'number' && (
        <p className="text-[13px]">About {Math.round((1 - a.us_share) * 100)}% of your farm's outline lies outside the United States. These maps show nothing there, so only the US part is counted below.</p>
      )}
      <BuildingsPart p={a.buildings} working={a.working} />
      <PondsPart p={a.ponds} working={a.working} />
      <Notes a={a} />
    </div>
  );
}

function PartNote({ p, what, working }: { p: PartOf<unknown> | undefined; what: string; working: boolean }) {
  if (!p || p.status === 'pending') return <p className={muted}>{working ? `Looking up ${what}. This takes a minute or two.` : `We haven't looked up ${what} yet. Check back shortly.`}</p>;
  if (p.status === 'failed') return <p className={muted}>We couldn't reach the map for {what}. We try again within the hour.</p>;
  if (p.status === 'not_loaded') return <NotLoadedNote p={p} />;
  if (p.status === 'none') {
    if (p.why === 'too_many') return <p className={muted}>The map shows more {what} in the area around your farm than we read at once, so we list none rather than part of them. Nothing is counted.</p>;
    if (p.why === 'too_large') return <p className={muted}>Your farm's outline is larger than {num(p.max_acres ?? 0)} acres, which is more than we ask the USGS water map about at once, so no {what} are listed. Nothing is counted for them.</p>;
    return <p className={muted}>We couldn't list {what} for your farm.</p>;
  }
  return null;
}

// A state the farm lies in has no FEMA file loaded yet. With other states loaded, their part
// is not counted on its own: a count for part of the farm would read as the whole.
function NotLoadedNote({ p }: { p: { missing: State[]; loaded: State[] } }) {
  const missing = and(p.missing.map((s) => s.name));
  const loaded = and(p.loaded.map((s) => s.name));
  const files = p.missing.length === 1 ? `${missing}'s file is` : 'those files are';
  return (
    <p className={muted}>
      {p.loaded.length
        ? `Your farm lies partly in ${missing}, and building outlines for ${missing} aren't available yet. We don't count the ${loaded} part on its own, because a count for only part of your farm would look like the whole.`
        : `Building outlines for ${missing} aren't available yet, so no buildings are counted for your farm.`}
      {` They will appear here on their own once ${files} loaded.`}
    </p>
  );
}

function KeptNote({ p }: { p: Kept & { status: 'ok' | 'old' } }) {
  return (
    <>
      {p.status === 'old' && <p role="alert" className="text-[13px] text-[var(--risk-high)]">This was read from the map on {day(p.at)} and we couldn't read it again since. It may be out of date.</p>}
      {p.status === 'ok' && p.retrying && <p className={small}>Our last try to read the map failed, so this is from {day(p.at)}. We try again within the hour.</p>}
    </>
  );
}

function BuildingsPart({ p, working }: { p: Answer['buildings']; working: boolean }) {
  const [all, setAll] = React.useState(false);
  if (!p || (p.status !== 'ok' && p.status !== 'old')) {
    return <section><h3 className="text-[14px] font-semibold">Buildings</h3><PartNote p={p} what="buildings" working={working} /></section>;
  }
  const shown = all ? p.largest : p.largest.slice(0, FIRST);
  const imaged = p.imaged_from && p.imaged_to
    ? (p.imaged_from === p.imaged_to ? `from images taken ${day(p.imaged_from)}` : `from images taken between ${day(p.imaged_from)} and ${day(p.imaged_to)}`)
    : null;
  return (
    <section className="space-y-2">
      <h3 className="text-[14px] font-semibold">Buildings</h3>
      <KeptNote p={p} />
      {p.count === 0 ? (
        <p className="text-[13px]">FEMA's map shows no buildings over 450 sq ft inside your farm's outline. Smaller buildings, and ones built after the map was drawn, would not show.</p>
      ) : (
        <>
          <p className="text-[13px]">
            FEMA's map shows <span className="font-semibold tabular-nums">{num(p.count)}</span> building{p.count === 1 ? '' : 's'} inside your farm's outline
            {p.total_sqft !== null && <>, with <span className="tabular-nums">{num(p.total_sqft)}</span> sq ft of roof footprint{p.unsized ? ` not counting ${num(p.unsized)} without a size` : ''}</>}.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px] tabular-nums">
              <caption className="sr-only">Buildings by use</caption>
              <thead><tr className={`text-left ${small}`}>
                <th scope="col" className="pb-1.5 pr-3 font-medium">Use, as the map gives it</th>
                <th scope="col" className="pb-1.5 pr-3 text-right font-medium">Buildings</th>
                <th scope="col" className="pb-1.5 text-right font-medium">Footprint</th>
              </tr></thead>
              <tbody>
                {p.by_kind.map((k) => (
                  <tr key={k.kind ?? '-'} className="border-t border-[var(--border)]">
                    <th scope="row" className="py-1.5 pr-3 text-left font-normal">{kindName(k.kind)}</th>
                    <td className="py-1.5 pr-3 text-right">{num(k.count)}</td>
                    <td className="py-1.5 text-right">{k.sqft === null ? 'Size not given' : `${num(k.sqft)} sq ft${k.unsized ? ` + ${num(k.unsized)} not sized` : ''}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="text-[13px]">
            <summary className="cursor-pointer text-[var(--fg-muted)]">Each building, largest first</summary>
            <ul className="mt-2">
              {shown.map((b, i) => (
                <li key={i} className="flex gap-3 border-t border-[var(--border)] py-1.5">
                  <span className="w-24 shrink-0 text-right tabular-nums">{b.sqft === null ? 'Size not given' : `${num(b.sqft)} sq ft`}</span>
                  <span className="min-w-0">{b.use && b.use !== b.kind && b.use !== 'Unclassified' ? `${kindName(b.kind)}: ${b.use}` : kindName(b.kind)}</span>
                </li>
              ))}
            </ul>
            {p.largest.length > FIRST && (
              <Button size="sm" variant="outline" className="mt-2" onClick={() => setAll(!all)} aria-expanded={all}>
                {all ? `Show the ${FIRST} largest` : `Show all ${p.largest.length} listed`}
              </Button>
            )}
            {p.count > p.largest.length && <p className={`mt-1 ${small}`}>The {num(p.largest.length)} largest are listed; all {num(p.count)} are counted above.</p>}
          </details>
        </>
      )}
      {p.unplaced > 0 && <p className={small}>The map sent {num(p.unplaced)} building{p.unplaced === 1 ? '' : 's'} near your farm without a position, so we couldn't tell whether they are yours. They are not counted.</p>}
      <p className={small}>
        Sizes are FEMA's footprint areas, not floor space. The use comes from FEMA and can be wrong or missing.
        {imaged && ` Drawn ${imaged}.`} Read from the map {day(p.at)}.
      </p>
    </section>
  );
}

function PondsPart({ p, working }: { p: Answer['ponds']; working: boolean }) {
  if (!p || (p.status !== 'ok' && p.status !== 'old')) {
    return <section><h3 className="text-[14px] font-semibold">Ponds</h3><PartNote p={p} what="ponds" working={working} /></section>;
  }
  return (
    <section className="space-y-2">
      <h3 className="text-[14px] font-semibold">Ponds</h3>
      <KeptNote p={p} />
      {p.count === 0 ? (
        <p className="text-[13px]">The USGS water map shows no ponds or lakes inside your farm's outline. Small or new ponds may not be on it.</p>
      ) : (
        <>
          <p className="text-[13px]">
            The USGS water map shows <span className="font-semibold tabular-nums">{num(p.count)}</span> pond{p.count === 1 ? '' : 's'} or lake{p.count === 1 ? '' : 's'} inside your farm's outline,
            covering <span className="tabular-nums">{acres(p.acres_inside)}</span> of it.
          </p>
          <ul>
            {p.largest.map((x, i) => (
              <li key={i} className="flex gap-3 border-t border-[var(--border)] py-1.5 text-[13px]">
                <span className="w-24 shrink-0 text-right tabular-nums">{acres(x.acres_inside)}</span>
                <span className="min-w-0">
                  <span className="block">{x.name ?? 'Unnamed pond'}</span>
                  {(x.crosses_edge || x.mapped) && (
                    <span className={`block ${small} tabular-nums`}>
                      {[x.crosses_edge && x.acres !== null && `crosses your boundary; ${acres(x.acres)} in all`, x.mapped && `mapped ${day(x.mapped)}`].filter(Boolean).join(', ')}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {p.count > p.largest.length && <p className={small}>The {num(p.largest.length)} largest are listed; all {num(p.count)} are counted above.</p>}
        </>
      )}
      {(p.unreadable ?? 0) > 0 && <p className={small}>The map sent {num(p.unreadable ?? 0)} pond{p.unreadable === 1 ? '' : 's'} near your farm with an outline we couldn't read, so we couldn't tell whether they are yours. They are not counted.</p>}
      <p className={small}>Acres are measured by us from the USGS outline, for the part inside your farm. Water levels change; the map shows where USGS drew the water, not how full it is now. Read from the map {day(p.at)}.</p>
    </section>
  );
}

function Notes({ a }: { a: Answer }) {
  return (
    <div className="space-y-2 border-t border-[var(--border)] pt-3">
      <h3 className="text-[13px] font-semibold">What this does not show</h3>
      <ul className={`list-disc space-y-1 pl-5 ${small}`}>
        {a.missing.map((m) => <li key={m.what}>{m.why}</li>)}
      </ul>
      <p className={small}>
        United States only. Sources:{' '}
        {a.sources.map((s, i) => (
          <React.Fragment key={s.part}>
            {i > 0 && '; '}
            <a className="underline underline-offset-2" href={s.url} target="_blank" rel="noreferrer">{s.name}</a>{' '}
            ({s.licence_url ? <a className="underline underline-offset-2" href={s.licence_url} target="_blank" rel="noreferrer">{s.licence}</a> : s.licence})
          </React.Fragment>
        ))}. Filtered to your farm's outline, counted and summarized by Report.Farm. Neither FEMA, USGS nor NOAA endorses Report.Farm.
      </p>
    </div>
  );
}
