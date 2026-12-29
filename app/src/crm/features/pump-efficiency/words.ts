// Pump efficiency: what the server sends, how numbers are shown (US units), and the words
// for every reason something is not shown or not saved. The server keeps m³ and kWh; this
// page shows acre-feet, gallons, kWh per acre-foot and dollars.
import { ApiError } from '@crm/lib/api';

export interface Part { state: 'shown' | 'unavailable'; reason?: string; detail?: string; note?: string; observation?: string; inference?: string | null; alternatives?: string[]; nextCheck?: string | null; observedAt?: string | null; provisional?: boolean }
export interface Totals extends Part {
  periods?: number; kwh?: number | null; at_least_kwh?: number | null; m3?: number | null; at_least_m3?: number | null;
  kwh_flowing?: number | null; kwh_idle?: number | null; kwh_per_m3?: number | null; unknown_energy?: number; unknown_water?: number;
  water_without_power?: { periods: number; m3: number };
}
export interface CostLine { label: string; price_text: string; price: number; effective_from: string; kwh: number; cost: number }
export interface Cost extends Part {
  low?: number; high?: number; exact?: boolean; lines?: CostLine[]; at_least?: number | null; first_day?: string;
  crossing?: { kwh: number; low: number; high: number; periods: number; prices: { label: string; price_text: string }[] } | null;
  per_m3_low?: number | null; per_m3_high?: number | null;
}
export interface Trend extends Part {
  flagged?: boolean; direction?: 'rose' | 'fell' | 'steady'; rise?: number; reset_day?: string;
  window?: { recent_from: string; recent_to: string; baseline_from: string; baseline_to: string };
  support?: { compared_periods: number; compared_days: number; baseline_periods: number; baseline_days: number; recent_periods: number; baseline_restarted_after_reset: string | null; thresholds: { rise: number; flow_within: number; min_recent_periods: number; min_recent_days: number; min_baseline_periods: number; min_baseline_days: number } };
}
export interface Week { from: string; to: string; periods: number; kwh: number | null; m3: number | null; kwh_per_m3: number | null; at_least_kwh: number | null; at_least_m3: number | null; cost: { low: number; high: number; exact: boolean } | null; cost_detail: string | null }
export interface Band { name: string | null; days: 'every_day' | 'weekdays' | 'weekends'; from: string; to: string; price_per_kwh: string; label: string }
export interface Tariff { id: string; effective_from: string; price_per_kwh: string; currency: string; source: string; bands: Band[]; entered_at: string }
export interface Setting { id: string; from_at: string; from_local: string | null; valve: string; head_m: number | null; head_ft: number | null }
export interface Pump extends Part {
  id: string; name: string; energy_meter?: string; water_meters?: string[]; origins?: string[];
  links?: { energy_meter: { label: string; found: boolean }; water_meters: { label: string; found: boolean; zone_name: string | null }[] };
  settings?: Setting[]; tariffs?: Tariff[];
  totals?: Totals; cost?: Cost; weeks?: Week[]; trend?: Trend;
}
export interface Meter { label: string; mode: 'total' | 'interval'; zone_name: string | null; origin: string; pump: string | null }
export interface Page {
  consent: boolean; reason?: string; period: { from: string; to: string }; timezone: string;
  meters: { energy: Meter[]; water: Meter[] }; pumps: Pump[];
  settings: { recentDays: number; baselineDays: number; riseFlag: number; flowMatch: number; alignToleranceMin: number };
}

export const M3_PER_AF = 1233.48183754752;
export const GAL_PER_M3 = 264.172052358148;
const n = (v: number, d = 0) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
export const acreFeet = (m3: number) => `${n(m3 / M3_PER_AF, 2)} acre-feet`;
export const gallons = (m3: number) => `${n(m3 * GAL_PER_M3)} gallons`;
export const kwh = (v: number) => `${n(v, v < 100 ? 1 : 0)} kWh`;
export const perAf = (kwhPerM3: number) => `${n(kwhPerM3 * M3_PER_AF)} kWh per acre-foot`;
export const money = (v: number) => `$${n(v, 2)}`;
export const moneyRange = (lo: number, hi: number) => (Math.abs(hi - lo) < 0.005 ? money(lo) : `${money(lo)} to ${money(hi)}`);
export const price = (text: string) => `$${text} per kWh`;
export const shortDay = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const longDay = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
export const ORIGIN: Record<string, string> = { public_reference: 'Public research data, shown as an example.', simulated: 'Simulated example, not a real farm.' };

