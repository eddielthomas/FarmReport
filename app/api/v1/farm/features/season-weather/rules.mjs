// =============================================================================
// season-weather/rules.mjs: the season so far, from a stored series of days.
// -----------------------------------------------------------------------------
// Pure: no database, no network, no clock.
//
// A series: { from: 'YYYY-MM-DD', tmax_c: [], tmin_c: [], rain_mm: [] }. Position i is
// the day `from` + i. A value may be null, and null means "the source does not say",
// never zero. A day counts only when it has all three.
// =============================================================================

// How each crop's degree days are counted, from North Dakota State University's NDAWN
// (ndawn.ndsu.nodak.edu/help-<crop>-growing-degree-days.html). The day's high and low
// are each held between the base and the cap, averaged, and the base is taken off.
// Wheat and barley have a lower cap until the crop has gathered `until` degree days.
export const CROPS = {
  corn: { label: 'Corn', base_f: 50, cap_f: 86 },
  soybean: { label: 'Soybeans', base_f: 50, cap_f: 86 },
  sugarbeet: { label: 'Sugarbeets', base_f: 34, cap_f: 86 },
  sunflower: { label: 'Sunflowers', base_f: 44, cap_f: null },
  canola: { label: 'Canola', base_f: 41, cap_f: null },
  wheat: { label: 'Wheat', base_f: 32, cap_f: 95, early: { cap_f: 70, until: 395 } },
  barley: { label: 'Barley', base_f: 32, cap_f: 95, early: { cap_f: 70, until: 384 } },
};
export const DEFAULTS = { season_start: '04-01', crop: 'corn' };

// Starting points of our own, not measured. docs/features/season-weather.md says why.
export const RAIN_DAY_IN = 0.25;   // a "real rain": this much or more in one day
export const YEARS = 10;           // how far back "usual" looks
export const MIN_YEARS = 5;        // fewer whole years than this is not a "usual"
export const MAX_MISSING = 0.1;    // a season missing more of its days than this is not added up
export const HISTORY_YEARS = 12;   // kept: ten seasons back, for a season that began last year, and a year to spare
export const REVISE_DAYS = 120;    // the source replaces its first figures with final ones within a few months
export const STALE_H = 48;         // hours without an answer from the source: two missed daily refreshes
export const BEHIND_DAYS = 5;      // the source is normally two to three days behind; more than this is said on the page

