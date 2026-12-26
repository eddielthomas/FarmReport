// What the morning view's screens share: the shape the server sends, the words, and the
// lists themselves. Nothing is worked out here: the order, the window and the counts
// come from api/v1/farm/features/report-command.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';

export interface Line { farm: string; /** Only on the live view, never in a stored report. */ farm_id?: string }
export interface AlertLine extends Line { title: string; severity: string; status: string; opened: string }
export interface Warning { title: string; severity: string; start: string | null; end: string | null }
export type Age = 'over_week' | 'over_day' | 'under_day';
/** null: not checked (not in the plan, or no current forecast). Never shown as zero. */
export interface Counts { new_alerts: number | null; weather: number | null; open_alerts: number | null; failed_scans: number; no_recent_reading: number | null; no_zones: number }
export interface Command {
  account: string | null;
  as_of: string;
  /** The time zone every time is shown in, and whether it came from the farms or is UTC because none was set. */
  tz: string; tz_from: 'farms' | 'utc';
  /** That time zone in words, with how many farms it stands for. Missing in reports made before it was added. */
  zone_words?: string;
  /** 6:00 AM yesterday in that time zone, or the last scheduled report when that was earlier. */
  since: string;
  since_from?: 'morning' | 'last_report';
  farms: number;
  counts: Counts;
  /** More alerts than are read: alert counts are lower bounds. */
  alerts_capped?: boolean;
  new_alerts: AlertLine[];
  weather: (Line & { warnings: Warning[] })[];
  open_alerts: { age: Age; count: number; alerts: AlertLine[] }[];
  failed_scans: (Line & { scan: string; at: string })[];
  no_recent_reading: (Line & { newest: string | null; days: number | null })[];
  no_zones: Line[];
  highlights: string[]; missing: string[]; sources: string[]; method: string[];
}

// The key starts like the alert list's, so closing an alert there refreshes this too.
export const useCommand = () => useQuery({
  queryKey: ['farm', 'alerts', 'command'],
  queryFn: () => apiGet<Command | { empty: true }>('/farm/command'),
});

export const Failed = () => <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load this morning's view. Reload the page to try again.</p>;

/** "Dec 18, 7:42 PM", in the view's time zone. */
export function at(iso: string, tz: string) {
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  try { return new Date(iso).toLocaleString('en-US', { ...opts, timeZone: tz }); } catch { return new Date(iso).toLocaleString('en-US', { ...opts, timeZone: 'UTC' }); }
}
const days = (n: number) => (n === 1 ? '1 day' : `${n.toLocaleString('en-US')} days`);
function openFor(opened: string, asOf: string) {
  const h = Math.max(0, Math.floor((Date.parse(asOf) - Date.parse(opened)) / 3_600_000));
  return h < 24 ? (h <= 1 ? 'less than 2 hours' : `${h} hours`) : days(Math.floor(h / 24));
}
const SEVERITY: Record<string, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };
const STATUS: Record<string, string> = { open: 'not yet seen', ack: 'seen', resolved: 'closed since', suppressed: 'closed since' };
const word = (map: Record<string, string>, key: string) => (Object.hasOwn(map, key) ? map[key] : key);
export const AGE_WORDS: Record<Age, string> = { over_week: 'Open more than a week', over_day: 'Open one to seven days', under_day: 'Open less than a day' };

/** Where a farm's name goes. `href` is null when we cannot say which farm it is. */
export type FarmLink = (line: Line) => string | null;
export const liveLink: FarmLink = (l) => (l.farm_id ? `/operations.html?farm=${encodeURIComponent(l.farm_id)}` : null);

function Farm({ line, link }: { line: Line; link: FarmLink }) {
  const href = link(line);
  return href
    ? <a className="font-semibold underline underline-offset-2" href={href}>{line.farm}</a>
    : <span className="font-semibold">{line.farm}</span>;
}

/** A count in words: a dash when it was not checked. */
export const shown = (n: number | null | undefined, atLeast = false) => (n === null || n === undefined ? '—' : `${n.toLocaleString('en-US')}${atLeast ? '+' : ''}`);
export const NOT_CHECKED = 'Not checked. The notes below say why.';

/** One list of the view, in words, its lines already in order. count null: not checked. */
export interface Part { key: string; title: string; count: number | null; lines: React.ReactNode[]; groups?: { title: string; count: number; lines: React.ReactNode[] }[] }