// Why a part is not shown, in words that say what to do next.
export function why(p: Part): string {
  const d = p.detail ?? '';
  const words: Record<string, string> = {
    energy_meter_missing: 'The electricity meter linked to this pump is not among this farm\'s records any more. Bring its file in again, or link another meter.',
    water_meter_missing: 'A water meter linked to this pump is not among this farm\'s records any more. Bring its file in again, or link another meter.',
    meters_not_aligned: 'The electricity and water meters never read within a few minutes of each other, so their readings cannot be matched. Export both at the same times, for example every hour on the hour.',
    no_matched_readings: 'No times in these days when both meters read.',
    no_tariff: 'Enter this pump\'s tariff to see what the electricity cost.',
    tariff_gap: `Your tariff starts after some of these days${(p as Cost).first_day ? ` (from ${shortDay((p as Cost).first_day!)})` : ''}. Enter the price in force then to see the cost.`,
    energy_unknown: `Not known, because part of the electricity record could not be read.${(p as Cost).at_least != null ? ` What could be read cost at least ${money((p as Cost).at_least!)}.` : ''}`,
    farm_timezone_invalid: 'This farm\'s time zone is not set correctly, so its days and clock times cannot be worked out.',
    meter_reset_recent: `A meter went down on ${(p as Trend).reset_day ? shortDay((p as Trend).reset_day!) : 'a recent day'} (a reset, a rollover or a new meter), so the latest days are not compared with earlier ones.`,
    no_recent_pumping: 'No steady pumping in the latest days shown, so there is nothing to compare.',
    not_enough_comparable: notEnough(p as Trend),
  };
  if (Object.hasOwn(words, d)) return words[d];
  if (p.reason === 'no_consent') return 'This farm has not given its data agreement.';
  if (p.reason === 'too_many_readings') return p.note ?? 'Too many readings to work through at once. Choose fewer days.';
  if (p.reason === 'no_data') return 'No usable reading in these days.';
  if (p.reason === 'no_instrument') return 'No meter records for this pump yet.';
  return 'Not available.';
}

function notEnough(t: Trend): string {
  const s = t.support;
  if (!s) return 'Not enough steady pumping at a similar flow and the same valve setting to compare yet.';
  const th = s.thresholds;
  return `Not enough steady pumping at a similar flow and the same valve setting to compare yet: ${s.compared_periods} recent reading period${s.compared_periods === 1 ? '' : 's'} over ${s.compared_days} day${s.compared_days === 1 ? '' : 's'} had enough earlier ones to compare with. It needs at least ${th.min_recent_periods} over ${th.min_recent_days} days, each with ${th.min_baseline_periods} earlier ones over ${th.min_baseline_days} days.`;
}

// Why a change was refused.
const REFUSED: Record<string, string> = {
  name_taken: 'Another pump on this farm has that name.',
  meter_in_another_pump: 'That meter is already linked to another pump. A meter counts towards one pump only.',
  unknown_meter: 'That meter is not among this farm\'s records.',
  not_an_electricity_meter: 'Choose an electricity meter for the electricity.',
  not_a_water_meter: 'Choose water meters for the water.',
  invalid_name: 'Give the pump a name of up to 60 characters.',
  invalid_energy_meter: 'Choose the pump\'s electricity meter.',
  invalid_water_meters: 'Choose one to eight water meters.',
  nothing_to_change: 'Nothing was changed.',
  too_many_pumps: 'This farm has as many pumps as it can hold.',
  no_consent: 'This farm has not given its data agreement, so its meters cannot be linked.',
  invalid_effective_from: 'Give the first day this price applies, at most a year ahead.',
  invalid_price_per_kwh: 'Give the price per kWh in dollars: more than 0, at most 10, with up to 6 decimals.',
  invalid_band_price: 'Each time band needs a price per kWh in dollars, with up to 6 decimals.',
  invalid_band_time: 'Time bands start and end on the quarter hour.',
  band_must_end_after_start: 'A time band must end after it starts. For one that runs past midnight, enter two bands.',
  bands_overlap: 'Two time bands cover the same hours.',
  invalid_band_days: 'Choose the days for each time band.', invalid_band_name: 'A band name can be up to 40 characters.',
  invalid_bands: 'Check the time bands.', too_many_bands: 'Up to 12 time bands.',
  invalid_source: 'Say in a few words where the price comes from, for example "June bill".',
  too_many_tariffs: 'This pump has as many tariffs as it can hold. Remove an old one first.',
  invalid_from: 'Give the date and time the valve was set.',
  time_does_not_exist: 'That clock time was skipped when the clocks went forward.',
  time_ambiguous: 'That clock time happened twice when the clocks went back. Choose another minute.',
  time_in_future: 'That time is in the future.', time_too_old: 'That time is before 2000.',
  invalid_valve: 'Describe the valve setting in up to 60 characters.',
  invalid_head: 'Give the head in feet, more than zero.', too_many_settings: 'This pump has as many valve settings as it can hold.',
  farm_timezone_invalid: 'This farm\'s time zone is not set correctly.',
  feature_not_available: 'This is paused, so nothing can be changed.',
};
export const refused = (e: unknown, fallback: string) => {
  const code = e instanceof ApiError ? e.message : '';
  if (Object.hasOwn(REFUSED, code)) return REFUSED[code];
  if (e instanceof ApiError && e.status === 404) return 'That is no longer here. Reload the page.';
  return fallback;
};
