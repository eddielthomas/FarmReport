// The season review: how the season went in each zone, from the greenness readings that
// count, with the season's alerts and, where stored, its rain and degree days. The same
// page for the customer, for paper, and for someone who opened a shared link. Everything
// shown was stored when the report was made (api/v1/farm/features/report-season);
// nothing is worked out here.
import type * as React from 'react';
import { Season, type Reading } from '@crm/components/farm/CropHealthPanel';
import { ReportDoc, ReportSection, reportDay } from '@crm/components/farm/ReportDoc';
import type { FeatureUi, StoredReport } from '../registry';
import MakeSeasonReview from './MakeSeasonReview';

interface Pass { date: string; value: number }
type Turn = { date: string; after: string } | { none: 'before_peak' | 'after_peak' | 'small' } | null;
interface Drop { date: string; from: Pass; to: number; lowest: number; back: string | null; days: number; open: boolean; after_peak: boolean; last_pass?: boolean }
interface Zone {
  name: string; acres: number | null; passes: number; held: number;
  gap: { days: number; from: string; to: string };
  peak: Pass | null; rose: Turn; fell: Turn; drops: Drop[];
  series: { date: string; value: number; status: Reading['status'] }[];
}
interface Alert { kind: 'crop' | 'weather'; title: string; zone: string | null; raised: string; closed: string | null; outcome: string }
type Weather = { included: true; crop: string; rain_in: number; usual_rain_in: number | null; gdd: number; usual_gdd: number | null; years: number; days: number; missing_days: number }
  | { included: false; why: string };
interface Body {
  farm: { name: string; crops: string[]; acres: number | null };
  season: { start: string; end: string; days: number; ended: boolean; made_through: string; default: boolean; basis: string | null };
  highlights: string[]; zones: Zone[];
  alerts: { kinds: ('crop' | 'weather')[]; list: Alert[]; more: number } | null;
  weather: Weather; method: string[]; missing: string[]; sources: string[];
}

const n = (v: number) => v.toFixed(2);
const NOTE: Record<Reading['status'], string> = {
  ok: 'counted', unconfirmed: 'not counted: a sharp drop no second clear pass confirmed', rejected: 'not counted: likely haze',
};

function turn(t: Turn, way: 'rose' | 'fell') {
  if (!t) return null;
  if ('date' in t) return <>By {reportDay(t.date)}. The pass before, on {reportDay(t.after)}, was not yet halfway {way === 'rose' ? 'up' : 'down'}.</>;
  if (t.none === 'before_peak') return 'Already at its highest on the first clear pass of the season.';
  if (t.none === 'after_peak') return 'Still at its highest on the last clear pass of the season.';
  return `No clear ${way === 'rose' ? 'rise' : 'fall'}: greenness moved less than 0.15 ${way === 'rose' ? 'before' : 'after'} the peak.`;
}

function dropLine(d: Drop) {
  const head = `${reportDay(d.date)}: down from ${n(d.from.value)} on ${reportDay(d.from.date)} to ${n(d.to)}`;
  const low = d.lowest < d.to ? `, lowest ${n(d.lowest)}` : '';
  if (!d.open) return `${head}${low}. Back by ${reportDay(d.back!)}, about ${d.days} days later.`;
  const ripe = d.after_peak ? ' This came after the peak; ripening and harvest look like this.' : '';
  // On the season's last pass there is nothing after it to say whether it came back.
  if (d.last_pass || d.days === 0) return `${head}${low}. This was the last clear pass of the season, so whether it came back is not known.${ripe}`;
  return `${head}${low}. Not back by the last clear pass of the season, ${d.days} days later.${ripe}`;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <tr className="border-t border-[var(--border)] align-top">
      <th scope="row" className="w-[8.5rem] py-1.5 pr-3 text-left font-medium">{label}</th>
      <td className="py-1.5 tabular-nums">{children}</td>
    </tr>
  );
}

