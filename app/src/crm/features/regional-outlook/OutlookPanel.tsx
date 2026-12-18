// Drought and the month ahead for each sourcing region. The server does the adding up
// (api/v1/farm/features/regional-outlook); this only says it in words.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import {
  compareLine, countiesLine, day, headline, missingNote, month, oldMapNote, outsideNote, partial, pct,
  type Answer, type Drought, type DroughtClass, type Lean, type Outlook, type Region,
} from './words';

const CLASSES: [DroughtClass, string][] = [
  ['none', 'No drought or dryness'], ['d0', 'Abnormally dry (D0)'], ['d1', 'Moderate drought (D1)'],
  ['d2', 'Severe drought (D2)'], ['d3', 'Extreme drought (D3)'], ['d4', 'Exceptional drought (D4)'],
];
const WHY: Record<Exclude<Region['status'], 'ok'>, string> = {
  pending: 'We are looking this region up. Check back in a few minutes.',
  no_outline: "This region has no outline on the map yet, so we can't tell which counties it covers. Ask us to add one.",
  unsupported: 'Regional outlook covers the United States only for now. This region is outside it.',
  unavailable: "We couldn't look this region up. We keep trying.",
};
const FIRST = 5;

const small = 'text-[12px] text-[var(--fg-muted)]';
const warn = 'text-[13px] text-[var(--risk-high)]';

// Most drought first; regions we have no numbers for keep their order at the end.
const inDrought = (r: Region) => (r.drought && r.drought.status !== 'unavailable' ? r.drought.in_drought : -1);

export function OutlookPanel() {
  const [all, setAll] = React.useState(false);
  const q = useQuery({
    queryKey: ['farm', 'regional-outlook'], queryFn: () => apiGet<Answer>('/farm/regional-outlook'), staleTime: 10 * 60_000,
    // Regions still being looked up arrive a few at a time.
    refetchInterval: (query) => (query.state.data?.regions.some((r) => r.status === 'pending') ? 60_000 : false),
  });
  if (q.isLoading) return <EmptyNote>Getting your regions…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className={warn}>Couldn't load your regions. Reload the page to try again.</p>;
  const regions = [...q.data.regions].sort((a, b) => inDrought(b) - inDrought(a));
  if (!regions.length) return <EmptyNote>No sourcing regions are set up for your account yet. If you buy from supplier farms, ask us to add the regions you source from, and their drought and outlook will show here.</EmptyNote>;
  const shown = all ? regions : regions.slice(0, FIRST);
  return (
    <div className="space-y-4">
      <ul className="divide-y divide-[var(--border)]">
        {shown.map((r) => <li key={r.id} className="py-4 first:pt-0"><RegionBlock r={r} /></li>)}
      </ul>
      {regions.length > FIRST && (
        <Button size="sm" variant="outline" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? `Show the ${FIRST} with the most drought` : `Show all ${regions.length} regions`}
        </Button>
      )}
      {q.data.capped && <p className={small}>Only your first {regions.length} regions, by name, are shown here.</p>}
      <p className={`max-w-[80ch] ${small}`}>
        Drought is added up from weekly county numbers, by how much of each region lies in each county. It cannot see differences inside a county and says nothing about a single farm.
        The U.S. Drought Monitor is jointly produced by the National Drought Mitigation Center at the University of Nebraska-Lincoln, the U.S. Department of Agriculture,
        the National Oceanic and Atmospheric Administration and NASA. Data courtesy of NDMC, via{' '}
        <a className="underline underline-offset-2" href="https://droughtmonitor.unl.edu" target="_blank" rel="noreferrer">droughtmonitor.unl.edu</a>.
        The monthly outlook and county outlines are from NOAA's National Weather Service, which does not endorse Report.Farm.
      </p>
    </div>
  );
}

function RegionBlock({ r }: { r: Region }) {
  return (
    <article className="space-y-3">
      <h3 className="text-[14px] font-semibold text-[var(--fg)]">
        {r.name}{r.area && r.area !== r.name && <span className="font-normal text-[var(--fg-muted)]"> · {r.area}</span>}
      </h3>
      {r.status !== 'ok' ? <p className="text-[13px] text-[var(--fg-muted)]">{WHY[r.status]}</p> : (
        <>
          {r.drought && <DroughtPart d={r.drought} covered={r.covered} />}
          {r.outlook && <OutlookPart o={r.outlook} />}
          {r.counties && (
            <p className={small}>
              {countiesLine(r.counties)}
              {outsideNote(r.covered) && ` ${outsideNote(r.covered)}`}
            </p>
          )}
        </>
      )}
    </article>
  );
}

