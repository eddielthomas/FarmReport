// Canal and grade watch: the shapes the server sends, and small words and formats.
// The server decides and words every reason (api/v1/farm/features/canal-watch); the screens only show it.
import { ApiError } from '@crm/lib/api';

export interface GroundAt { state: string; los_mm?: number; sigma_mm?: number; los_in?: number; sigma_in?: number; beyond?: boolean; observedAt?: string | null; origin?: string | null; reason?: string | null }
export interface Crossing { zone_id: string; zone_name: string; length_ft: number; ground?: GroundAt }
export interface Structure { id: string; section_id: string | null; name: string; kind: string; kind_words: string; station_ft: number | null; note: string | null }
export interface Family { state: string; observation: string }
export interface Verdict {
  state: 'ranked' | 'no_signal' | 'abstain' | 'unavailable'; families: string[];
  ground?: Family; survey?: Family; delivery?: Family; note?: string; reason?: string;
  observation?: string; inference?: string | null; alternatives?: string[]; observedAt?: string | null; ageDays?: number | null;
  support?: string | null; nextCheck?: string | null; provisional?: boolean;
}
export interface Plan { due_day: string | null; planned_on: string; surveyed_since: string | null }
export interface SectionBase {
  id: string; name: string; kind: string; kind_words: string; lining: string; lining_words: string; note: string | null;
  has_path: boolean; length_ft: number | null; path_from: 'studio' | 'pasted' | null; from_twin_name: string | null;
}
export interface Section extends SectionBase {
  zones: Crossing[]; structures: Structure[]; plan: Plan | null; records: { surveys: number; balances: number } | null;
  newest_survey: string | null; rank?: number; verdict: Verdict;
}
export interface Label { key: string; text: string; why: string }
export interface Page {
  label: Label; validated: false; caveat: string; consent: boolean; demo: boolean; ground: 'ok' | 'not_in_plan' | 'no_consent';
  ranked: number; no_signal: number; abstain_count: number; abstain: boolean; note: string;
  sections: Section[]; structures_off_section: Structure[];
}
export interface Survey {
  id: string; point_label: string; station_ft: number | null; measured: string; source: string; elevation_ft: number; accuracy_ft: number | null;
  datum: string; surveyed_on: string; method: string | null; origin: string;
}
export interface Balance {
  id: string; from_day: string; to_day: string; inflow_af: number; outflow_af: number; taken_out_af: number | null;
  in_accuracy_pct: number | null; out_accuracy_pct: number | null; taken_out_accuracy_pct: number | null; in_at: string | null; out_at: string | null;
  note: string | null; origin: string; state: 'loss_beyond' | 'gain_beyond' | 'within' | 'not_judged'; why: string | null;
  unexplained_af: number | null; band_af: number | null; share_of_inflow: number | null;
}
export interface Records {
  label: Label; consent: boolean; section: SectionBase & { zones: Crossing[] }; structures: Structure[];
  surveys: Survey[] | null; survey_count: number | null; balances: Balance[] | null; balance_count: number | null;
}

export const pageKey = (farmId: string) => ['farm', 'canal-watch', farmId];
export const recordsKey = (farmId: string, sectionId: string) => ['farm', 'canal-watch', farmId, 'section', sectionId];

export const field = 'mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] text-[var(--fg)]';
export const area = 'mt-1 block w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] p-2 font-mono text-[12px] text-[var(--fg)]';
export const labelCls = 'block text-[12px] text-[var(--fg)]';

const THIS_YEAR = new Date().getUTCFullYear();
export const day = (ymd: string) => {
  const d = new Date(`${ymd.slice(0, 10)}T00:00:00Z`);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getUTCFullYear() !== THIS_YEAR ? { year: 'numeric' } : {}), timeZone: 'UTC' });
};
export const ago = (d: number | null | undefined) => (d == null ? '' : d <= 0 ? ' (today)' : d === 1 ? ' (1 day ago)' : ` (${d} days ago)`);
export const length = (ft: number) => (ft < 5280 ? `${ft.toLocaleString('en-US')} ft` : `${(ft / 5280).toFixed(2)} mi`);
export const acreFeet = (x: number) => `${x.toLocaleString('en-US', { maximumFractionDigits: x >= 100 ? 0 : 1 })} acre-feet`;
export const feet = (x: number) => `${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ft`;
// From millimetres, rounded once, the same way the server words its findings.
export const signedIn = (mm: number) => { const x = mm / 25.4; return `${x > 0 ? '+' : ''}${x.toFixed(2)} in`; };
export const plainIn = (mm: number) => `${(mm / 25.4).toFixed(2)} in`;

