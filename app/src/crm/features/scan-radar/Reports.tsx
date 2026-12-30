// The flood and all-weather change reports. The same page for the customer, for paper, and
// for someone who opened a shared link. Everything shown was stored when the report was
// made (api/v1/farm/features/scan-radar/rules.mjs); nothing is worked out here.
import { ReportDoc, ReportSection, reportDay } from '@crm/components/farm/ReportDoc';
import type { StoredReport } from '../registry';
import { NotQualified, pct } from './Qualified';

type Label = { level: 'not_qualified'; words: string; means: string } | null;
interface Farm { name: string; crops: string[]; acres: number | null }

interface WaterPass {
  date: string; share: number; low: number; high: number; sigma: number;
  acres: number | null; acres_low: number | null; acres_high: number | null;
  state: 'wet' | 'dry' | 'unclear'; mission: string | null; pass: string | null; tier: string; qualified: boolean; label: Label;
}
interface FloodZone { name: string; acres: number | null; passes: WaterPass[]; wet_passes: number; counted: number }
interface FloodBody { farm: Farm; highlights: string[]; zones: FloodZone[]; method: string[]; missing: string[]; sources: string[]; contract: string }

interface ChangePass {
  date: string; measurement: 'backscatter' | 'changed_share'; value: number; sigma: number; unit: string;
  reference_from: string | null; reference_to: string | null;
  state: 'changed' | 'steady' | 'unclear'; mission: string | null; pass: string | null; tier: string; qualified: boolean; label: Label;
}
interface Gap { from: string; to: string; days: number; clearFrom: boolean; clearTo: boolean; passes: ChangePass[] }
interface ChangeZone { name: string; acres: number | null; gaps: Gap[] }
interface ChangeBody { farm: Farm; highlights: string[]; zones: ChangeZone[]; method: string[]; missing: string[]; sources: string[]; contract: string; optical: boolean }

const ac = (v: number | null) => (v === null ? null : v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString());
const STATE: Record<WaterPass['state'] | ChangePass['state'], string> = {
  wet: 'Water seen', dry: 'No water seen', unclear: 'Unclear', changed: 'Changed', steady: 'Steady',
};
const facts = (f: Farm) => [f.acres !== null && `${f.acres.toLocaleString()} acres`, f.crops.length > 0 && f.crops.join(', ')];

function Standing({ p }: { p: { qualified: boolean; label: Label } }) {
  return p.label ? <NotQualified label={p.label} /> : <span>Qualified</span>;
}

function Highlights({ items, none }: { items: string[]; none: string }) {
  return items.length ? <ul className="list-disc space-y-1.5 pl-5">{items.map((h) => <li key={h}>{h}</li>)}</ul> : <p>{none}</p>;
}

function Method({ items, contract, unqualified }: { items: string[]; contract: string; unqualified: Label }) {
  return (
    <ul className="list-disc space-y-1 pl-5 text-[13px]">
      {items.map((m) => <li key={m}>{m}</li>)}
      {unqualified && <li>&ldquo;{unqualified.words}&rdquo;: {unqualified.means}</li>}
      <li>The data shape is {contract}, a draft still to be confirmed with the radar service.</li>
    </ul>
  );
}
const firstLabel = (labels: Label[]) => labels.find(Boolean) ?? null;

