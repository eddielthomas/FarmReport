// =============================================================================
// fix-check/rules.mjs: what can be said about a zone after someone acted on it.
// -----------------------------------------------------------------------------
// Pure: no database, no clock. Only trusted readings count (status 'ok' from
// checkSeries in the kit), so a sharp drop is not believed until a second pass agrees.
//
//   before   the newest trusted reading on or before the day of the action, at
//            most BEFORE_DAYS old: how green the zone was when the person acted
//   normal   the highest trusted reading in the NORMAL_DAYS before the action, kept
//            only when it was at least REAL above `before`: the zone had dropped
//   after    the two newest trusted readings in the WATCH_DAYS after the action
//
// A verdict needs two readings after the action. One is never enough, for the same
// reason one pass never raises an alert: haze the cloud map missed looks like a
// change. When the two disagree, the one that claims less decides. "Came back" also
// needs a rise of at least REAL from `before`: a smaller rise is not a change at all.
// Only readings up to the end of the watch count, so a final verdict stays final.
//
//   the zone had dropped   came_back | still_low
//   it had not             went_up | went_down | no_real_change
//   not yet                too_early (one pass) | no_clear_pass (none)
//   never                  no_verdict (the watch ended) | no_baseline (nothing before)
//
// A verdict compares numbers. It never says the action caused anything.
// The four numbers are starting points, not field-tested values: docs/features/fix-check.md.
// =============================================================================

export const REAL = 0.1;          // a difference smaller than this is not called a change
export const BEFORE_DAYS = 21;    // how old the reading "when you acted" may be
export const NORMAL_DAYS = 60;    // how far back to look for where the zone was before it dropped
export const WATCH_DAYS = 42;     // later passes are about the season, not about the action
export const MAX_WHAT = 300;      // letters in "what was done"
export const OLDEST_DAYS = 730;   // how far back an action may be dated
const EPS = 1e-9;
const DAY = 86_400_000;

export const CAVEAT = 'This compares greenness before and after. It cannot tell what caused a change: weather and the season '
  + 'move greenness too. Greenness coming back does not prove your action worked, and greenness staying low does not prove it failed.';

const dayNo = (ymd) => Date.parse(`${ymd}T00:00:00Z`) / DAY;
const ymdOf = (iso) => new Date(iso).toISOString().slice(0, 10);

// 'YYYY-MM-DD' and a day that exists.
export function isDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

export const plusDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

// The calendar day at a place. A time zone we do not know falls back to UTC.
export function dayIn(tz, at) {
  try {
    const part = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(at).map((p) => [p.type, p.value]));
    return `${part.year}-${part.month}-${part.day}`;
  } catch { return new Date(at).toISOString().slice(0, 10); }
}

// Characters that show as nothing or reorder what is shown: format characters (zero-width
// spaces, joiners at the edges, direction overrides, soft hyphens) and the Hangul fillers.
// The two joiners inside words (U+200C, U+200D) are kept: some scripts and emoji need them.
const HIDDEN = /(?![\u200c\u200d])\p{Cf}|[\u115f\u1160\u3164\uffa0]/gu;
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

