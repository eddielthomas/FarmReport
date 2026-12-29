// Repair times on the farm's clock. The form takes a date and time as the farm's wall clock
// (farm.farm_profile.timezone, sent by the API as `time_zone`) and sends the instant in UTC;
// the list shows stored instants on the farm's clock again, with the zone named. Daylight
// saving is handled as farm-instruments does it (api/v1/farm/features/farm-instruments/
// time.mjs): a time the clocks skip in spring does not exist, and a time that happens twice
// in autumn is ambiguous; both are refused rather than guessed.
// Pure: no clock, no network.

const MIN = 60_000;
const HOUR = 60 * MIN;
const formats = new Map<string, Intl.DateTimeFormat>();

function wallFormat(tz: string): Intl.DateTimeFormat {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formats.set(tz, f);
  }
  return f;
}

// A zone the browser knows, or UTC.
export function farmZone(tz: string | null | undefined): string {
  if (typeof tz !== 'string' || !tz) return 'UTC';
  try { wallFormat(tz); return tz; } catch { return 'UTC'; }
}

// Minutes the zone is ahead of UTC at an instant.
function offsetMin(tz: string, ms: number): number {
  const p: Record<string, string> = {};
  for (const x of wallFormat(tz).formatToParts(new Date(ms))) p[x.type] = x.value;
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((wall - Math.floor(ms / 1000) * 1000) / MIN);
}

export type WallError = 'invalid_time' | 'time_does_not_exist' | 'time_ambiguous';

// 'YYYY-MM-DDTHH:mm' (a datetime-local value) on the farm's clock → the instant as ISO UTC.
export function wallToIso(local: string, tz: string): { iso: string } | { error: WallError } {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(local ?? '');
  if (!m) return { error: 'invalid_time' };
  const [y, mo, d, h, mi, s] = [+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] ?? 0)];
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(wall);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) return { error: 'invalid_time' };
  const zone = farmZone(tz);
  const offsets = new Set([offsetMin(zone, wall - 14 * HOUR), offsetMin(zone, wall), offsetMin(zone, wall + 14 * HOUR)]);
  const hits = new Set<number>();
  for (const o of offsets) {
    const t = wall - o * MIN;
    if (offsetMin(zone, t) === o) hits.add(t);
  }
  if (hits.size === 0) return { error: 'time_does_not_exist' };
  if (hits.size > 1) return { error: 'time_ambiguous' };
  return { iso: new Date([...hits][0]).toISOString() };
}

// "Mar 8, 2026, 1:30 AM CST": the instant on the farm's clock, with the zone's short name.
export function showAt(iso: string, tz: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: farmZone(tz), month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
}

// "Mar 8, 2026": the farm's calendar day of an instant.
export function showDay(iso: string, tz: string): string {
  return new Date(iso).toLocaleDateString('en-US', { timeZone: farmZone(tz), month: 'short', day: 'numeric', year: 'numeric' });
}

export function wallWords(e: WallError): string {
  if (e === 'time_does_not_exist') return "That time doesn't exist on the farm's clock: the clocks went forward then. Pick a time an hour later.";
  if (e === 'time_ambiguous') return "That time happened twice on the farm's clock, when the clocks went back. Pick a time just before or after that hour.";
  return 'Enter a date and time.';
}
