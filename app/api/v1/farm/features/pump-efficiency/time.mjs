// =============================================================================
// pump-efficiency/time.mjs: farm-local days, clock times and daylight saving.
// -----------------------------------------------------------------------------
// The same rules as farm-instruments/time.mjs (features may not import from each other's
// folders; keep the two alike): a time without an offset is the farm's wall clock; a time
// the clocks skip in spring does not exist, and one that happens twice in autumn is
// ambiguous. Both are refused rather than guessed.
// Pure: no database, no clock except where `now` is passed.
// =============================================================================

const MIN = 60_000;
const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
const formats = new Map();

function fmt(tz) {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    if (formats.size > 200) formats.clear();
    formats.set(tz, f);
  }
  return f;
}

export function validZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { fmt(tz); return true; } catch { return false; }
}

function parts(tz, ms) {
  const p = {};
  for (const x of fmt(tz).formatToParts(new Date(ms))) p[x.type] = x.value;
  return p;
}

// Minutes the zone is ahead of UTC at an instant.
export function offsetMin(tz, ms) {
  const p = parts(tz, ms);
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((wall - Math.floor(ms / 1000) * 1000) / MIN);
}

// 'YYYY-MM-DD' of an instant on the farm's calendar.
export function localDay(tz, ms) {
  const p = parts(tz, ms);
  return `${p.year}-${p.month}-${p.day}`;
}

// A wall-clock time (given as if it were UTC) → the instant, or why it cannot be one.
export function fromWall(tz, wallMs) {
  const offsets = new Set([offsetMin(tz, wallMs - 14 * HOUR), offsetMin(tz, wallMs), offsetMin(tz, wallMs + 14 * HOUR)]);
  const hits = new Set();
  for (const o of offsets) {
    const t = wallMs - o * MIN;
    if (offsetMin(tz, t) === o) hits.add(t);
  }
  if (hits.size === 0) return { error: 'time_does_not_exist' };
  if (hits.size > 1) return { error: 'time_ambiguous' };
  return { ms: [...hits][0] };
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/i;
export const EARLIEST = Date.UTC(2000, 0, 1);

// '2026-07-01T06:00Z', '2026-07-01T06:00:00-05:00' or a farm wall time '2026-07-01T06:00'
// → { ms } | { error }. Up to a day ahead of `now` is allowed, for clocks set a little fast.
export function parseStamp(text, tz, now = Date.now()) {
  const m = STAMP.exec(String(text ?? '').trim());
  if (!m) return { error: 'invalid_time' };
  const [, y, mo, d, h, mi, s = '0', zone] = m;
  const wall = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  const back = new Date(wall);
  if (back.getUTCFullYear() !== +y || back.getUTCMonth() !== +mo - 1 || back.getUTCDate() !== +d || +h > 23 || +mi > 59 || +s > 59) return { error: 'invalid_time' };
  let ms;
  if (zone) {
    if (/^z$/i.test(zone)) ms = wall;
    else {
      const sign = zone[0] === '-' ? -1 : 1;
      const digits = zone.slice(1).replace(':', '');
      const oh = +digits.slice(0, 2); const om = +digits.slice(2);
      if (oh > 14 || om > 59) return { error: 'invalid_time' };
      ms = wall - sign * (oh * 60 + om) * MIN;
    }
  } else {
    const w = fromWall(tz, wall);
    if (w.error) return w;
    ms = w.ms;
  }
  if (ms < EARLIEST) return { error: 'time_too_old' };
  if (ms > now + DAY) return { error: 'time_in_future' };
  return { ms };
}

export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
// Days from a to b ('YYYY-MM-DD'), b − a.
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
// The Monday on or before a day.
export const mondayOf = (day) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

// 'YYYY-MM-DD HH:MM' on the farm's clock, for showing a time the way it was entered.
export function wallText(tz, ms) {
  const p = parts(tz, ms);
  return `${p.year}-${p.month}-${p.day} ${String(+p.hour % 24).padStart(2, '0')}:${p.minute}`;
}

export function todayIn(tz, now = Date.now()) {
  try { return localDay(tz, now); } catch { return new Date(now).toISOString().slice(0, 10); }
}
