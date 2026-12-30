// What GET /farm/farms/:farmId/visits returns (api/v1/farm/features/action-cards/visits-rules.mjs shapeVisit).

export type Finding = 'verified' | 'normal' | 'unknown';
export type Stage = 'unassigned' | 'assigned' | 'acknowledged' | 'visited' | 'found' | 'reviewed';
export type Origin = 'observed' | 'public_reference' | 'simulated';

/** Who did it and when. `by` null: someone no longer in this account. */
export interface Mark { by: string | null; at: string }

export interface Visit {
  id: string; zone_id: string | null; zone_name: string | null; alert_id: string | null; follows_id: string | null;
  kind: 'requested' | 'sample'; origin: Origin; version: number; stage: Stage; created_at: string;
  sample: { pool: number; seed: string; pool_digest: string } | null;
  assigned: { to: string | null; to_id: string; by: string | null; at: string } | null;
  acknowledged: Mark | null;
  visited: Mark | null;
  finding: { value: Finding; note: string | null; by: string | null; at: string } | null;
  action: { text: string; by: string | null; at: string } | null;
  recheck: { due: string; by: string | null; at: string } | null;
  reviewed: Mark | null;
}

export interface Visits {
  visits: Visit[]; more: boolean;
  zones: { id: string; name: string }[];
  limits: { note: number; action: number; findings: Finding[] };
  photos: 'not_collected';
}

export interface Person { id: string; name: string }

export const FINDING_WORDS: Record<Finding, string> = {
  verified: 'Problem seen on the ground',
  normal: 'Nothing wrong found',
  unknown: "Couldn't tell",
};

export const STAGE_WORDS: Record<Stage, string> = {
  unassigned: 'Not given to anyone yet',
  assigned: 'Given to someone, not yet seen by them',
  acknowledged: 'Seen by the person going',
  visited: 'Visited, no finding yet',
  found: 'Finding recorded, not yet reviewed',
  reviewed: 'Reviewed',
};

export const ORIGIN_WORDS: Record<Origin, string | null> = {
  observed: null,
  public_reference: 'Example from public research data, shown in demonstration accounts only',
  simulated: 'Made-up example, shown in demonstration accounts only',
};

/** A day "YYYY-MM-DD" as "Dec 30", with the year when it is not this year. */
export const dueDay = (d: string) => {
  const [y, m, day] = d.split('-').map(Number);
  const date = new Date(y, m - 1, day);
  const thisYear = y === new Date().getFullYear();
  return date.toLocaleDateString('en-US', thisYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
};
/** Today on this device, "YYYY-MM-DD". */
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
