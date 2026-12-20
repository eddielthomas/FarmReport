// =============================================================================
// weekly-schedule.ts — what the studio's "Every week" button may do.
// -----------------------------------------------------------------------------
// There is one schedule per farm and report (report-schedule.mjs), and saving
// again replaces its cadence and its list of people. Someone may have set it up
// on the farm page for several people, so the studio reads it first:
//   - none yet          → make one, emailed to the person who clicked;
//   - already weekly    → change nothing;
//   - another cadence   → ask in the page, and if they agree keep the same people.
//
// Pure: no imports, so the unit tests can load it directly.
// =============================================================================

export interface ScheduleRow {
  id: string;
  farm_id: string | null;
  report_type: string;
  cadence: string;
  recipients: string[];
  supplier_id?: string | null;
}

export type WeeklyPlan =
  | { step: 'create' }
  | { step: 'already'; schedule: ScheduleRow }
  | { step: 'ask'; schedule: ScheduleRow };

/** The farm's own schedule for this report, the one a save from here would change. */
export function farmSchedule(list: unknown, farmId: string, kind: string): ScheduleRow | null {
  if (!Array.isArray(list)) return null;
  for (const s of list as ScheduleRow[]) {
    if (s && s.farm_id === farmId && s.report_type === kind && (s.supplier_id ?? null) === null) return s;
  }
  return null;
}

export function planWeekly(list: unknown, farmId: string, kind: string): WeeklyPlan {
  const s = farmSchedule(list, farmId, kind);
  if (!s) return { step: 'create' };
  return s.cadence === 'weekly' ? { step: 'already', schedule: s } : { step: 'ask', schedule: s };
}

/** Thrown when a question asked about one farm's schedule would be answered on another. */
export class ScheduleMismatch extends Error {
  constructor() { super('schedule_mismatch'); this.name = 'ScheduleMismatch'; }
}

/**
 * What to send when the person agrees to change it: weekly, to the same people.
 * The schedule asked about must be this farm's and this report's own: a question
 * left open while the person picked another farm must never carry the first farm's
 * people onto the second farm's schedule.
 */
export function weeklyBody(farmId: string, kind: string, s: ScheduleRow | null) {
  if (!s) return { farm_id: farmId, report_type: kind, cadence: 'weekly' };
  if (s.farm_id !== farmId || s.report_type !== kind || (s.supplier_id ?? null) !== null) throw new ScheduleMismatch();
  return { farm_id: s.farm_id, report_type: s.report_type, cadence: 'weekly', recipients: [...s.recipients] };
}

const EVERY: Record<string, string> = { daily: 'every day', weekly: 'every week', monthly: 'every month' };

export function cadenceWords(cadence: string): string {
  return Object.hasOwn(EVERY, cadence) ? EVERY[cadence] : 'on a schedule';
}

export function peopleWords(recipients: string[]): string {
  const n = recipients.length;
  return n === 0 ? 'nobody' : n === 1 ? '1 person' : `${n} people`;
}
