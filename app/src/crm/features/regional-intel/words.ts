// Regional trends: what the screens say. Pure: no React, no fetching.
// Server: api/v1/farm/features/regional-intel. Notes: docs/features/regional-intel.md.

export type Metric = 'greenness' | 'event_coverage' | 'probe_response' | 'water_in';

export interface Rule { min_farms: number; min_customers: number; max_top_share: number; months: number; bands: string[] }
export interface Agreement { version: string; draft: boolean; title: string; paragraphs: string[] }
export interface Change { version: string; given_at: string; given_by: string | null; revoked_at: string | null; revoked_by: string | null }
export interface Add { month: string; crop: string; crop_name: string; stage: string; stage_name: string | null; metric: Metric; value: number; acres: number; zones: number; support: number }
export interface Share {
  state: 'given' | 'outdated' | 'not_given';
  current_version: string;
  live: { version: string; given_at: string; given_by: string | null } | null;
  history: Change[];
  data_agreement: boolean;
  adds: Add[];
  agreement_text: Agreement;
  rule: Rule;
}
export interface Area { id: string; name: string; kind: 'county' | 'district' | 'cooperative'; acres: number; created_at: string }
export interface Areas { areas: Area[]; rule: Rule }
export interface Month { month: string; farms: string; low: number | null; middle: number | null; high: number | null }
export interface Group { metric: Metric; crop: string; crop_name: string; stage: string; stage_name: string | null; months: Month[] }
export interface Trends { area: Area; groups: Group[]; rule: Rule; wording_draft: boolean }

export const METRICS: Metric[] = ['greenness', 'event_coverage', 'probe_response', 'water_in'];

/** The name of each measure, and one line on how it is made. */
export const METRIC_WORDS: Record<Metric, { name: string; about: string }> = {
  greenness: { name: 'Greenness', about: 'How green the crop looked in clear satellite pictures (NDVI, from 0 to 1). Each farm counts once: the middle of its zones\' middle readings.' },
  event_coverage: { name: 'Waterings the probes could check', about: 'Of each farm\'s waterings, the share that soil probes could judge: no rain, no other watering in the same period, and three probes at one depth.' },
  probe_response: { name: 'Waterings with a probe response', about: 'Of the waterings the probes could check, the share where the soil got wetter: at least 2 of 3 probes at a depth rose. A provisional rule.' },
  water_in: { name: 'Water applied', about: 'Inches of water the meters delivered, spread over the wetted area each grower checked. Only zones with a checked wetted area.' },
};

export const AREA_KIND: Record<Area['kind'], string> = { county: 'County', district: 'Irrigation district', cooperative: 'Cooperative' };

const isMetric = (m: string): m is Metric => (METRICS as string[]).includes(m);

/** A value in the measure's own unit, or "—" when there is none. */
export function value(metric: Metric, v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  if (metric === 'greenness') return v.toFixed(2);
  if (metric === 'water_in') return `${v.toFixed(1)} in`;
  return `${Math.round(v * 100)}%`;
}

/** "0.58 to 0.70": the middle half of farms. */
export function spread(metric: Metric, low: number | null, high: number | null): string {
  if (low === null || high === null) return '—';
  return `${value(metric, low)} to ${value(metric, high)}`;
}

/** "Dec 2026" from 'YYYY-MM-01'. */
export function monthName(day: string): string {
  const d = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return day;
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** "Dec 18" this year, "Dec 18, 2025" otherwise. */
export function dayName(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const thisYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString('en-US', thisYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

export const who = (name: string | null) => name ?? 'someone no longer in this account';

export const STATE_WORDS: Record<Share['state'], string> = {
  given: 'Yes. This farm\'s numbers are added to regional trends, as described below.',
  outdated: 'Yes, to an older version of the words. Nothing is added until an owner says yes to the new words.',
  not_given: 'No. Nothing from this farm is added to regional trends.',
};

/** The rule in one sentence, from the numbers the server uses. */
export function ruleWords(r: Rule): string {
  const half = r.max_top_share === 0.5 ? 'half' : `${Math.round(r.max_top_share * 100)}%`;
  return `A group is shown only when it has at least ${r.min_farms} farms from at least ${r.min_customers} different customers, and no one customer has more than ${half} of its farms or acres. Smaller groups are not listed at all.`;
}

/** One line on what a farm adds: "Corn for grain, Full cover: greenness 0.62 (Dec 2026)". */
export function addLine(a: Add): string {
  const m = isMetric(a.metric) ? a.metric : null;
  if (!m) return '';
  return `${a.crop_name}${a.stage_name ? `, ${a.stage_name.toLowerCase()}` : ''}: ${METRIC_WORDS[m].name.toLowerCase()} ${value(m, a.value)} (${monthName(a.month)})`;
}

/** What went wrong, in words, from the server's error code. */
export function errorWords(code: string): string {
  if (code === 'not_the_current_version') return 'The words changed while this page was open. Reload the page, read them again, then say yes.';
  if (code === 'owner_must_agree') return 'Only an owner of the account can say yes, signed in as themselves.';
  if (code === 'whole_account_only') return 'Regional trends are shown to people who see every farm in your account.';
  return "That didn't save. Reload the page and try again.";
}

/** Groups of one measure, in the server's order. */
export const ofMetric = (groups: Group[], m: Metric) => groups.filter((g) => g.metric === m);
