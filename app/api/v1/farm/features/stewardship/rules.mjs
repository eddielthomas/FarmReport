// =============================================================================
// stewardship/rules.mjs: what stored greenness readings show about green cover
// between one cash crop and the next. Pure: no database, no clock.
// -----------------------------------------------------------------------------
// A season is named by the year its cash crop came off. Its window is the days
// strictly between that day and the day the next crop goes in. Days are UTC days,
// written 'YYYY-MM-DD'.
//
// Only readings the drop check trusts are counted (checkPasses below, built on the
// crop-health check in crop-series.mjs). Haze pulls greenness down, so a low reading
// that check holds back says nothing either way.
//
//   green_cover     at least one counted pass at or above GREEN
//   no_green_cover  none, on enough passes, with no long stretch unwatched
//   not_enough      none, and too little was seen to say there was none
//
// This shows that something green was there. It cannot show which plant, whether it
// was sown, or anything about tillage.
//
// Every number below is a starting point. Where each comes from: docs/features/stewardship.md
// =============================================================================

import { DROP, CONFIRM_DAYS } from '../../crop-series.mjs';

// Zone-average NDVI at or above this counts as green cover. The slides of Hively's 2015
// study (NESARE workshop, 2016) put "good cover crop growth, groundcover >25%" at 0.40.
// Read from the slides, not checked against the article: docs/features/stewardship.md.
export const GREEN = 0.4;
// "None seen" needs at least this many counted passes...
export const MIN_PASSES = 3;
// ...and no stretch longer than this with nothing to go on. Our own cautious choices.
export const MAX_GAP_DAYS = 45;
// Used until the customer gives a zone its own dates: the day after USDA's "most active"
// corn harvest ends in Iowa, and about when corn planting usually begins in Illinois.
export const DEFAULT_OFF = '11-10';
export const DEFAULT_NEXT = '04-15';
export const MAX_WINDOW_DAYS = 366;
export const FIRST_SEASON = 2016;   // the first full year of Sentinel-2 images

const DAY = 86_400_000;
const num = (day) => Date.parse(`${day}T00:00:00Z`) / DAY;
const str = (n) => new Date(n * DAY).toISOString().slice(0, 10);

// A time → its UTC day.
export const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
export const addDays = (day, n) => str(num(day) + n);
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(num(s)) && str(num(s)) === s;
export const isSeason = (v, thisYear) => Number.isInteger(v) && v >= FIRST_SEASON && v <= thisYear;

export const defaultWindow = (season) => ({ cash_off: `${season}-${DEFAULT_OFF}`, next_in: `${season + 1}-${DEFAULT_NEXT}`, is_default: true });

// → null when the dates can be used, or the reason they cannot.
export function checkWindow({ season, cash_off, next_in }, thisYear) {
  if (!isSeason(season, thisYear)) return 'invalid_season';
  if (!isDay(cash_off) || Number(cash_off.slice(0, 4)) !== season) return 'invalid_cash_off';
  if (!isDay(next_in) || num(next_in) <= num(cash_off) || num(next_in) - num(cash_off) > MAX_WINDOW_DAYS) return 'invalid_next_in';
  return null;
}

// The latest season whose default window has begun by `today`.
export function seasonAt(today) {
  const y = Number(today.slice(0, 4));
  return today > `${y}-${DEFAULT_OFF}` ? y : y - 1;
}

// The seasons to offer, newest first: this year's, back to the one the oldest reading
// could belong to, five at most.
export function seasonChoices(thisYear, firstReadingYear = null) {
  const earliest = Math.max(FIRST_SEASON, thisYear - 4, Math.min(firstReadingYear ?? thisYear, thisYear) - 1);
  const out = [];
  for (let y = thisYear; y >= earliest; y--) out.push(y);
  return out;
}

// 'ahead': the cash crop is still on. 'open': between the two crops. 'over': the next one is in.
export const phase = (win, today) => (today <= win.cash_off ? 'ahead' : today < win.next_in ? 'open' : 'over');

// The days to look at: inside the window, not before `from`, not after `until`.
// → { start, end, whole } with both days included, or null when there are none.
export function lookRange(win, { from = null, until }) {
  const first = num(win.cash_off) + 1; const last = num(win.next_in) - 1;
  const start = Math.max(first, from ? num(from) : first); const end = Math.min(last, num(until));
  return start > end ? null : { start: str(start), end: str(end), whole: start === first && end === last };
}

const ms = (t) => new Date(t).getTime();

// More than one reading on the same UTC day is one pass, not several: keep a reading
// the check trusts over one it holds back, then the latest, then the higher.
export function onePerDay(readings) {
  const best = new Map();
  const trusted = (x) => (x.status === undefined || x.status === 'ok' ? 1 : 0);
  const better = (x, y) => trusted(x) - trusted(y) || ms(x.date) - ms(y.date) || x.value - y.value;
  for (const r of readings) {
    const k = dayOf(r.date); const b = best.get(k);
    if (!b || better(r, b) > 0) best.set(k, r);
  }
  return [...best.values()];
}