export function partsOf(c: Command, link: FarmLink): Part[] {
  const row = (key: React.Key, line: Line, text: React.ReactNode) => (
    <li key={key} className="break-inside-avoid border-t border-[var(--border)] py-1.5 first:border-t-0"><Farm line={line} link={link} />: {text}</li>
  );
  const alert = (a: AlertLine, i: number, how: 'news' | 'waiting') => row(i, a, (
    <>{a.title}. <span className="text-[var(--fg-muted)] tabular-nums">{word(SEVERITY, a.severity)}, {how === 'news'
      ? `${word(STATUS, a.status)}, opened ${at(a.opened, c.tz)}`
      : `${word(STATUS, a.status)}, open ${openFor(a.opened, c.as_of)}`}.</span></>
  ));
  const span = (w: Warning) => (w.start && w.end ? `from ${at(w.start, c.tz)} to ${at(w.end, c.tz)}` : w.start ? `from ${at(w.start, c.tz)}` : 'times not given by the forecast');
  return [
    { key: 'new', title: `New crop and weather alerts since ${at(c.since, c.tz)}`, count: c.counts.new_alerts, lines: c.new_alerts.map((a, i) => alert(a, i, 'news')) },
    { key: 'weather', title: 'Weather warnings, next three days', count: c.counts.weather,
      lines: c.weather.map((f, i) => row(i, f, f.warnings.map((w, j) => (
        <span key={j}>{j > 0 && '; '}{w.title} <span className="text-[var(--fg-muted)] tabular-nums">({word(SEVERITY, w.severity)}, {span(w)})</span></span>))) )},
    { key: 'open', title: 'Crop alerts still open', count: c.counts.open_alerts, lines: [],
      groups: c.open_alerts.map((g) => ({ title: AGE_WORDS[g.age] ?? g.age, count: g.count, lines: g.alerts.map((a, i) => alert(a, i, 'waiting')) })) },
    { key: 'scans', title: 'Scans that failed in the last day', count: c.counts.failed_scans,
      lines: c.failed_scans.map((s, i) => row(i, s, <>{s.scan} failed at <span className="tabular-nums">{at(s.at, c.tz)}</span>.</>)) },
    { key: 'stale', title: 'No clear satellite reading in 21 days', count: c.counts.no_recent_reading,
      lines: c.no_recent_reading.map((f, i) => row(i, f, f.newest && f.days !== null
        ? <span className="tabular-nums">newest clear reading {at(f.newest, c.tz)}, {days(f.days)} ago.</span>
        : 'no clear reading yet.')) },
    { key: 'bare', title: 'Farms with no fields drawn', count: c.counts.no_zones,
      lines: c.no_zones.map((f, i) => row(i, f, 'no fields drawn yet, so nothing is measured. Draw them on the farm page.')) },
  ];
}

const COUNT_WORDS: [keyof Counts, string][] = [
  ['new_alerts', 'New crop or weather alerts'], ['weather', 'Weather warnings'], ['open_alerts', 'Crop alerts still open'],
  ['failed_scans', 'Failed scans'], ['no_recent_reading', 'No recent reading'], ['no_zones', 'No fields drawn'],
];
/** The counts at the top, each with its words. */
const ALERT_COUNTS = new Set<keyof Counts>(['new_alerts', 'weather', 'open_alerts']);
export function CountBoxes({ counts, atLeast = false }: { counts: Counts; atLeast?: boolean }) {
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {COUNT_WORDS.map(([k, label]) => (
        <li key={k} className="rounded-[var(--radius-md,8px)] border border-[var(--border)] bg-[var(--surface-sunken)] px-3 py-2">
          <p className="text-[20px] font-semibold tabular-nums leading-tight">{shown(counts[k], atLeast && ALERT_COUNTS.has(k))}</p>
          <p className="text-[12px] text-[var(--fg-muted)]">{label}{counts[k] === null && ', not checked'}</p>
        </li>
      ))}
    </ul>
  );
}

/** Where the times are from, in words. */
export const zoneWords = (c: Command) => (c.zone_words ? `Times are in ${c.zone_words}.` : c.tz_from === 'farms'
  ? `Times are in ${c.tz}, the time zone most of your farms use.`
  : 'Times are in UTC, because none of your farms has a time zone set.');
