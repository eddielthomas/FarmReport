// The executive summary: one farm, and where it sits among the account's other farms that
// grow the same crop. The same page for the customer, for paper, and for someone who opened
// a shared link. Everything shown was stored when the report was made.
import { ReportDoc, ReportSection, reportDay } from '@crm/components/farm/ReportDoc';
import { Season, type Reading } from '@crm/components/farm/CropHealthPanel';
import type { StoredReport } from '@crm/features/registry';

interface AlertOut { title: string; summary: string | null; field: string | null; raised: string; closed: string | null; outcome: string | null }
interface Point { date: string; value: number }
interface Body {
  account: string;
  farm: { name: string; supplier: string | null; crops: string[]; acres: number | null };
  highlights: string[]; change: number | null;
  zones: { name: string; acres: number | null; trend: { first: Point | null; last: Point | null; change: number | null; passes: number; unconfirmed: boolean; series: Reading[] } | null }[];
  alerts: AlertOut[]; warnings: AlertOut[];
  portfolio: { crop: string; others: number; others_with_open_alerts: number | null; others_with_readings: number; words: string | null }[] | null;
  missing: string[]; sources: string[];
}

const moved = (c: number) => (c === 0 ? 'unchanged' : `${c > 0 ? 'up' : 'down'} ${Math.abs(c).toFixed(2)}`);

export function ExecutiveReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as Body;
  return (
    <ReportDoc r={r} heading={b.farm.name} kind="Executive summary" missing={b.missing} sources={b.sources}
      facts={[b.farm.acres !== null && `${b.farm.acres.toLocaleString()} acres`, b.farm.crops.length > 0 && b.farm.crops.join(', '), b.farm.supplier && `supplied by ${b.farm.supplier}`, `for ${b.account}`]}>
      <section className="mt-6">
        <h2 className="text-[18px] font-semibold">In short</h2>
        {b.highlights.length ? <ul className="mt-2 list-disc space-y-1.5 pl-5">{b.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
          : <p className="mt-2">Not enough satellite passes in this period to show a change. The details are below.</p>}
      </section>

      {b.zones.some((z) => z.trend) && (
        <ReportSection title="Greenness in each field">
          {b.zones.map((z) => z.trend && (
            <div key={z.name} className="mt-4 grid items-start gap-5 break-inside-avoid border-t border-[var(--border)] pt-3 first:mt-0 first:border-t-0 first:pt-0 sm:grid-cols-[1fr_300px] print:grid-cols-[1fr_300px]">
              <div>
                <h3 className="font-semibold">{z.name}{z.acres !== null && <span className="text-[13px] font-normal text-[var(--fg-muted)]"> {z.acres.toLocaleString()} acres</span>}</h3>
                {!z.trend.first || !z.trend.last ? <p className="text-[13px]">No clear satellite pass in this period.</p>
                  : z.trend.change === null ? <p className="text-[13px] tabular-nums">One clear pass: {z.trend.last.value.toFixed(2)} on {reportDay(z.trend.last.date)}. Two are needed to show a change.</p>
                  : <p className="text-[13px] tabular-nums">{z.trend.first.value.toFixed(2)} on {reportDay(z.trend.first.date)} to {z.trend.last.value.toFixed(2)} on {reportDay(z.trend.last.date)}, <span className="font-semibold">{moved(z.trend.change)}</span>.</p>}
                <p className="mt-1 text-[12px] text-[var(--fg-muted)]">{z.trend.passes} clear satellite {z.trend.passes === 1 ? 'pass' : 'passes'} in this period.
                  {z.trend.unconfirmed && ' The newest pass shows a sharp drop. It is not counted until a second clear pass agrees.'}</p>
              </div>
              {z.trend.series.length > 1 && <Season readings={z.trend.series} name={z.name} />}
            </div>
          ))}
        </ReportSection>
      )}

      {b.alerts.length > 0 && <ReportSection title="Open crop alerts"><Alerts list={b.alerts} /></ReportSection>}
      {b.warnings.length > 0 && <ReportSection title="Weather warnings in this period"><Alerts list={b.warnings} /></ReportSection>}

      {b.portfolio && b.portfolio.length > 0 && (
        <ReportSection title="Your other farms">
          <p className="text-[13px] text-[var(--fg-muted)]">The other farms in your account that grow the same crop. This compares change in greenness only. It is not a score.</p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-[13px] tabular-nums">
              <thead><tr className="text-left text-[var(--fg-muted)]">{['Crop', 'Other farms', 'With an open alert', 'Where this farm sits'].map((h) => <th key={h} scope="col" className="pb-1 pr-3 font-medium">{h}</th>)}</tr></thead>
              <tbody>{b.portfolio.map((p) => (
                <tr key={p.crop} className="break-inside-avoid border-t border-[var(--border)] align-top">
                  <th scope="row" className="py-1.5 pr-3 text-left font-medium">{p.crop}</th>
                  <td className="pr-3">{p.others.toLocaleString()}</td><td className="pr-3">{p.others_with_open_alerts === null ? 'Not in your plan' : p.others ? p.others_with_open_alerts.toLocaleString() : '–'}</td>
                  <td className="min-w-[220px]">{p.words ?? 'Not compared: greenness is not part of your plan.'}</td>
                </tr>))}</tbody>
            </table>
          </div>
        </ReportSection>
      )}
    </ReportDoc>
  );
}

const Alerts = ({ list }: { list: AlertOut[] }) => (
  <ul className="text-[13px]">{list.map((a, i) => (
    <li key={i} className="break-inside-avoid border-t border-[var(--border)] py-1.5 first:border-t-0"><span className="font-medium">{a.title}.</span>{a.field && ` ${a.field}.`} Raised {reportDay(a.raised)}{a.outcome ? `. ${a.outcome}, ${reportDay(a.closed!)}.` : ', still open.'}
      {a.summary && <span className="block text-[var(--fg-muted)]">{a.summary}</span>}</li>))}</ul>
);