// The crop-health drop check (crop-series.mjs), with one change for the winter: a sharp
// drop that the next pass agrees with is real, however long after that pass comes.
// Winter clear passes are often more than CONFIRM_DAYS apart, and without this one high
// pass would hold back every bare pass after it. A drop that the next pass bounces back
// from is still held: 'rejected' (likely haze) when it came within CONFIRM_DAYS, else
// 'unconfirmed', as is a drop with no pass after it yet.
// readings: one zone's [{ date, value }], any order, one per day → oldest first, each with `status`.
export function checkPasses(readings) {
  const rows = [...readings].sort((x, y) => ms(x.date) - ms(y.date));
  let trusted = null;
  return rows.map((r, i) => {
    let status = 'ok';
    if (trusted && trusted.value - r.value > DROP) {
      const next = rows[i + 1];
      if (!next) status = 'unconfirmed';
      else if (next.value - r.value > DROP) status = (ms(next.date) - ms(r.date)) / DAY > CONFIRM_DAYS ? 'unconfirmed' : 'rejected';
    }
    if (status === 'ok') trusted = r;
    return { ...r, status };
  });
}

// readings: one zone's checked series, any order: [{ date, value, status }].
// → { verdict, why, clear, green, top, gap: { days, from, to }, passes: [{ date, value, counted, green, held }] }
//   clear  how many passes were counted       green  how many of those showed green cover
//   top    the highest counted greenness, or null when nothing was counted
//   gap    the longest stretch of the range with no counted pass
//   held   why a pass was not counted: 'unconfirmed' or 'rejected' (checkPasses)
// Several readings on one UTC day are one pass (onePerDay).
export function judge(readings, range) {
  const a = num(range.start); const b = num(range.end);
  const passes = onePerDay(readings.filter((r) => typeof r.value === 'number' && Number.isFinite(r.value)))
    .map((r) => ({ date: dayOf(r.date), value: Math.round(r.value * 100) / 100, status: r.status }))
    .filter((p) => num(p.date) >= a && num(p.date) <= b)
    .sort((x, y) => num(x.date) - num(y.date))
    // Decided on the rounded value, so what is shown and what is decided never disagree.
    .map((p) => ({ date: p.date, value: p.value, counted: p.status === 'ok', green: p.status === 'ok' && p.value >= GREEN, held: p.status === 'ok' ? null : p.status }));
  const counted = passes.filter((p) => p.counted);
  const green = counted.filter((p) => p.green).length;
  const top = counted.length ? Math.max(...counted.map((p) => p.value)) : null;

  const marks = [range.start, ...counted.map((p) => p.date), range.end];
  let gap = { days: 0, from: range.start, to: range.end };
  for (let i = 1; i < marks.length; i++) {
    const days = num(marks[i]) - num(marks[i - 1]);
    if (days > gap.days) gap = { days, from: marks[i - 1], to: marks[i] };
  }

  const verdict = green ? 'green_cover' : counted.length >= MIN_PASSES && gap.days <= MAX_GAP_DAYS ? 'no_green_cover' : 'not_enough';
  const why = verdict !== 'not_enough' ? null : counted.length < MIN_PASSES ? 'few_passes' : 'long_gap';
  return { verdict, why, clear: counted.length, green, top, gap, passes };
}

export const sayDay = (day, year = false) => new Date(`${day}T00:00:00Z`)
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const clear = (k) => `${k} clear ${k === 1 ? 'pass' : 'passes'}`;

// What the passes show, in plain words. `r` is judge()'s answer, or null when there
// were no days to look at. Worded as what was seen, never as what was done.
export function say(r) {
  if (!r) return 'There are no days to look at between these dates.';
  if (r.verdict === 'green_cover' && r.green === 1 && r.clear > 1) {
    return `Green cover seen on 1 of ${clear(r.clear)} only. ${r.clear === 2 ? 'The other pass' : `The other ${r.clear - 1} passes`} showed none.`;
  }
  if (r.verdict === 'green_cover') return `Green cover seen on ${r.green} of ${clear(r.clear)}.`;
  // "None seen" is not "nothing there": thin or young growth can stay under the line all season.
  if (r.verdict === 'no_green_cover') {
    return `No green cover seen on ${clear(r.clear)}. The highest greenness was ${r.top.toFixed(2)}, under the ${GREEN.toFixed(2)} line. Thin or young growth can stay under it.`;
  }
  if (r.clear === 0) return 'Not enough clear passes to say. There was no clear pass between these dates.';
  if (r.why === 'few_passes') return `Not enough clear passes to say. Only ${clear(r.clear)}, with no green cover.`;
  return `Not enough clear passes to say. None of the ${clear(r.clear)} showed green cover, but there was no clear pass for ${r.gap.days} days, ${sayDay(r.gap.from)} to ${sayDay(r.gap.to)}.`;
}

// The first lines of a report. fields: [{ verdict, green, is_default, looked }]
export function headlines(fields) {
  const of = (k) => `${k} of ${fields.length} ${fields.length === 1 ? 'field' : 'fields'}`;
  const count = (v) => fields.filter((f) => f.verdict === v).length;
  const seen = count('green_cover'); const none = count('no_green_cover'); const unsure = count('not_enough');
  const defaults = fields.filter((f) => f.is_default).length;
  const once = fields.filter((f) => f.verdict === 'green_cover' && f.green === 1).length;
  const part = fields.filter((f) => f.looked && !f.looked.whole).length;
  return [
    seen && `Green cover seen on ${of(seen)}.`,
    once && (seen === 1 ? 'That field showed it on one pass only.' : `${once} of those ${seen} fields showed it on one pass only.`),
    none && `No green cover seen on ${of(none)}.`,
    unsure && `Not enough clear passes to say on ${of(unsure)}.`,
    part && `${of(part)} ${part === 1 ? 'was' : 'were'} looked at for only part of the time between the two crops, so the answer could change.`,
    defaults && `${of(defaults)} ${defaults === 1 ? 'uses' : 'use'} our default dates, because none were given.`,
  ].filter(Boolean);
}
