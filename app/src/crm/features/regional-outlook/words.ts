// What the regional outlook says. The server decides (api/v1/farm/features/regional-outlook);
// these only put its answers in words, so the words can be tested on their own.

export type DroughtClass = 'none' | 'd0' | 'd1' | 'd2' | 'd3' | 'd4';
export interface Snapshot { map_date: string; shares: Record<DroughtClass, number>; in_drought: number }
export type Drought =
  | { status: 'unavailable' }
  | (Snapshot & {
    status: 'ok' | 'old'; measured: number; before: Snapshot | null; change: number | null;
    /** Why there is no comparison. Missing on numbers stored before it was added. */
    no_compare?: 'no_map' | 'part_missing' | null;
  });
export interface Lean { lean: 'above' | 'below' | 'near' | 'equal'; prob: number | null }
export type Outlook =
  | { status: 'unsupported' }
  | { status: 'unavailable' }
  | { status: 'ok' | 'old'; month: string; issued: string | null; temp: Lean | null; rain: Lean | null };
export interface Region {
  id: string; name: string; area: string | null;
  status: 'ok' | 'pending' | 'no_outline' | 'unsupported' | 'unavailable';
  covered: number | null;
  counties: { count: number; main: { name: string | null; state: string | null }[] } | null;
  drought: Drought | null; outlook: Outlook | null;
}
export interface Answer { regions: Region[]; capped: boolean }

// Starting points, the same as in the notes: below these, the panel says what is not counted.
// The county outlines are thinned, so the last percent or two of "covered" means nothing.
export const COVERED_NOTE = 0.98;
export const MEASURED_NOTE = 0.995;

export const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
export const month = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const pct = (v: number) => `${Number.isInteger(v) ? v : v.toFixed(1)}%`;

type Known = Extract<Drought, { status: 'ok' | 'old' }>;

/** How much of the whole region the drought numbers stand for, 0 to 1. `measured` is of
 *  the part that lies in US counties, so it is scaled by `covered`. */
export function measuredPart(d: Known, covered: number | null): number {
  const c = typeof covered === 'number' ? Math.min(1, Math.max(0, covered)) : 1;
  return Math.min(1, Math.max(0, d.measured)) * c;
}

/** True when the numbers stand for less than the whole region, and the words must say so. */
export function partial(d: Known, covered: number | null): boolean {
  return (typeof covered === 'number' && covered < COVERED_NOTE) || d.measured < MEASURED_NOTE;
}

/** The first sentence. Never says "of this region" for numbers that cover only part of it. */
export function headline(d: Known, covered: number | null): string {
  const dry = d.shares.d0;
  if (partial(d, covered)) {
    const part = `the part of this region we have numbers for (${pct(Math.round(measuredPart(d, covered) * 100))})`;
    if (d.in_drought > 0) return `Of ${part}, ${pct(d.in_drought)} is in drought.`;
    if (dry > 0) return `No drought in ${part}. ${pct(dry)} of that part is abnormally dry.`;
    return `No drought or dryness on the map in ${part}.`;
  }
  if (d.in_drought > 0) return `${pct(d.in_drought)} of this region is in drought.`;
  if (dry > 0) return `No drought. ${pct(dry)} of this region is abnormally dry.`;
  return 'No drought or dryness on the map.';
}

/** The comparison with four weeks earlier, or why there is none. */
export function compareLine(d: Known): string {
  if (d.before === null) {
    if (d.no_compare === 'part_missing') return "We can't compare with four weeks earlier, because numbers for part of this region are missing in one of the two weeks.";
    if (d.no_compare === 'no_map') return 'There is no map from four weeks earlier to compare with.';
    return "We can't compare with four weeks earlier.";
  }
  if (d.before.in_drought === d.in_drought) return `The same as four weeks earlier (${day(d.before.map_date)}).`;
  return `Four weeks earlier (${day(d.before.map_date)}) it was ${pct(d.before.in_drought)}.`;
}

/** Said when a county inside the region had no numbers, or null when none was missing. */
export function missingNote(d: Known, covered: number | null): string | null {
  if (d.measured >= MEASURED_NOTE) return null;
  return `County numbers were missing for part of this region. The numbers above cover ${pct(Math.round(measuredPart(d, covered) * 100))} of it.`;
}

/** Said when part of the outline lies outside US counties, or null. */
export function outsideNote(covered: number | null): string | null {
  if (covered === null || covered >= COVERED_NOTE) return null;
  return `${pct(Math.round((1 - covered) * 100))} of this region's outline lies outside US counties and is not counted.`;
}

/** The warning on a drought map that is too old. */
export const oldMapNote = (d: Known) => `This is the drought map of ${day(d.map_date)}. We couldn't get a newer one, so it may have changed.`;

/** Which counties the numbers come from. */
export function countiesLine(c: NonNullable<Region['counties']>): string {
  const names = c.main.filter((x) => x.name).map((x) => (x.state ? `${x.name}, ${x.state}` : String(x.name)));
  const start = c.count === 1 ? 'Counted from one county' : `Counted across ${c.count} counties`;
  if (!names.length) return `${start}.`;
  return `${start}${c.count > names.length ? ', mostly ' : ': '}${names.join('; ')}.`;
}