const DAY = 86_400_000;
const KEYS = ['tmax_c', 'tmin_c', 'rain_mm'];
export const dayNum = (d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / DAY;
export const dayStr = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const toF = (c) => c * 9 / 5 + 32;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// 'MM-DD' that exists every year (so not Feb 29).
export const validStart = (s) => typeof s === 'string' && /^\d\d-\d\d$/.test(s)
  && new Date(Date.UTC(2023, Number(s.slice(0, 2)) - 1, Number(s.slice(3)))).toISOString().slice(5, 10) === s;

// The date at the farm by the sun, which is how the source counts its days.
export const localDate = (now, lon) => dayStr(Math.floor((now + Math.round(lon / 15) * 3_600_000) / DAY));

// The latest start of a season on or before today: '04-01' on 2026-03-10 → '2025-04-01'.
export const seasonStart = (today, mmdd) => `${Number(today.slice(0, 4)) - (today.slice(5) >= mmdd ? 0 : 1)}-${mmdd}`;

// The same day k years earlier. Feb 29 becomes Feb 28.
export function yearsBefore(date, k) {
  const y = Number(date.slice(0, 4)) - k; const md = date.slice(5);
  return `${y}-${md === '02-29' && !leap(y) ? '02-28' : md}`;
}

// One day's degree days. `soFar` is what the crop had gathered before this day.
export function gddDay(highF, lowF, crop, soFar = 0) {
  const cap = crop.early && soFar < crop.early.until ? crop.early.cap_f : crop.cap_f ?? Infinity;
  const hold = (t) => Math.min(Math.max(t, crop.base_f), cap);
  return (hold(highF) + hold(lowF)) / 2 - crop.base_f;
}

const size = (s) => s?.rain_mm?.length ?? 0;
const value = (s, key, n) => { const i = n - dayNum(s.from); return i >= 0 && i < size(s) ? s[key][i] ?? null : null; };
// → { high, low, rain } in °F and inches, or null when any of the three is missing.
function day(s, n) {
  const [hi, lo, rain] = KEYS.map((k) => value(s, k, n));
  return hi == null || lo == null || rain == null ? null : { high: toF(hi), low: toF(lo), rain: rain / 25.4 };
}

// The latest day with data, not after `upTo`. → a day number, or null.
function lastKnown(s, upTo) {
  if (!size(s)) return null;
  const first = dayNum(s.from);
  for (let n = Math.min(upTo, first + size(s) - 1); n >= first; n--) if (day(s, n)) return n;
  return null;
}

// Rain and degree days from day a to day b. Days whose month and day are in `skip` are
// left out. → null when any other day is missing: a total with a hole in it is not a total.
function totals(s, a, b, crop, skip) {
  let rain = 0; let gdd = 0;
  for (let n = a; n <= b; n++) {
    if (skip.has(dayStr(n).slice(5))) continue;
    const d = day(s, n);
    if (!d) return null;
    rain += d.rain; gdd += gddDay(d.high, d.low, crop, gdd);
  }
  return { rain, gdd };
}

// Days since a real rain, counted back from day n (the latest day we have, not today:
// the page says which day it counts to, and how many days after it are not in yet). → { days, last_rain, exact }.
// exact is false when a day without data, or the start of the series, came before any
// rain: then it has been at least that many days, and we cannot say more.
export function drySpell(s, n) {
  for (let k = 0; ; k++) {
    const d = day(s, n - k);
    if (!d) return { days: k, last_rain: null, exact: false };
    if (d.rain >= RAIN_DAY_IN - 1e-9) return { days: k, last_rain: dayStr(n - k), exact: true };
  }
}

// The season so far, and the same dates in the ten years before.
//   today: 'YYYY-MM-DD' at the farm. season_start: 'MM-DD'. crop: a key of CROPS.
// Everything we cannot work out is null.
export function summarize(s, { today, season_start, crop: key }) {
  const crop = CROPS[key];
  const start = seasonStart(today, season_start);
  const out = {
    today, season: { start, through: null, days: 0, missing_days: 0 }, as_of: null, behind_days: null, compared_years: 0, years_back: YEARS,
    rain: { total_in: null, usual_in: null }, gdd: { total: null, usual: null }, dry: null,
  };
  const last = lastKnown(s, dayNum(today));
  if (last === null) return out;
  out.as_of = dayStr(last);
  out.behind_days = dayNum(today) - last;   // days up to today the source has not given yet: rain on them is not in any number here
  const before = (k) => dayNum(yearsBefore(out.as_of, k));

  const spell = drySpell(s, last);
  const spells = [];
  for (let k = 1; k <= YEARS; k++) { const p = drySpell(s, before(k)); if (p.exact) spells.push(p.days); }
  out.dry = { ...spell, usual_days: spells.length >= MIN_YEARS ? Math.round(mean(spells)) : null, years: spells.length };

  const first = dayNum(start);
  if (last < first) return out;   // the season has begun; its first days have not arrived yet
  const missing = new Set();
  for (let n = first; n <= last; n++) if (!day(s, n)) missing.add(dayStr(n).slice(5));
  const span = last - first + 1;
  out.season = { start, through: out.as_of, days: span - missing.size, missing_days: missing.size };
  if (missing.size > span * MAX_MISSING) return out;

  const now = totals(s, first, last, crop, missing);
  const past = [];
  for (let k = 1; k <= YEARS; k++) { const t = totals(s, dayNum(yearsBefore(start, k)), before(k), crop, missing); if (t) past.push(t); }
  const usual = past.length >= MIN_YEARS;
  out.compared_years = past.length;
  out.rain = { total_in: Number(now.rain.toFixed(2)), usual_in: usual ? Number(mean(past.map((t) => t.rain)).toFixed(2)) : null };
  out.gdd = { total: Math.round(now.gdd), usual: usual ? Math.round(mean(past.map((t) => t.gdd))) : null };
  return out;
}

// What the page says about the data, first match wins:
//   no_location  the farm has no outline, so there is nowhere to ask about
//   paused       the capability is paused: what is stored is shown, nothing new is fetched
//   unavailable  nothing stored for this place
//   stale        the source has not answered for more than STALE_H hours
//   behind       it answers, but its latest day is more than BEHIND_DAYS before today
//   ok
export function statusOf({ located, updating, stored, fetchedAgoH, behindDays }) {
  if (!located) return 'no_location';
  if (!updating) return 'paused';
  if (!stored) return 'unavailable';
  if (typeof fetchedAgoH !== 'number' || !(fetchedAgoH <= STALE_H)) return 'stale';
  if (behindDays != null && behindDays > BEHIND_DAYS) return 'behind';
  return 'ok';
}

// Lays a newer stretch over a stored series. Where the newer one has no value, the
// stored one stays: a day the source knew yesterday is not forgotten today.
export function merge(old, fresh) {
  if (!size(old)) return fresh;
  const a = Math.min(dayNum(old.from), dayNum(fresh.from));
  const b = Math.max(dayNum(old.from) + size(old), dayNum(fresh.from) + size(fresh));
  const out = { from: dayStr(a) };
  for (const key of KEYS) { out[key] = []; for (let n = a; n < b; n++) out[key].push(value(fresh, key, n) ?? value(old, key, n)); }
  return out;
}

// Drops the days older than we keep, so a farm's series does not grow year after year.
export function trim(s, today) {
  const first = dayNum(`${Number(today.slice(0, 4)) - HISTORY_YEARS}-01-01`);
  const cut = first - dayNum(s.from);
  if (cut <= 0) return s;
  const out = { from: dayStr(first) };
  for (const key of KEYS) out[key] = s[key].slice(cut);
  return out;
}

// The first day to ask the source for: all of it the first time, afterwards only the
// months it may still revise and the days since.
export function askFrom(s, today) {
  const all = `${Number(today.slice(0, 4)) - HISTORY_YEARS}-01-01`;
  const last = lastKnown(s, dayNum(today));
  if (last === null || s.from > all) return all;
  return dayStr(Math.max(dayNum(s.from), last - REVISE_DAYS));
}