function DroughtPart({ d, covered }: { d: Drought; covered: number | null }) {
  if (d.status === 'unavailable') return <p className="text-[13px] text-[var(--fg-muted)]">We couldn't get drought numbers for this region. We keep trying.</p>;
  const missing = missingNote(d, covered);
  return (
    <section className="space-y-2">
      {d.status === 'old' && <p role="alert" className={warn}>{oldMapNote(d)}</p>}
      <p className="text-[13px] text-[var(--fg)]"><span className="font-medium">{headline(d, covered)}</span> {compareLine(d)}</p>
      {missing && <p className={warn}>{missing}</p>}
      <details className="text-[13px]">
        <summary className="cursor-pointer text-[var(--fg-muted)]">Every class{partial(d, covered) ? ', in the part we have numbers for' : ''}, drought map of {day(d.map_date)}</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full tabular-nums">
            <thead><tr className="text-left text-[12px] text-[var(--fg-muted)]">
              <th scope="col" className="pb-1.5 pr-3 font-medium">Class</th>
              <th scope="col" className="pb-1.5 pr-3 text-right font-medium">Now</th>
              {d.before && <th scope="col" className="pb-1.5 text-right font-medium">{day(d.before.map_date)}</th>}
            </tr></thead>
            <tbody>
              {CLASSES.map(([key, label]) => (
                <tr key={key} className="border-t border-[var(--border)]">
                  <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                    {label}
                    <span aria-hidden className="mt-1 block h-1 rounded-full bg-[var(--surface-sunken)]">
                      <span className="block h-1 rounded-full bg-[var(--border-strong)]" style={{ width: `${Math.min(100, d.shares[key])}%` }} />
                    </span>
                  </th>
                  <td className="pr-3 text-right align-top">{pct(d.shares[key])}</td>
                  {d.before && <td className="text-right align-top text-[var(--fg-muted)]">{pct(d.before.shares[key])}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

const TEMP: Record<Lean['lean'], string> = {
  above: 'leans warmer than normal', below: 'leans colder than normal', near: 'leans close to normal',
  equal: 'no lean: warmer, colder and normal are equally likely',
};
const RAIN: Record<Lean['lean'], string> = {
  above: 'leans wetter than normal', below: 'leans drier than normal', near: 'leans close to normal',
  equal: 'no lean: wetter, drier and normal are equally likely',
};
const leanText = (x: Lean | null, words: Record<Lean['lean'], string>) =>
  (x === null ? 'no outlook for this area' : `${words[x.lean]}${x.prob !== null ? ` (a ${x.prob}% chance or more)` : ''}`);

function OutlookPart({ o }: { o: Outlook }) {
  if (o.status === 'unsupported') return <p className="text-[13px] text-[var(--fg-muted)]">NOAA's monthly outlook does not cover this area.</p>;
  if (o.status === 'unavailable') return <p className="text-[13px] text-[var(--fg-muted)]">We couldn't get NOAA's outlook for the month ahead. We keep trying.</p>;
  if (o.status === 'old') return <p role="alert" className={warn}>The last outlook we have was for {month(o.month)}. We couldn't get a newer one.</p>;
  return (
    <section>
      <h4 className="text-[13px] font-medium text-[var(--fg)]">NOAA's outlook for {month(o.month)}</h4>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[13px]">
        <dt className="text-[var(--fg-muted)]">Temperature</dt><dd>{leanText(o.temp, TEMP)}</dd>
        <dt className="text-[var(--fg-muted)]">Rain and snow</dt><dd>{leanText(o.rain, RAIN)}</dd>
      </dl>
      <p className={`mt-1 ${small}`}>
        A forecast{o.issued ? `, issued ${day(o.issued)},` : ''} of which way the month leans at the centre of this region. It can be wrong, and it does not say by how much.
      </p>
    </section>
  );
}