export const ORIGIN: Record<string, string> = { public_reference: 'Public research example: not this farm\'s own record.', simulated: 'Simulated example: not a real farm.' };

export const STATUS: Record<Verdict['state'], string> = {
  ranked: 'Survey early (suggested)',
  no_signal: 'Nothing puts it ahead',
  abstain: 'Not enough to place it',
  unavailable: 'Not used without the data agreement',
};

export const SECTION_KINDS: [string, string][] = [['canal', 'Canal'], ['lateral', 'Lateral'], ['ditch', 'Ditch'], ['drain', 'Drain']];
export const LININGS: [string, string][] = [['unknown', 'Not recorded'], ['earth', 'Earth'], ['concrete', 'Concrete'], ['pipe', 'Pipe'], ['other', 'Other']];
export const STRUCTURE_KINDS: [string, string][] = [
  ['headgate', 'Headgate'], ['check', 'Check'], ['turnout', 'Turnout'], ['measuring_point', 'Measuring point'], ['culvert', 'Culvert'],
  ['drop', 'Drop'], ['siphon', 'Siphon'], ['bridge', 'Bridge'], ['other', 'Other'],
];
export const MEASURED: [string, string][] = [['bed', 'Bed (bottom)'], ['bank', 'Bank top'], ['water', 'Water surface'], ['structure', 'Structure']];
export const MEASURED_WORDS: Record<string, string> = Object.fromEntries(MEASURED);
export const SOURCES: [string, string][] = [['survey', 'A survey'], ['design', 'A design or as-built drawing']];

const REFUSED: Record<string, string> = {
  invalid_name: 'Give it a name, up to 80 characters.',
  name_taken: 'Something on this farm already has that name. Choose another.',
  invalid_kind: 'Choose what kind it is.',
  invalid_lining: 'Choose the lining.',
  invalid_note: 'Keep the note to 500 characters.',
  invalid_path: "That line couldn't be read. Paste a GeoJSON LineString with at least two different points, longitude first.",
  path_too_long: 'That line is longer than 200 km. Split it into sections.',
  path_or_twin: 'Give a pasted line or a Studio line, not both.',
  twin_not_found: "That Studio line isn't there any more, or the Studio isn't part of your plan.",
  not_a_line: 'That Studio object is not a line.',
  invalid_point: 'Give the point a name, up to 40 characters.',
  invalid_measured: 'Choose what was measured.',
  invalid_source: 'Say where the elevation comes from.',
  invalid_elevation: 'Give the elevation in feet.',
  invalid_accuracy: 'An accuracy is more than 0. Leave it empty if you do not know it.',
  invalid_datum: 'Give the datum or benchmark, up to 40 characters.',
  invalid_date: 'Give a real date that is not in the future.',
  invalid_station: 'Give the distance along the section in feet, 0 or more.',
  invalid_method: 'Keep how it was measured to 200 characters.',
  already_recorded: 'That is already recorded with different figures. Remove the old record first if it was wrong.',
  no_consent: "This farm hasn't given its data agreement, so records can't be added.",
  invalid_period: 'The period must end on or after it starts, be at most a year long, and not be in the future.',
  invalid_inflow: 'Give the water in, in acre-feet, 0 or more.',
  invalid_outflow: 'Give the water out, in acre-feet, 0 or more.',
  invalid_taken_out: 'Give the water taken out, in acre-feet, 0 or more, or leave it empty if it is not known.',
  structure_not_found: 'That structure is no longer there. Reload the page.',
  section_not_found: 'That section is no longer there. Reload the page.',
  invalid_due_day: 'Choose a day from today up to two years ahead.',
  nothing_to_change: 'Nothing was changed.',
  feature_not_available: 'This is paused, so nothing can be changed.',
  body_too_large: 'That is too large to send. Use fewer points.',
  at_most_200_sections: 'A farm can keep up to 200 sections.',
  at_most_1000_structures: 'A farm can keep up to 1,000 structures.',
  at_most_20000_elevations: 'A farm can keep up to 20,000 elevations.',
  at_most_5000_balances: 'A farm can keep up to 5,000 water balances.',
};
export const refusal = (e: unknown, fallback: string) =>
  (e instanceof ApiError && Object.hasOwn(REFUSED, e.message) ? REFUSED[e.message] : null) ?? fallback;

// An empty box is left out (missing, never zero); anything else is sent as a number.
export const numOrNone = (s: string) => (s.trim() === '' ? undefined : Number(s));