function ZoneBlock({ z }: { z: Zone }) {
  const series: Reading[] = z.series.map((s) => ({ ...s, low: null, high: null, cloud_pct: null }));
  return (
    <section aria-label={z.name} className="mt-5 grid items-start gap-x-5 gap-y-2 break-inside-avoid border-t border-[var(--border-strong)] pt-4 sm:grid-cols-[1fr_300px] print:grid-cols-[1fr_300px]">
      <div className="min-w-0">
        <h3 className="font-semibold">{z.name}{z.acres !== null && <span className="text-[13px] font-normal text-[var(--fg-muted)]"> {z.acres.toLocaleString()} acres</span>}</h3>
        {z.peak ? (
          <>
            <p className="mt-1"><span className="font-[var(--font-display)] text-[28px] font-semibold tabular-nums">{n(z.peak.value)}</span> peak greenness, on {reportDay(z.peak.date)}.</p>
            <table className="mt-2 w-full text-[13px]">
              <tbody>
                <Row label="Rose">{turn(z.rose, 'rose')}</Row>
                <Row label="Fell">{turn(z.fell, 'fell')}</Row>
                <Row label="Sharp drops">
                  {z.drops.length ? <ul className="space-y-1">{z.drops.map((d) => <li key={d.date}>{dropLine(d)}</li>)}</ul> : 'None confirmed.'}
                </Row>
                <Row label="Clear passes">{z.passes}{z.held > 0 && <span className="text-[var(--fg-muted)]">, and {z.held} not counted</span>}</Row>
                <Row label="Longest gap">{z.gap.days} days without a clear pass, {reportDay(z.gap.from)} to {reportDay(z.gap.to)}</Row>
              </tbody>
            </table>
          </>
        ) : (
          <p className="mt-1">No clear satellite pass that counts this season, so there is nothing to review.{z.held > 0 ? ` ${z.held} ${z.held === 1 ? 'pass was' : 'passes were'} not counted.` : ''}</p>
        )}
      </div>
      {series.length > 0 && (
        <div className="min-w-0">
          {series.length > 1 && <Season readings={series} name={z.name} />}
          {/* The chart's description points at this table: every reading, in words. */}
          <details className="mt-1 text-[12px] text-[var(--fg-muted)]">
            <summary className="cursor-pointer">Every reading ({series.length})</summary>
            <table className="mt-1.5 w-full tabular-nums">
              <caption className="sr-only">Every greenness reading for {z.name} this season, newest first</caption>
              <thead><tr className="text-left"><th scope="col" className="pr-3 font-medium">Date</th><th scope="col" className="pr-3 font-medium">Greenness</th><th scope="col" className="font-medium">Taken as</th></tr></thead>
              <tbody>
                {[...z.series].reverse().map((s) => (
                  <tr key={s.date}><td className="pr-3">{reportDay(s.date)}</td><td className="pr-3">{n(s.value)}</td><td>{NOTE[s.status]}</td></tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      )}
    </section>
  );
}

function Alerts({ a }: { a: NonNullable<Body['alerts']> }) {
  if (!a.list.length) return <p>No {a.kinds.length === 1 ? (a.kinds[0] === 'crop' ? 'crop ' : 'weather ') : ''}alerts were raised on this farm this season.</p>;
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-[13px]">
          <caption className="sr-only">Alerts raised this season, oldest first</caption>
          <thead><tr className="text-left"><th scope="col" className="py-1 pr-3 font-medium">Raised</th><th scope="col" className="pr-3 font-medium">Alert</th><th scope="col" className="pr-3 font-medium">Zone</th><th scope="col" className="font-medium">How it ended</th></tr></thead>
          <tbody>
            {a.list.map((x, i) => (
              <tr key={i} className="break-inside-avoid border-t border-[var(--border)] align-top">
                <td className="py-1.5 pr-3 tabular-nums">{reportDay(x.raised)}</td>
                <td className="py-1.5 pr-3">{x.title}<span className="text-[var(--fg-muted)]"> ({x.kind})</span></td>
                <td className="py-1.5 pr-3">{x.zone ?? <span className="text-[var(--fg-muted)]">whole farm</span>}</td>
                <td className="py-1.5">{x.outcome}{x.closed && <span className="tabular-nums">, {reportDay(x.closed)}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {a.more > 0 && <p className="mt-2 text-[13px] text-[var(--fg-muted)]">And {a.more} more, not listed here.</p>}
    </>
  );
}

function WeatherPart({ w }: { w: Weather }) {
  if (!w.included) return <p>Weather is not included in this review: {w.why}.</p>;
  const usual = (v: number | null, fmt: (x: number) => string) => (v === null ? <span className="text-[var(--fg-muted)]">not enough earlier years</span> : fmt(v));
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[340px] text-[13px] tabular-nums">
          <caption className="sr-only">The season&rsquo;s rain and growing degree days, beside the usual</caption>
          <thead><tr className="text-left"><th scope="col" className="py-1 pr-3 font-medium"></th><th scope="col" className="pr-3 font-medium">This season</th><th scope="col" className="font-medium">Usual</th></tr></thead>
          <tbody>
            <tr className="border-t border-[var(--border)]"><th scope="row" className="py-1.5 pr-3 text-left font-medium">Rain</th><td className="pr-3">{w.rain_in.toFixed(1)} in</td><td>{usual(w.usual_rain_in, (v) => `${v.toFixed(1)} in`)}</td></tr>
            <tr className="border-t border-[var(--border)]"><th scope="row" className="py-1.5 pr-3 text-left font-medium">Growing degree days, {w.crop}</th><td className="pr-3">{w.gdd.toLocaleString('en-US')}</td><td>{usual(w.usual_gdd, (v) => v.toLocaleString('en-US'))}</td></tr>
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[12px] text-[var(--fg-muted)]">
        Usual is the same dates averaged over {w.years} earlier {w.years === 1 ? 'year' : 'years'}. Figures are for the area around the farm, about 35 miles across, not a gauge in your field.
        {w.missing_days > 0 && ` ${w.missing_days} ${w.missing_days === 1 ? 'day has' : 'days have'} no figures and ${w.missing_days === 1 ? 'is' : 'are'} left out of both.`}
      </p>
    </>
  );
}

function SeasonReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as Body;
  return (
    <ReportDoc
      r={r} heading={b.farm.name} kind="Season review"
      facts={[b.farm.acres !== null && `${b.farm.acres.toLocaleString()} acres`, b.farm.crops.length > 0 && b.farm.crops.join(', ')]}
      missing={b.missing} sources={b.sources}
    >
      <ReportSection title="In short">
        <p className="text-[13px] text-[var(--fg-muted)]">
          Season {reportDay(b.season.start, true)} to {reportDay(b.season.end, true)}, {b.season.days} days.{' '}
          {b.season.default ? `These are the usual dates, a default: ${b.season.basis}` : 'Dates chosen when the report was made.'}
          {!b.season.ended && ` The season had not ended; this covers it up to ${reportDay(b.season.made_through, true)}.`}
        </p>
        <ul className="mt-2 list-disc space-y-1.5 pl-5">{b.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
        <p className="mt-3 text-[13px] font-medium">This is a review of greenness, not a yield estimate.</p>
      </ReportSection>

      <ReportSection title="Zone by zone">
        {b.zones.map((z, i) => <ZoneBlock key={i} z={z} />)}
      </ReportSection>

      {b.alerts && <ReportSection title="Alerts this season"><Alerts a={b.alerts} /></ReportSection>}

      <ReportSection title="Weather this season"><WeatherPart w={b.weather} /></ReportSection>

      <ReportSection title="How to read this">
        <ul className="list-disc space-y-1 pl-5 text-[13px]">
          {b.method.map((m) => <li key={m}>{m}</li>)}
          <li>On each chart, filled dots are passes that count. Hollow dots are passes that do not. &ldquo;Every reading&rdquo; under each chart lists them all in words.</li>
        </ul>
      </ReportSection>
    </ReportDoc>
  );
}

const ui: FeatureUi = {
  name: 'report-season',
  reports: [{
    kind: 'season', label: 'Season review', scope: 'farm', capability: 'report.season',
    about: 'How the season went in each zone: peak greenness, when it rose and fell, sharp drops, clear passes and alerts. Not a yield estimate.',
    Report: SeasonReport,
    Make: MakeSeasonReview,
  }],
};
export default ui;
