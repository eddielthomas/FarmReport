// What GET /farm/farms/:farmId/pivot-coverage answers (api/v1/farm/features/pivot-coverage).
export type Origin = 'observed' | 'public_reference' | 'simulated';
export type PartState = 'flagged' | 'held' | 'judged' | 'too_few' | 'unseen';
export type ReviewState = 'waiting' | 'reviewed' | 'reviewed_earlier';
export type Outcome = 'found' | 'normal' | 'unknown';

export interface Review {
  id: string; decision: 'inspect' | 'set_aside'; decided_at: string; through_day: string;
  outcome: Outcome | null; outcome_at: string | null;
}
export interface PassEvidence { day: string; warm: boolean; pixels: number; excess_k: number; excess_f: number; uncertainty_k: number; bearing_deg: number | null }
export interface PartEvidence { ring: number; sector: number; warm: number; of: number; passes: PassEvidence[] }
export interface Check {
  key: string; kind: 'ring' | 'sector' | 'part'; through: string; title: string; observation: string; check: string;
  parts: PartEvidence[]; review_state: ReviewState; review: Review | null;
}
export interface Part { ring: number; sector: number; from_m: number; to_m: number; from_deg: number; to_deg: number; state: PartState; words: string; warm: number | null; of: number }
export interface Result {
  state: 'shown' | 'unavailable'; reason?: string; note?: string;
  observation?: string; inference?: string | null; alternatives?: string[]; observedAt?: string | null; ageDays?: number | null;
  nextCheck?: string | null; source?: string | null; support?: Record<string, unknown> | null;
}
export interface Pivot {
  id: string; name: string; version: string; source: 'twin' | 'entered';
  twin: { id: string; name: string | null; missing: boolean } | null;
  zone_id: string | null; zone_name: string | null;
  center: { lng: number; lat: number } | null; radius_m: number | null;
  arc_from_deg: number | null; arc_to_deg: number | null; sector_deg: number;
  towers_m: number[]; rings_m: number[] | null; track_buffer_m: number;
  origin: Origin | null; result: Result; parts: Part[]; checks: Check[]; held: PartEvidence[];
}
export interface Page {
  label: string; validated: false; certainty: 'thin'; consent: boolean; demo: boolean;
  rule: { warm_k: number; warm_f: number; need: number; count: number; window_days: number; provisional: true };
  twins: { id: string; name: string; radius_m: number | null }[];
  zones: { id: string; name: string }[];
  pivots: Pivot[];
}

export const FT_PER_M = 3.28084;
export const ft = (m: number) => Math.round(m * FT_PER_M);
export const ORIGIN: Record<Origin, string | null> = {
  observed: null,
  public_reference: 'Example from public research data. Not your farm.',
  simulated: 'Simulated example. Not your farm.',
};
export const day = (ymd: string) => new Date(ymd.length === 10 ? `${ymd}T00:00:00Z` : ymd).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', timeZone: 'UTC', ...(ymd.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }),
});
