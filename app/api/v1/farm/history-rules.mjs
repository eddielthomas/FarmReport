// =============================================================================
// history-rules.mjs: how far back greenness goes. Pure rules, no database.
// -----------------------------------------------------------------------------
// A plan's limits may hold `history_years`. Readings before the first year it covers
// are kept but never shown. The same rule is in SQL as platform.history_from()
// (370_history.sql), which every read uses; tests check the two agree.
//
// A plan with history_years = N shows this year and the N whole years before it:
// on Dec 19 2026, N = 2 shows 2024, 2025 and 2026. Whole years, so the line on the
// page can say "2023 and earlier are not in your plan", and never less than N years.
// =============================================================================

// The first day of the free Sentinel-2 L2A collection the crop reader searches
// (Earth Search, element84). The catalogue's own extent says 2015-06-27, but asked
// for the oldest items over US farmland it answers January 2017 (checked 2026-12-19).
export const EARLIEST_IMAGERY = '2017-01-01';
export const EARLIEST_YEAR = 2017;

const yearOf = (d) => new Date(d).getUTCFullYear();
const DAY = 86_400_000;
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

// The plan's limit as a number of whole years, or null for no limit.
export function historyYears(limits) {
  const n = limits?.history_years;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Math.min(1000, Math.max(0, Math.floor(n)));
}

// The first year a plan shows, or null when it shows everything.
export function firstShownYear(limits, now = Date.now()) {
  const n = historyYears(limits);
  return n === null ? null : yearOf(now) - n;
}

// The first year worth reading back to for a plan: its limit, but never before the
// imagery exists.
export const firstReadYear = (limits, now = Date.now()) =>
  Math.max(EARLIEST_YEAR, firstShownYear(limits, now) ?? EARLIEST_YEAR);

// The past seasons to read for one zone, newest first: one calendar year each, from
// January 1 up to the day before the zone's first stored reading (what the daily scan
// already read is not read again). → [{ season, start, end }] with YYYY-MM-DD dates.
export function seasonsToRead({ firstReading, fromYear }) {
  if (!firstReading) return [];
  const until = Date.parse(firstReading);
  if (!Number.isFinite(until)) return [];
  const dayBefore = ymd(Date.parse(ymd(until)) - DAY);
  const out = [];
  for (let y = yearOf(until); y >= Math.max(fromYear, EARLIEST_YEAR); y--) {
    const start = `${y}-01-01`;
    const end = dayBefore < `${y}-12-31` ? dayBefore : `${y}-12-31`;
    if (end >= start) out.push({ season: y, start, end });
  }
  return out;
}

// How many zone-seasons may start now: the hourly budget less what started in the
// last hour. Never negative.
export const budgetLeft = (perHour, startedLastHour) => Math.max(0, Math.floor(perHour) - Math.max(0, startedLastHour));

// One farm's progress, for the line on the crop-health panel.
// chunks: [{ season, status: 'pending'|'running'|'done'|'failed', readings?, errors? }],
// one per zone and season. `first` is the plan's first shown year (null: no limit); when
// it is not given it is worked out from `limits`. Only seasons the plan shows count.
// → null when nothing has been planned yet, else
//   { read_from, read_to }     the unbroken run of years read for every field, newest back (or nulls)
//   { some_from, some_to }     the same run, counting a year read for at least one field
//   in_progress                the newest season being read now, or null
//   waiting                    how many seasons are waiting their turn
//   failed                     seasons that could not be read, newest first
//   partial                    seasons read, but with passes that could not be read
//   no_clear                   seasons read that gave no clear pass at all
//   hidden_through             the last year the plan hides, or null
export function progress(chunks, { limits, first: given, now = Date.now() } = {}) {
  const first = given !== undefined ? given : firstShownYear(limits, now);
  const hidden = first !== null && first > EARLIEST_YEAR ? first - 1 : null;
  const shown = chunks.filter((c) => first === null || c.season >= first);
  if (!shown.length) return null;
  const by = new Map();
  for (const c of shown) by.set(c.season, [...(by.get(c.season) ?? []), c]);
  // A season is read when every zone's part of it is; one still running or waiting
  // keeps it open; one that failed with the rest done marks it failed.
  const state = (list) => {
    const s = new Set(list.map((c) => c.status));
    return s.has('running') ? 'running' : s.has('pending') ? 'pending' : s.has('failed') ? 'failed' : 'done';
  };
  const seasons = [...by.keys()].sort((a, b) => b - a);
  const newestPlanned = seasons[0];
  // Years after the newest planned season were read by the daily scan.
  const run = (ok) => {
    let from = null; let to = null;
    for (let y = yearOf(now); y >= (first ?? EARLIEST_YEAR) && y >= EARLIEST_YEAR; y--) {
      if (!(y > newestPlanned || (by.has(y) && ok(by.get(y))))) break;
      to ??= y; from = y;
    }
    return [from, to];
  };
  const [readFrom, readTo] = run((list) => state(list) === 'done');
  const [someFrom, someTo] = run((list) => list.some((c) => c.status === 'done'));
  const states = seasons.map((y) => [y, state(by.get(y))]);
  const done = states.filter(([, s]) => s === 'done').map(([y]) => y);
  return {
    read_from: readFrom, read_to: readTo, some_from: someFrom, some_to: someTo,
    in_progress: states.find(([, s]) => s === 'running')?.[0] ?? null,
    waiting: states.filter(([, s]) => s === 'pending').length,
    failed: states.filter(([, s]) => s === 'failed').map(([y]) => y),
    partial: done.filter((y) => by.get(y).some((c) => (c.errors ?? 0) > 0)),
    no_clear: done.filter((y) => by.get(y).every((c) => c.readings === 0)),
    hidden_through: hidden,
  };
}
