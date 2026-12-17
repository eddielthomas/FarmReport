// Decides whether a zone's greenness has dropped enough to tell someone. Pure: no
// database, no clock.
//
// Two clear passes in a row must both be low. One pass is never enough: haze the
// cloud map missed looks exactly like a drop. The price is time, and we say so.
//
// The levels start just above what passes a day apart can differ by (0.02) and what
// haze has done (crop-series.mjs). They are starting points, not field-tested values.
export const LEVELS = { big: 0.25, normal: 0.15, small: 0.10 };
const BACK_DAYS = 35;      // how far before the drop to look for "normal"
const AGREE_DAYS = 20;     // the two passes must be this close together
const STALE_DAYS = 21;     // older news than this is not an alert
const EPS = 1e-9;

const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

// The setting picked while drawing the zone, until someone sets a rule.
export const levelFromIntent = (intent) =>
  ({ low: 'big', high: 'small' })[String(intent?.alertSensitivity ?? '').toLowerCase()] ?? 'normal';

// checked: oldest first, from checkSeries(). since: ignore anything up to this moment.
// → null, or { kind: 'greenness-drop' | 'below-minimum', threshold, before, first, second }
export function findChange(checked, rule, { now, since = null }) {
  if (rule.level === 'off') return null;
  const rows = checked.filter((r) => r.status !== 'rejected');
  const [first, second] = rows.slice(-2);
  if (!second || days(second.date, now) > STALE_DAYS || days(first.date, second.date) > AGREE_DAYS) return null;
  const earlier = rows.filter((r) => r.status === 'ok' && Date.parse(r.date) < Date.parse(first.date)
    && days(r.date, first.date) <= BACK_DAYS && (!since || Date.parse(r.date) > Date.parse(since)));
  if (!earlier.length) return null;
  const before = earlier.reduce((a, r) => (r.value > a.value ? r : a));
  const worst = Math.max(first.value, second.value);   // the milder of the two
  const point = ({ date, value }) => ({ date, value });
  const found = { before: point(before), first: point(first), second: point(second) };

  const threshold = LEVELS[rule.level];
  if (before.value - worst >= threshold - EPS) return { kind: 'greenness-drop', threshold, ...found };
  if (rule.minimum != null && before.value >= rule.minimum && worst < rule.minimum) {
    return { kind: 'below-minimum', threshold: rule.minimum, ...found };
  }
  return null;
}

// Has the zone come back? Two trusted passes after the alert's own, both most of the way
// to where it was. → the date of the first of them, or null.
export function findRecovery(checked, change) {
  const [a, b] = checked.filter((r) => r.status === 'ok' && Date.parse(r.date) > Date.parse(change.second.date)).slice(-2);
  if (!b) return null;
  const back = change.kind === 'below-minimum' ? change.threshold : change.before.value - change.threshold / 2;
  return a.value >= back - EPS && b.value >= back - EPS ? a.date : null;
}

const day = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const n = (v) => v.toFixed(2);

// The words people read. What was measured, and that the cause is not known.
export function describe(zoneName, c) {
  return {
    title: c.kind === 'below-minimum' ? `${zoneName} fell below your minimum greenness` : `${zoneName} lost greenness`,
    summary: `Greenness went from ${n(c.before.value)} on ${day(c.before.date)} to ${n(c.first.value)} on ${day(c.first.date)}, `
      + `and the next clear pass on ${day(c.second.date)} agreed (${n(c.second.value)})${c.kind === 'below-minimum' ? `. Your minimum is ${n(c.threshold)}` : ''}. `
      + 'A crop ripening at the end of its season, harvest, mowing, dry soil, pests and disease can all look like this from above, so it is worth checking on the ground.',
    severity: c.before.value - Math.max(c.first.value, c.second.value) >= LEVELS.big - EPS ? 'high' : 'medium',
  };
}
