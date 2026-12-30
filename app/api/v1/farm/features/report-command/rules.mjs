// =============================================================================
// report-command/rules.mjs: the morning view, worked out from what gather.mjs read.
// -----------------------------------------------------------------------------
// Pure: no database and no clock. `now` is always passed in.
//
// What needs action first comes first. No scores, no risk figures, no dollar amounts:
// every line is a fact we hold (an alert, a forecast warning, a reading's date, a
// failed scan, a farm with no fields), in words.
// =============================================================================

import { withNotice } from '../../copernicus-notice.mjs';

// Starting points, chosen for this feature (docs/features/report-command.md says why).
export const LIMITS = {
  morningHour: 6,     // "the previous morning" is 6:00 on the day before today
  staleDays: 21,      // no clear satellite reading for longer than this
  aheadDays: 3,       // weather warnings that start within this many days
  failedHours: 24,    // scans that failed within this many hours
  weekDays: 7,        // an alert open longer than this has waited "more than a week"
  listed: 200,        // lines kept per list; the counts are whole unless said otherwise
  reachHours: 48,     // a scheduled report's "new" may start at the last one, if it is this recent
};

export const CROP_KINDS = ['greenness-drop', 'below-minimum'];
export const WEATHER_KINDS = ['frost', 'heat', 'wind', 'rain'];

const DAY = 86_400_000;
const HOUR = 3_600_000;
const SEVERITY = { critical: 0, high: 1, medium: 2, low: 3 };
const LIVE = { open: 0, ack: 1 };
const sev = (a) => (Object.hasOwn(SEVERITY, a.severity) ? SEVERITY[a.severity] : 4);
const live = (a) => (Object.hasOwn(LIVE, a.status) ? LIVE[a.status] : 2);
const ms = (iso) => { const t = Date.parse(iso ?? ''); return Number.isFinite(t) ? t : null; };
const byName = (a, b) => a.farm.localeCompare(b.farm);

// --- time zones ---------------------------------------------------------------------
export function validZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
// A farm's time zone defaults to UTC when nobody set it, so UTC says nothing about the farm.
const isUtc = (tz) => /^(etc\/)?(utc|gmt|uct|zulu|universal|greenwich)$/i.test(tz);

// farms: [{ tz, forecastTz }] in the order they were added.
// → { tz, from: 'farms' | 'utc', n: farms using tz, set: farms with any time zone, of: all farms }
// The account's main time zone is the one most of its farms use: the farm's own setting,
// or the forecast service's for its place. A tie goes to the farm added first. With none,
// UTC, and the report says so.
export function mainZone(farms) {
  const seen = new Map();
  let set = 0;
  for (const f of farms) {
    const tz = [f.tz, f.forecastTz].find((z) => validZone(z) && !isUtc(z));
    if (tz) { set++; seen.set(tz, (seen.get(tz) ?? 0) + 1); }
  }
  let best = null;
  for (const [tz, n] of seen) if (!best || n > best.n) best = { tz, n };
  return best ? { tz: best.tz, from: 'farms', n: best.n, set, of: farms.length } : { tz: 'UTC', from: 'utc', n: 0, set: 0, of: farms.length };
}

// "Central Standard Time": the zone's name in words at instant t, not its code name.
export function zoneName(tz, t) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'long' }).formatToParts(new Date(t)).find((x) => x.type === 'timeZoneName')?.value ?? tz;
  } catch { return tz; }
}

// Where the times are from, in words, saying how many farms the zone really stands for.
export function zoneWords(zone, t) {
  if (zone.from !== 'farms') return 'UTC, because none of your farms has a time zone set';
  const whose = zone.n === zone.of ? (zone.of === 1 ? 'your farm' : `all ${zone.of} of your farms`) : `${zone.n} of your ${zone.of} farms`;
  const rest = zone.of - zone.set;
  return `${zoneName(zone.tz, t)}, the time zone of ${whose}${rest > 0 ? ` (${rest.toLocaleString('en-US')} ${rest === 1 ? 'farm has' : 'farms have'} no time zone set)` : ''}`;
}

