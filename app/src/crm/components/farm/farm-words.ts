// Plain rules for what the portfolio and onboarding screens may say (docs/core/farm-wording.md).
// No imports, so the unit tests can load this file as it is.

/** Exact: one hectare is 10,000 m² and one acre is 4,046.8564224 m². */
export const ACRES_PER_HECTARE = 10_000 / 4_046.8564224;

/** Shown where a risk score would go while no score has been calculated. */
export const NO_RISK_SCORE = 'No risk score yet';

/** A finite number from a number or a numeric string (Postgres numerics arrive as strings); otherwise null. */
export function numberOrNull(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Hectares to acres. Unknown or negative stays null: never a made-up size. */
export function hectaresToAcres(ha: unknown): number | null {
  const n = numberOrNull(ha);
  return n === null || n < 0 ? null : n * ACRES_PER_HECTARE;
}

/** "12.4 acres", "1 acre", "under 0.1 acres"; null when the size is not known. */
export function acresText(ha: unknown): string | null {
  const acres = hectaresToAcres(ha);
  if (acres === null) return null;
  if (acres > 0 && acres < 0.05) return 'under 0.1 acres';
  const shown = acres.toLocaleString('en-US', { maximumFractionDigits: 1 });
  return `${shown} ${shown === '1' ? 'acre' : 'acres'}`;
}

/** Risk is shown (legend, column, pills) only once at least one score exists. */
export function riskShown(scores: readonly unknown[]): boolean {
  return scores.some((s) => numberOrNull(s) !== null);
}

/** Revenue at risk is shown only once at least one figure exists: the server sends null when it does not know. A real 0 is a figure. */
export function revenueShown(values: readonly unknown[]): boolean {
  return values.some((v) => numberOrNull(v) !== null);
}

/** A revenue figure, or null when the server does not know it. */
export const revenueOrNull = (v: unknown): number | null => numberOrNull(v);

/** "12.4 acres", or "Size not known": every place that shows a size uses this, so a blank never appears. */
export const SIZE_NOT_KNOWN = 'Size not known';
export function sizeText(ha: unknown): string {
  return acresText(ha) ?? SIZE_NOT_KNOWN;
}

/** The bands the risk pill can draw. The database comment allows others (low|medium|high|critical). */
export const RISK_BANDS = ['healthy', 'watch', 'stress', 'high', 'critical'] as const;
export type DrawableBand = (typeof RISK_BANDS)[number];

/** A band the pill can draw, or null. An unknown band is never guessed: the caller falls back to the score. */
export function drawableBand(band: unknown): DrawableBand | null {
  return typeof band === 'string' && (RISK_BANDS as readonly string[]).includes(band) ? (band as DrawableBand) : null;
}

/** What went wrong when adding a farm, as the server said it (status and error code; detail only for trial land). */
export interface CreateFailure { status: number | null; code: string; detail?: string | null }

const isGeometry = (f: CreateFailure) => f.status === 422 && (f.code === 'invalid_geometry' || /geometry/i.test(f.code));

/** The boundary step owns the problem: the farm itself was refused for its outline. */
export function isBoundaryProblem(f: CreateFailure, farmAdded: boolean): boolean {
  return !farmAdded && isGeometry(f);
}

export const BOUNDARY_PROBLEM = "This outline crosses over itself or isn't closed. Fix the shape and try again.";

/**
 * One plain sentence for a failure. Never a raw server code. "Try again" only when nothing was
 * added: once the farm exists, creating again would add it twice.
 */
export function createProblemText(f: CreateFailure, farmAdded: boolean): string {
  if (isGeometry(f)) {
    return farmAdded ? "A parcel or zone outline crosses over itself or isn't closed." : BOUNDARY_PROBLEM;
  }
  if (f.status === 402) {
    if (f.code === 'trial_land_taken' && f.detail) return f.detail;
    // A trial whose card is not checked yet (billing/trial-card.mjs; the access rules refuse).
    if (f.code === 'trial_card_needed') {
      return f.detail || "Check a card to start your trial: open Add a farm. Nothing is charged and we don't keep the card.";
    }
    return farmAdded
      ? 'It would go over what your plan includes (farms, zones or acres).'
      : 'This would go over what your plan includes (farms, zones or acres). Remove something, or change your plan, and try again.';
  }
  if (f.status === 401 || f.status === 403 || /permission|forbidden|unauthorized/i.test(f.code)) {
    return farmAdded
      ? "This sign-in isn't allowed to add parcels or zones."
      : "You can't add a farm with this sign-in. Only owners and managers can, and a role changed since you signed in shows after you sign in again. Sign out and back in, or ask an owner, then try again.";
  }
  if (f.code === 'name_required') return 'The farm needs a name. Go back to the first step and add one.';
  if (f.code === 'unknown_supplier') return "The supplier you picked isn't on this account any more. Pick another, or choose Direct.";
  if (f.code === 'unknown_parcel') return "A zone points at a parcel that wasn't saved.";
  return farmAdded ? 'Something went wrong while saving it.' : 'Something went wrong while adding the farm. Try again in a minute.';
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/**
 * The single message after the farm was added but a parcel or zone was not. Says what was lost,
 * and never "try again": parcels and zones can be added only while a farm is being added.
 */
export function partialCreateText(
  f: CreateFailure,
  unsaved: { parcels: number; zones: number },
): string {
  const lost = [unsaved.parcels ? count(unsaved.parcels, 'parcel') : '', unsaved.zones ? count(unsaved.zones, 'zone') : '']
    .filter(Boolean).join(' and ') || 'some parcels or zones';
  return `Your farm was added, but ${lost} could not be saved. ${createProblemText(f, true)} ` +
    "Parcels and zones can't be added to a farm after it is created yet, so those are not on the farm.";
}

/** The portfolio footnote names only what is still not calculated (yield at risk never is, yet). */
export function notCalculatedText(riskIsShown: boolean, revenueIsShown: boolean): string {
  if (!riskIsShown && !revenueIsShown) return 'Risk, yield and revenue at risk are not calculated yet.';
  if (!riskIsShown) return 'Risk and yield at risk are not calculated yet.';
  if (!revenueIsShown) return 'Yield and revenue at risk are not calculated yet.';
  return 'Yield at risk is not calculated yet.';
}