// Any text → one line with nothing hidden in it, or null when nothing visible is left.
export function tidy(what) {
  if (typeof what !== 'string') return null;
  // Line breaks and control characters become spaces: the database refuses some of them.
  const text = what.replace(HIDDEN, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return VISIBLE.test(text) ? text : null;
}

// What someone typed as "what was done" → the text to keep, or null when it cannot be kept.
export function cleanWhat(what) {
  const text = tidy(what);
  return text && text.length <= MAX_WHAT ? text : null;
}

// Tidy text cut to MAX_WHAT on a word, with "…" when something was cut. For words we
// did not ask for (an alert's closing note), so they are kept rather than refused.
export function clip(what) {
  const text = tidy(what);
  if (!text || text.length <= MAX_WHAT) return text;
  const chars = Array.from(text);   // never split a letter made of two code units
  let cut = '';
  for (const ch of chars) { if (cut.length + ch.length > MAX_WHAT - 1) break; cut += ch; }
  const space = cut.lastIndexOf(' ');
  return `${(space > MAX_WHAT / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// checked: ONE zone's readings from checkSeries(), any order. actedOn, today: 'YYYY-MM-DD'.
// recheck: checkSeries itself, from the kit (this file imports nothing).
// A pass on the day of the action counts as before it: passes are in the morning, and
// a crop does not answer in hours.
//
// Only what was known by the end of the watch counts. Readings after `until` are dropped
// and the rest are checked again, so a pass after the watch cannot confirm or throw out
// a pass inside it, and a verdict marked final never changes.
//
// → { state, before, normal, after, passes, held, until, final, earlier, back }
//   before, normal: { date, value } or null. after: the readings the verdict rests on.
//   passes: trusted readings since the action. held: the newest one in the watch is a
//   sharp drop no later pass in the watch has agreed with. until: the last day that
//   counts. final: it is over. earlier: trusted readings in the NORMAL_DAYS before
//   `before`, so the words never claim a look that had nothing to look at. back: the
//   first of two passes that were back, when the zone came back and then fell again.
export function judge(checked, actedOn, today, recheck) {
  if (typeof recheck !== 'function') throw new TypeError('fix-check judge(): pass checkSeries as recheck');
  const at = dayNo(actedOn);
  const until = plusDays(actedOn, WATCH_DAYS);
  const point = ({ date, value }) => ({ date, value });
  const withDay = (r) => ({ ...r, day: dayNo(ymdOf(r.date)) });
  const known = checked.filter((r) => typeof r.value === 'number' && Number.isFinite(r.value) && !Number.isNaN(Date.parse(r.date)))
    .map(withDay).filter((r) => r.day <= at + WATCH_DAYS)
    .map(({ status, day: _day, ...r }) => r);
  const rows = recheck(known).map(withDay);
  const trusted = rows.filter((r) => r.status === 'ok');
  const since = rows.filter((r) => r.day > at);
  const after = since.filter((r) => r.status === 'ok');
  const before = trusted.filter((r) => r.day <= at && r.day >= at - BEFORE_DAYS).at(-1) ?? null;
  const earlier = before ? trusted.filter((r) => r.day >= at - NORMAL_DAYS && Date.parse(r.date) < Date.parse(before.date)) : [];
  const out = {
    state: 'no_baseline', before: before && point(before), normal: null, after: after.slice(-2).map(point),
    passes: after.length, held: since.at(-1)?.status === 'unconfirmed', until, final: today > until, earlier: earlier.length, back: null,
  };
  if (!before) return out;
  if (after.length < 2) return { ...out, state: out.final ? 'no_verdict' : after.length ? 'too_early' : 'no_clear_pass' };

  const lo = Math.min(...out.after.map((r) => r.value));
  const hi = Math.max(...out.after.map((r) => r.value));
  const top = earlier.reduce((a, r) => (!a || r.value > a.value ? r : a), null);
  if (top && top.value - before.value >= REAL - EPS) {
    // Back means most of the way to where it was (the same test that closes an alert),
    // and a rise big enough to be called a change at all.
    const isBack = (v) => v >= top.value - REAL / 2 - EPS && v - before.value >= REAL - EPS;
    if (isBack(lo)) return { ...out, normal: point(top), state: 'came_back' };
    // Two passes in a row back, before the two the verdict rests on: it came back, then fell.
    const i = after.findIndex((r, k) => k + 1 < after.length - 1 && isBack(r.value) && isBack(after[k + 1].value));
    return { ...out, normal: point(top), state: 'still_low', back: i >= 0 ? point(after[i]) : null };
  }
  return { ...out, state: lo - before.value >= REAL - EPS ? 'went_up' : before.value - hi >= REAL - EPS ? 'went_down' : 'no_real_change' };
}

const LABELS = {
  came_back: 'Came back', still_low: 'Still low', no_real_change: 'No real change', went_up: 'Went up', went_down: 'Went down',
  too_early: 'Too early to say', no_clear_pass: 'No clear pass yet', no_verdict: 'No verdict', no_baseline: 'Nothing to compare with',
};
export const VERDICTS = ['came_back', 'still_low', 'no_real_change', 'went_up', 'went_down'];

const n = (v) => v.toFixed(2);

// The words people read: what was measured, and never that the action caused it.
// today: 'YYYY-MM-DD', so a date from another year says its year. fromAlert: the action
// was made by closing an alert, so its day is the day of closing, not of the work.
// → { label, text }
export function describe(c, actedOn, { today = null, fromAlert = false } = {}) {
  const year = today ? today.slice(0, 4) : null;
  const day = (d) => {
    const iso = d.length === 10 ? `${d}T00:00:00Z` : d;
    const other = year && new Date(iso).toISOString().slice(0, 4) !== year;
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC', ...(other ? { year: 'numeric' } : {}) });
  };
  const when = fromAlert ? 'the alert was closed' : 'you acted';
  const dated = fromAlert
    ? ' This entry is dated the day the alert was closed, which may be later than the work. If the work was done earlier, an owner or manager can remove it and record the day it was done.'
    : '';
  let label = LABELS[c.state];
  if (c.state === 'no_baseline') {
    return { label, text: `There is no greenness reading we trust from the ${BEFORE_DAYS} days up to ${day(actedOn)}, so we do not know how green the zone was when ${when}.${dated}` };
  }
  const was = `Greenness was ${n(c.before.value)} on ${day(c.before.date)}, before ${when}.`;
  const held = !c.held ? ''
    : c.final ? ` The last pass by ${day(c.until)} showed a sharp drop that no other pass confirmed by then, so it is not counted.`
      : ' The newest pass shows a sharp drop. It will count once another clear pass agrees.';
  if (c.state === 'no_clear_pass') return { label, text: `${was} No clear pass we trust has followed yet. A verdict needs two by ${day(c.until)}.${held}${dated}` };
  if (c.state === 'too_early') {
    return { label, text: `${was} One clear pass has followed: ${n(c.after[0].value)} on ${day(c.after[0].date)}. One is not enough, because haze can look like a change. A verdict needs a second by ${day(c.until)}.${held}${dated}` };
  }
  if (c.state === 'no_verdict') return { label, text: `${was} Fewer than two clear passes followed by ${day(c.until)}, so there is no verdict.${held}${dated}` };

  const [a, b] = c.after;
  const then = `After, it was ${n(a.value)} on ${day(a.date)} and ${n(b.value)} on ${day(b.date)}`;
  const fell = c.normal && `Greenness fell from ${n(c.normal.value)} on ${day(c.normal.date)} to ${n(c.before.value)} on ${day(c.before.date)}, before ${when}.`;
  const noCause = ' This does not prove your action caused it.';
  const lo = Math.min(a.value, b.value);
  const hi = Math.max(a.value, b.value);
  const backAt = (v) => c.normal && v >= c.normal.value - REAL / 2 - EPS && v - c.before.value >= REAL - EPS;
  const real = (v) => Math.abs(v - c.before.value) >= REAL - EPS;
  const lowText = () => {
    if (c.back) {
      label = 'Low again';
      return `${fell} It was back near where it was by ${day(c.back.date)} (${n(c.back.value)}). ${then}: below it again.`;
    }
    if (backAt(hi)) return `${fell} ${then}: only one of the two is back near where it was, so it is not counted as back.`;
    if (c.normal && lo >= c.normal.value - REAL / 2 - EPS) {
      return `${fell} ${then}: close to where it was, but a rise under ${n(REAL)} is not counted as coming back.`;
    }
    return `${fell} ${then}: still below where it was.`;
  };
  const looked = c.earlier
    ? `When ${when} it was not ${n(REAL)} or more below its highest reading of the ${NORMAL_DAYS} days before, so this is a rise, not a recovery.`
    : `We have no earlier reading to tell whether it had dropped before ${when}, so this is called a rise, not a recovery.`;
  const text = {
    came_back: () => `${fell} ${then}: back near where it was.${noCause}`,
    still_low: lowText,
    went_up: () => `${was} ${then}: higher. ${looked}${noCause}`,
    went_down: () => `${was} ${then}: lower. This does not say why.`,
    no_real_change: () => `${was} ${then}. ${real(a.value) || real(b.value)
      ? `The two passes after do not agree on a change of ${n(REAL)} or more, so it is not counted as one.`
      : `A difference under ${n(REAL)} is not counted as a change.`}`,
  }[c.state]();
  return { label, text: `${text}${c.final ? '' : ` New passes can still change this until ${day(c.until)}.`}${held}${dated}` };
}