export function FloodReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as FloodBody;
  return (
    <ReportDoc r={r} heading={b.farm.name} kind="Flood and standing water" facts={facts(b.farm)} missing={b.missing} sources={b.sources}>
      <ReportSection title="In short">
        <Highlights items={b.highlights} none="No qualified radar pass in this period. Each zone is listed below." />
      </ReportSection>
      <ReportSection title="Zone by zone">
        {b.zones.map((z, i) => (
          <section key={i} aria-label={z.name} className="mt-5 break-inside-avoid border-t border-[var(--border-strong)] pt-4">
            <h3 className="font-semibold">{z.name}{z.acres !== null && <span className="text-[13px] font-normal text-[var(--fg-muted)]"> {ac(z.acres)} acres</span>}</h3>
            {!z.passes.length ? <p className="mt-1 text-[13px]">No radar pass in this period.</p> : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[520px] text-[13px] tabular-nums">
                  <caption className="sr-only">Standing water in {z.name} on each radar pass, oldest first</caption>
                  <thead><tr className="text-left">
                    <th scope="col" className="pr-3 font-medium">Date</th><th scope="col" className="pr-3 font-medium">Water</th>
                    <th scope="col" className="pr-3 font-medium">Likely range</th><th scope="col" className="pr-3 font-medium">Seen as</th><th scope="col" className="font-medium">Standing</th>
                  </tr></thead>
                  <tbody>
                    {z.passes.map((p) => (
                      <tr key={p.date} className="border-t border-[var(--border)] align-top">
                        <td className="py-1.5 pr-3">{reportDay(p.date)}</td>
                        <td className="py-1.5 pr-3">{pct(p.share)}{p.acres !== null && `, ${ac(p.acres)} acres`}</td>
                        <td className="py-1.5 pr-3">{pct(p.low)} to {pct(p.high)}{p.acres_low !== null && p.acres_high !== null && ` (${ac(p.acres_low)} to ${ac(p.acres_high)} acres)`}</td>
                        <td className="py-1.5 pr-3">{STATE[p.state]}</td>
                        <td className="py-1.5"><Standing p={p} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
      </ReportSection>
      <ReportSection title="How to read this">
        <Method items={b.method} contract={b.contract} unqualified={firstLabel(b.zones.flatMap((z) => z.passes.map((p) => p.label)))} />
      </ReportSection>
    </ReportDoc>
  );
}

function changeWords(p: ChangePass) {
  if (p.measurement === 'backscatter') {
    const dir = p.value === 0 ? 'Radar echo unchanged' : `Radar echo ${p.value > 0 ? 'up' : 'down'} ${Math.abs(p.value).toFixed(1)} dB`;
    return `${dir} (± ${p.sigma.toFixed(1)} dB)`;
  }
  return `${pct(p.value)} of the zone changed (± ${pct(p.sigma)})`;
}

export function AllWeatherReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as ChangeBody;
  return (
    <ReportDoc r={r} heading={b.farm.name} kind="All-weather change watch" facts={facts(b.farm)} missing={b.missing} sources={b.sources}>
      <ReportSection title="In short">
        <Highlights items={b.highlights} none="Nothing to show yet. Each zone is listed below." />
      </ReportSection>
      <ReportSection title="Cloudy gaps, zone by zone">
        <p className="text-[13px] text-[var(--fg-muted)]">
          {b.optical ? 'A gap runs between two clear crop-health passes, or from the start or to the end of the period.' : 'Without crop-health readings, the whole period is one gap.'}
        </p>
        {b.zones.map((z, i) => (
          <section key={i} aria-label={z.name} className="mt-5 break-inside-avoid border-t border-[var(--border-strong)] pt-4">
            <h3 className="font-semibold">{z.name}{z.acres !== null && <span className="text-[13px] font-normal text-[var(--fg-muted)]"> {ac(z.acres)} acres</span>}</h3>
            {!z.gaps.length && <p className="mt-1 text-[13px]">No cloudy gap longer than 10 days in this period.</p>}
            {z.gaps.map((g) => (
              <div key={g.from} className="mt-3 break-inside-avoid">
                <p className="text-[13px] font-medium">{reportDay(g.from)} to {reportDay(g.to)}: {g.days} days{b.optical ? ' with no clear crop-health pass' : ''}</p>
                {!g.passes.length ? <p className="mt-1 text-[13px] text-[var(--fg-muted)]">No radar pass inside this gap.</p> : (
                  <ul className="mt-1 space-y-1.5 text-[13px]">
                    {g.passes.map((p) => (
                      <li key={`${p.date}-${p.measurement}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <span className="tabular-nums">{reportDay(p.date)}: {changeWords(p)}{p.reference_from && `, against ${reportDay(p.reference_from)}${p.reference_to && p.reference_to !== p.reference_from ? ` to ${reportDay(p.reference_to)}` : ''}`}.</span>
                        <span className="font-medium">{STATE[p.state]}.</span>
                        <Standing p={p} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </section>
        ))}
      </ReportSection>
      <ReportSection title="How to read this">
        <Method items={b.method} contract={b.contract} unqualified={firstLabel(b.zones.flatMap((z) => z.gaps.flatMap((g) => g.passes.map((p) => p.label))))} />
      </ReportSection>
    </ReportDoc>
  );
}
