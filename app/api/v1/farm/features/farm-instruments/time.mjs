// =============================================================================
// farm-instruments/time.mjs: instants, farm-local days and daylight saving.
// -----------------------------------------------------------------------------
// A reading's time is stored in UTC. Its local day is the farm's own calendar day.
// A time written without an offset is read as the farm's wall clock: a time that the
// clocks skip in spring does not exist and is refused; a time that happens twice in
// autumn is ambiguous and is refused too. Write it with an offset (Z, +02:00) instead.
// Pure: no database, no clock except where `now` is passed.
// =============================================================================

const HOUR = 3_600_000;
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
  return Math.round((wall - Math.floor(ms / 1000) * 1000) / 60_000);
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
    const t = wallMs - o * 60_000;
    if (offsetMin(tz, t) === o) hits.add(t);
  }
  if (hits.size === 0) return { error: 'time_does_not_exist' };   // skipped when the clocks went forward
  if (hits.size > 1) return { error: 'time_ambiguous' };         // happened twice when the clocks went back
  return { ms: [...hits][0] };
}

const STAMP = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?$/i;
export const EARLIEST = Date.UTC(2000, 0, 1);

// '2026-07-01T06:00:00Z', '2026-07-01 06:00:00+02:00' or a farm wall time '2026-07-01 06:00'
// → { ms } | { error }. `now` bounds the future: up to a day ahead is allowed, for clocks set a little fast.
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
      ms = wall - sign * (oh * 60 + om) * 60_000;
    }
  } else {
    const w = fromWall(tz, wall);
    if (w.error) return w;
    ms = w.ms;
  }
  if (ms < EARLIEST) return { error: 'time_too_old' };
  if (ms > now + 24 * HOUR) return { error: 'time_in_future' };
  return { ms };
}

// 08:00 on a farm-local day → the instant, or null on a day the zone has no such time.
export function localTime(tz, day, hour) {
  const [y, mo, d] = day.split('-').map(Number);
  const w = fromWall(tz, Date.UTC(y, mo - 1, d, hour, 0, 0));
  return w.error ? null : w.ms;
}

export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