function clock(t, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
  return p;
}
// How far the clock in tz is ahead of UTC at instant t, in ms.
const offset = (t, tz) => { const p = clock(t, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000; };

// The moment the clock in tz shows y-m-d at `hour`:00. Two passes settle a change of
// clocks between the guess and the answer.
function atLocal(y, m, d, hour, tz) {
  const wall = Date.UTC(y, m - 1, d, hour);
  let t = wall - offset(wall, tz);
  t = wall - offset(t, tz);
  return t;
}

// "Since the previous morning": 6:00 on the day before today, in tz. → Date
export function previousMorning(now, tz, hour = LIMITS.morningHour) {
  const p = clock(now.getTime(), tz);
  const y = new Date(Date.UTC(p.year, p.month - 1, p.day - 1));
  return new Date(atLocal(y.getUTCFullYear(), y.getUTCMonth() + 1, y.getUTCDate(), hour, tz));
}

// Where "new" starts. Normally the previous morning. When the last scheduled report of
// this kind was made earlier than that (a daily schedule set up before 6:00 AM), "new"
// starts there instead, so nothing opened between two scheduled reports is left out of
// both. A last report more than LIMITS.reachHours old is not followed back.
// → { since: Date, from: 'morning' | 'last_report' }
export function windowStart(morning, previous, now) {
  const p = ms(previous);
  if (p !== null && p < morning.getTime() && p >= now - LIMITS.reachHours * HOUR && p <= now) return { since: new Date(p), from: 'last_report' };
  return { since: morning, from: 'morning' };
}
// The window gather.mjs reads and compose() words, worked out once from the same inputs.
export function windowOf(farms, previous, now) {
  const zone = mainZone(farms);
  return { zone, ...windowStart(previousMorning(new Date(now), zone.tz), previous, now) };
}

// "Dec 18, 6:00 AM CST"
export const when = (iso, tz) => new Date(iso).toLocaleString('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });

// --- order: what needs action first ----------------------------------------------------
// New alerts: still live before closed, not yet seen before seen, most severe, newest.
export const byNews = (a, b) => live(a) - live(b) || sev(a) - sev(b) || ms(b.opened) - ms(a.opened) || byName(a, b);
// Open alerts: nobody has looked before seen, most severe, waiting longest.
export const byWaiting = (a, b) => live(a) - live(b) || sev(a) - sev(b) || ms(a.opened) - ms(b.opened) || byName(a, b);
// Weather: under way or starting soonest, then the more severe. An unknown start counts as now.
export const bySoonest = (now) => (a, b) => (ms(a.start) ?? now) - (ms(b.start) ?? now) || sev(a) - sev(b) || (ms(a.end) ?? Infinity) - (ms(b.end) ?? Infinity);
// Readings: never read first, then the oldest newest reading.
export const byStaleness = (a, b) => (a.newest === null) !== (b.newest === null) ? (a.newest === null ? -1 : 1) : (ms(a.newest) ?? 0) - (ms(b.newest) ?? 0) || byName(a, b);
// Failed scans: the most recent first.
export const byRecent = (a, b) => ms(b.at) - ms(a.at) || byName(a, b);

// How long an alert has been open → 'over_week' | 'over_day' | 'under_day'
export const AGES = ['over_week', 'over_day', 'under_day'];
export function ageOf(opened, now) {
  const d = (now - ms(opened)) / DAY;
  return d > LIMITS.weekDays ? 'over_week' : d >= 1 ? 'over_day' : 'under_day';
}

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const NAMED = 10;
const some = (names) => (names.length > NAMED ? `${names.slice(0, NAMED).join(', ')} and ${names.length - NAMED} more` : names.join(', '));

// g: what gather() returns, as of `now` (ms). ids: keep farm ids on each line, for the
// signed-in page; a stored report never holds them (outsiders read it by shared link).
// A count is null when nothing was checked (not in the plan, no current forecast): an
// unknown is never shown as zero.
// → the body, or null when the account has no active farm.
export function compose(g, { now, ids = false }) {
  if (!g.farms.length) return null;
  const { zone, since, from: sinceFrom } = windowOf(g.farms, g.previous ?? null, now);
  const { tz } = zone;
  const farms = new Map(g.farms.map((f) => [f.id, f]));
  const at = (f) => (ids ? { farm: f.name, farm_id: f.id } : { farm: f.name });

  // Each alert only where this customer's own features give it for that farm.
  const alerts = g.alerts.filter((a) => {
    const f = farms.get(a.farmId);
    return f && (CROP_KINDS.includes(a.category) ? f.alertsOn : WEATHER_KINDS.includes(a.category) ? f.weatherOn : false);
  }).map((a) => ({ ...a, f: farms.get(a.farmId) }));
  const line = (a) => ({ ...at(a.f), title: a.title, severity: a.severity, status: a.status, opened: a.opened });

  const fresh = alerts.filter((a) => ms(a.opened) >= since.getTime()).map(line).sort(byNews);

  const waiting = alerts.filter((a) => Object.hasOwn(LIVE, a.status) && !WEATHER_KINDS.includes(a.category)).map(line).sort(byWaiting);
  const open = AGES.map((age) => ({ age, alerts: waiting.filter((a) => ageOf(a.opened, now) === age) }));

  const ahead = now + LIMITS.aheadDays * DAY;
  const warnings = alerts.filter((a) => Object.hasOwn(LIVE, a.status) && WEATHER_KINDS.includes(a.category)
    && (ms(a.end) === null || ms(a.end) > now) && (ms(a.start) === null || ms(a.start) < ahead))
    .map((a) => ({ f: a.f, title: a.title, severity: a.severity, start: ms(a.start) === null ? null : a.start, end: ms(a.end) === null ? null : a.end }))
    .sort(bySoonest(now));
  const weather = [];
  for (const w of warnings) {
    let farm = weather.find((x) => x.f === w.f);
    if (!farm) weather.push(farm = { f: w.f, warnings: [] });
    farm.warnings.push({ title: w.title, severity: w.severity, start: w.start, end: w.end });
  }

  const failed = g.scans.filter((s) => farms.has(s.farmId) && ms(s.at) > now - LIMITS.failedHours * HOUR && ms(s.at) <= now)
    .map((s) => ({ ...at(farms.get(s.farmId)), scan: s.scan, at: s.at })).sort(byRecent);

  const checked = g.farms.filter((f) => f.cropOn && f.zones > 0);
  const stale = checked.filter((f) => f.newest === null || ms(f.newest) < now - LIMITS.staleDays * DAY)
    .map((f) => ({ ...at(f), newest: f.newest, days: f.newest === null ? null : Math.floor((now - ms(f.newest)) / DAY) })).sort(byStaleness);

  const bare = g.farms.filter((f) => f.zones === 0).map((f) => at(f)).sort(byName);

  // What was really looked at. A farm is covered for weather only with weather warnings
  // in its plan and a forecast from the last 12 hours.
  const alertsIn = g.farms.filter((f) => f.alertsOn);
  const weatherIn = g.farms.filter((f) => f.weatherOn);
  const covered = weatherIn.filter((f) => f.forecast === 'fresh');
  const kinds = [alertsIn.length > 0 && 'crop', weatherIn.length > 0 && 'weather'].filter(Boolean).join(' or ');

  const counts = {
    new_alerts: kinds ? fresh.length : null,
    weather: warnings.length > 0 || covered.length > 0 ? warnings.length : null,
    open_alerts: alertsIn.length ? waiting.length : null,
    failed_scans: failed.length,
    no_recent_reading: checked.length ? stale.length : null,
    no_zones: bare.length,
  };
  const capped = !!g.alertsCapped;

  // --- what is missing, in words ------------------------------------------------------
  const missing = [];
  const names = (pick) => g.farms.filter(pick).map((f) => f.name);
  if (g.capped) missing.push(`Only the first ${g.limit} active farms are looked at.`);
  if (capped) missing.push(`There are more than ${(g.alertLimit ?? 0).toLocaleString('en-US')} crop and weather alerts. Only the newest ${(g.alertLimit ?? 0).toLocaleString('en-US')} are looked at, so the alert counts here are lower than the real ones and the oldest open alerts may be left out.`);
  const noCrop = names((f) => !f.cropOn);
  if (noCrop.length) missing.push(`Satellite readings are not part of your plan for ${some(noCrop)}, so how old their readings are is not checked.`);
  const noAlerts = names((f) => !f.alertsOn);
  if (noAlerts.length) missing.push(`Crop alerts are not part of your plan for ${some(noAlerts)}, so none are listed for them.`);
  const noWeather = names((f) => !f.weatherOn);
  if (noWeather.length) missing.push(`Weather warnings are not part of your plan for ${some(noWeather)}.`);
  const abroad = names((f) => f.weatherOn && f.forecast === 'unsupported');
  if (abroad.length) missing.push(`No weather warnings for ${some(abroad)}: the forecast we use covers the United States only.`);
  const none = names((f) => f.weatherOn && f.forecast === 'none');
  if (none.length) missing.push(`We have no forecast yet for ${some(none)}, so no weather warnings are listed for them.`);
  const old = names((f) => f.weatherOn && f.forecast === 'old');
  if (old.length) missing.push(`Weather warnings have stopped for ${some(old)}: our newest forecast for them is more than 12 hours old.`);
  missing.push('Alerts made by other features, for example livestock alerts, are not listed here. The alerts page shows them.');
  const lists = { 'new alerts': [fresh, true], 'open alerts': [waiting, true], 'weather warnings': [warnings, true], 'failed scans': [failed, false], 'farms with no recent reading': [stale, false], 'farms with no fields': [bare, false] };
  for (const [what, [rows, isAlert]] of Object.entries(lists)) {
    if (rows.length > LIMITS.listed) missing.push(capped && isAlert ? `Only the first ${LIMITS.listed} ${what} are listed.` : `Only the first ${LIMITS.listed} ${what} are listed; all ${rows.length.toLocaleString('en-US')} are counted.`);
  }
  const cut = (rows) => rows.slice(0, LIMITS.listed);

  // --- the counts in words: these are what the scheduled email carries -----------------
  const n = (count, one) => `${capped ? 'At least ' : ''}${plural(count, one)}`;
  const notFor = (inside) => { const out = g.farms.filter((f) => !inside.includes(f)).map((f) => f.name); return out.length ? `; not checked for ${some(out)}` : ''; };
  const sinceWords = when(since, tz);
  const highlights = [
    counts.new_alerts === null ? 'New alerts are not checked: crop alerts and weather warnings are not part of your plan.'
      : counts.new_alerts ? `${n(counts.new_alerts, `new ${kinds} alert`)} since ${sinceWords}.` : `No new ${kinds} alerts since ${sinceWords}.`,
    counts.weather === null
      ? (weatherIn.length ? 'Weather warnings are not checked: we hold no current forecast for any of your farms.' : 'Weather warnings are not checked: they are not part of your plan.')
      : counts.weather ? `${n(counts.weather, 'weather warning')} for the next ${LIMITS.aheadDays} days${notFor(covered)}.`
        : covered.length === g.farms.length ? `No weather warnings for the next ${LIMITS.aheadDays} days.`
          : `No weather warnings for the next ${LIMITS.aheadDays} days on the ${plural(covered.length, 'farm')} with a current forecast${notFor(covered)}.`,
    counts.open_alerts === null ? 'Crop alerts are not checked: they are not part of your plan.'
      : counts.open_alerts ? `${n(counts.open_alerts, 'crop alert')} still open, ${open[0].alerts.length.toLocaleString('en-US')} of them for more than a week${notFor(alertsIn)}.`
        : `No crop alerts are open${notFor(alertsIn)}.`,
    counts.failed_scans ? `${plural(counts.failed_scans, 'scan')} failed in the last day.` : 'No scans failed in the last day.',
    counts.no_recent_reading === null ? 'Satellite readings are not checked: no farm has both readings in its plan and fields drawn.'
      : counts.no_recent_reading ? `${plural(counts.no_recent_reading, 'farm')} with no clear satellite reading in ${LIMITS.staleDays} days.`
        : `${checked.length === 1 ? 'The one farm checked has' : `All ${checked.length.toLocaleString('en-US')} farms checked have`} a clear satellite reading from the last ${LIMITS.staleDays} days.`,
    counts.no_zones ? `${plural(counts.no_zones, 'farm')} with no fields drawn.` : 'Every farm has fields drawn.',
  ];

  const sources = [
    alerts.some((a) => CROP_KINDS.includes(a.category)) && 'Crop alerts: raised by Report.Farm when two clear satellite passes in a row show a field lower than before. They cannot say why greenness fell.',
    (warnings.length > 0 || alerts.some((a) => WEATHER_KINDS.includes(a.category))) && 'Weather warnings: from National Weather Service forecasts. A forecast, not a record of what happened.',
    checked.length > 0 && withNotice('Satellite readings: greenness (NDVI) from free Copernicus Sentinel-2 images. Cloudy passes give no reading.', checked.map((f) => f.newest)),
    'Scans and fields: Report.Farm\'s own records of each scan run and of the fields drawn on each farm.',
  ].filter(Boolean);

  const zoneText = zoneWords(zone, now);
  const method = [
    sinceFrom === 'last_report'
      ? `"New" means opened since ${sinceWords}, when the last scheduled report was made. That was earlier than 6:00 AM yesterday, so the window starts there and nothing falls between two reports. Times are in ${zoneText}.`
      : `"Since the previous morning" means since 6:00 AM yesterday in ${zoneText}. All times here are in that time zone.`,
    'Open crop alerts are grouped by how long they have been open. Within each group, the ones nobody has marked as seen come first, then the more severe, then the ones waiting longest.',
    `Weather warnings are listed while they are under way or when they start within the next ${LIMITS.aheadDays} days. They appear with their farm, and not again among the open alerts. A farm is checked for weather only when we hold a forecast for it from the last 12 hours.`,
    `A farm has no recent reading when the newest clear satellite reading of any of its fields is more than ${LIMITS.staleDays} days old, or it has none yet. ${LIMITS.staleDays} days is our starting point, not a tested limit.`,
    `Failed scans are scan runs that ended in failure in the last ${LIMITS.failedHours} hours.`,
    'Only crop alerts and weather warnings are listed. Where something was not checked, the count shows a dash, not a zero. There are no scores, risk figures or dollar amounts here.',
  ];

  return {
    account: g.account ?? null, as_of: new Date(now).toISOString(), tz, tz_from: zone.from, zone_words: zoneText,
    since: since.toISOString(), since_from: sinceFrom, farms: g.farms.length,
    counts, alerts_capped: capped,
    new_alerts: cut(fresh),
    weather: cut(weather).map(({ f, warnings: w }) => ({ ...at(f), warnings: w })),
    open_alerts: open.map((o) => ({ age: o.age, count: o.alerts.length, alerts: cut(o.alerts) })),
    failed_scans: cut(failed),
    no_recent_reading: cut(stale),
    no_zones: cut(bare),
    highlights, missing, sources, method,
  };
}
