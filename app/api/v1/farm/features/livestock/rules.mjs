// =============================================================================
// livestock/rules.mjs: heat stress for animals from an hourly forecast, and the
// greenness trend of a pasture. Pure: no database, no network, no clock.
// -----------------------------------------------------------------------------
// The temperature-humidity index (THI) in the form the US weather service published
// for livestock (NOAA 1976), which NRC (1971) and Clemson's LPHSI (1990) also use:
//
//     THI = Tf - (0.55 - 0.0055 x RH) x (Tf - 58)      Tf: air temperature in °F, RH: percent
//
// The levels were published per kind of animal, in whole numbers, so the index is
// rounded to a whole number before it is compared. The sources are quoted in
// docs/features/livestock.md. Only animals with a published level are listed here.
//
// An hour with no temperature or no humidity has no index. It is never counted as safe.
// =============================================================================

const H = 3_600_000;
const DAY = 24 * H;
export const LEAD_H = 72;     // warn this far ahead; forecasts beyond it move too much
export const GAP_H = 24;      // hot afternoons on days in a row are one spell
export const MARGIN = 2;      // a warning is withdrawn only when the forecast is this far below the first level

const SMALL_RUMINANT = [
  { key: 'moderate', name: 'Moderate', from: 82, high: false },
  { key: 'severe', name: 'Severe', from: 84, high: true },
  { key: 'extreme', name: 'Extreme', from: 86, high: true },
];
// `from`: the level begins at this index. `high`: shown as serious in the alert list.
export const SPECIES = {
  beef: { name: 'Beef cattle', animals: 'beef cattle', scale: 'Livestock Weather Safety Index', levels: [
    { key: 'alert', name: 'Alert', from: 75, high: false },
    { key: 'danger', name: 'Danger', from: 79, high: true },
    { key: 'emergency', name: 'Emergency', from: 84, high: true },
  ] },
  dairy: { name: 'Dairy cows in milk', animals: 'dairy cows in milk', scale: 'Levels for high-producing dairy cows (Zimbelman and others, 2009)',
    // The source set 68 for a whole day's average index; it is applied here to single hours.
    caveat: "These dairy levels were set for a whole day's average index in high-yielding Holstein cows. Here they are applied to single forecast hours, so they will warn earlier and more often than the source would.",
    levels: [
    { key: 'threshold', name: 'Stress threshold', from: 68, high: false },
    { key: 'mild', name: 'Mild to moderate', from: 72, high: false },
    { key: 'moderate', name: 'Moderate to severe', from: 80, high: true },
    { key: 'severe', name: 'Severe', from: 90, high: true },
  ] },
  sheep: { name: 'Sheep', animals: 'sheep', scale: 'Livestock and Poultry Heat Stress Indices (Clemson, 1990)', levels: SMALL_RUMINANT },
  goats: { name: 'Goats', animals: 'goats', scale: 'Livestock and Poultry Heat Stress Indices (Clemson, 1990)', levels: SMALL_RUMINANT },
};
export const caveatOf = (species) => (isSpecies(species) ? SPECIES[species].caveat ?? null : null);
export const isSpecies = (x) => typeof x === 'string' && Object.hasOwn(SPECIES, x);

// → the index, not rounded, or null when either number is missing.
export function thi(tempC, rh) {
  if (typeof tempC !== 'number' || typeof rh !== 'number' || !Number.isFinite(tempC) || !Number.isFinite(rh)) return null;
  const f = tempC * 9 / 5 + 32;
  return f - (0.55 - 0.0055 * Math.min(100, Math.max(0, rh))) * (f - 58);
}

// 0: below every level. 1…n: the level reached, counted from the first.
const rankOf = (levels, value) => levels.reduce((n, l, i) => (value >= l.from ? i + 1 : n), 0);

// --- local time -------------------------------------------------------------------
const part = (tz, opts) => { const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }); return (t) => f.format(new Date(t)); };
const localDay = (tz) => { const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return (t) => f.format(new Date(t)); };
const dayName = (t, tz) => part(tz, { weekday: 'short', month: 'short', day: 'numeric' })(t);
const hourName = (t, tz) => part(tz, { hour: 'numeric' })(t);
const iso = (t) => new Date(t).toISOString();
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// --- the forecast, hour by hour ---------------------------------------------------
// One slot for every hour from the one `now` is in to the last hour of the forecast:
// { at, thi, rank }. An hour the forecast leaves out, or gives without temperature or
// humidity, is a slot with thi and rank null.
export function forecastSlots(hours, species, now) {
  const levels = SPECIES[species].levels;
  const byHour = new Map();
  for (const h of Array.isArray(hours) ? hours : []) {
    const at = Date.parse(h?.t);
    if (Number.isFinite(at)) byHour.set(Math.floor(at / H) * H, h);
  }
  const first = Math.floor(now / H) * H;
  let last = first - H;
  for (const at of byHour.keys()) if (at > last) last = at;
  const out = [];
  for (let at = first; at <= last && out.length < 400; at += H) {
    const h = byHour.get(at);
    const v = h ? thi(h.temp_c, h.rh) : null;
    const value = v === null ? null : Math.round(v);
    out.push({ at, thi: value, rank: value === null ? null : rankOf(levels, value) });
  }
  return out;
}

// The hours at or above a level, from the first one on, until a break longer than GAP_H.
// Hours up to `through` are all taken, whatever the breaks between them, so that a worse
// spell two days after a milder one is not missed.
function stretch(slots, rank, through = -Infinity) {
  const run = [];
  for (const s of slots) {
    if (s.rank === null || s.rank < rank) continue;
    if (run.length && s.at - run.at(-1).at > GAP_H * H && s.at > through) break;
    run.push(s);
  }
  return run;
}

// The heat that begins within the lead time, or null. Times are milliseconds.
// Every hot hour of the next LEAD_H hours counts, even when cool days lie between them:
// a mild spell now and a worse one in two days are told as one warning at the worse level.
//   start, end        the whole of it: every hour at or above the first level
//   rank              the worst level reached in the next LEAD_H hours
//   top_start, top_end  the stretch at that level or worse
//   peak, peak_at     the highest index of that stretch in the next LEAD_H hours
export function findSpell(slots, now) {
  const lead = now + LEAD_H * H;
  const all = stretch(slots, 1, lead);
  if (!all.length || all[0].at > lead) return null;
  const near = all.filter((s) => s.at <= lead);
  const rank = Math.max(...near.map((s) => s.rank));
  const top = stretch(all, rank);
  const peak = top.filter((s) => s.at <= lead).reduce((a, b) => (b.thi > a.thi ? b : a));
  return {
    start: all[0].at, end: all.at(-1).at + H, hours: all.length, rank,
    top_start: top[0].at, top_end: top.at(-1).at + H, peak: peak.thi, peak_at: peak.at,
  };
}

// Is the forecast known for every hour up to a day after `until`, and clearly below
// the first level in all of them? An hour we know nothing about is not clear, and that
// includes the hours after the forecast ends.
export function isClear(slots, species, until) {
  const reach = until + GAP_H * H;                                  // hours before this must be known
  if (!slots.length || slots.at(-1).at < reach - H) return false;   // the forecast stops short of a day past the spell
  const limit = SPECIES[species].levels[0].from - MARGIN;
  return slots.filter((s) => s.at < reach).every((s) => s.thi !== null && s.thi <= limit);
}

// How many hours of the next LEAD_H the forecast says nothing about.
export function unknownHours(slots, now) {
  const lead = now + LEAD_H * H;
  const first = Math.floor(now / H) * H;
  const expected = Math.floor((lead - first) / H) + 1;
  return expected - slots.filter((s) => s.at <= lead && s.thi !== null).length;
}

// --- what to tell people -----------------------------------------------------------
// One alert for a hot spell. People are told again only when a stretch appears that is
// worse than the last one they were told about, or as bad after a day or more below it.
//
//   told   what they were last told: { rank, start, until, top_until }, or null
//   spell  findSpell() now, or null
//   clear  isClear() for told.until
// → { told, close?, raise? }: the new `told`; a reason to close the live alert with;
//   the spell to raise an alert for.
export function follow(told, spell, { now, clear = false }) {
  const G = GAP_H * H;
  const fresh = (e, start = e.start) => ({ rank: e.rank, start, until: e.end, top_until: e.top_end });
  if (!told) return spell ? { told: fresh(spell), raise: spell } : { told: null };

  if (!spell || spell.start > told.until + G) {
    // Nothing is forecast now, or only a spell more than a day after the old one.
    if (clear || now > told.until + G) {
      const close = told.start > now ? 'forecast_changed' : 'passed';
      return spell ? { told: fresh(spell), close, raise: spell } : { told: null, close };
    }
    // Hours are missing or close to the level, so the old spell is not known to be over.
    // A later one waits its turn, unless it is worse.
    if (!spell || spell.rank <= told.rank) return { told };
    return { told: fresh(spell), close: 'forecast_changed', raise: spell };
  }

  // The same spell goes on.
  const start = Math.min(told.start, spell.start);
  if (spell.rank > told.rank || (spell.rank === told.rank && spell.top_start > told.top_until + G)) {
    return { told: fresh(spell, start), close: 'forecast_changed', raise: spell };
  }
  const next = { ...told, start, until: spell.end };
  // What people were told stands until it has passed: a forecast that moves the worst
  // stretch earlier and back again must not be news twice.
  if (spell.rank === told.rank) next.top_until = Math.max(told.top_until, spell.top_end);
  else if (now > told.top_until + G) { next.rank = spell.rank; next.top_until = spell.top_end; }   // the worse stretch is a day behind us
  return { told: next };
}

// The alert for a spell, in words.
export function describe(spell, species, tz) {
  const { animals, levels } = SPECIES[species];
  const level = levels[spell.rank - 1];
  const first = dayName(spell.start, tz); const last = dayName(spell.end - H, tz);
  return {
    severity: level.high ? 'high' : 'medium',
    title: `Heat stress forecast for ${animals}: ${level.name}, ${first === last ? first : `${first} to ${last}`}`,
    summary: `The temperature-humidity index is forecast to reach ${spell.peak} around ${hourName(spell.peak_at, tz)} on ${dayName(spell.peak_at, tz)}. `
      + `For ${animals} that is the ${level.name} level, which starts at ${level.from}. `
      + `It is at ${levels[0].from} or above for about ${count(spell.hours, 'hour')}, ${first === last ? `on ${first}` : `between ${first} and ${last}`}. `
      + 'The index is for air in the shade: sun, still air and warm nights make it harder on animals. The Weather tab follows the forecast as it changes.'
      + (caveatOf(species) ? ` ${caveatOf(species)}` : ''),
  };
}

// --- the page -------------------------------------------------------------------
// How many whole hours of local day `date` start at or after `from`: 24 on most days,
// 23 or 25 on the days the clocks change. `near` is any hour of that day.
function hoursOf(date, near, from, day) {
  let n = 0;
  for (let k = -30; k <= 54; k += 1) { const t = near + k * H; if (t >= from && day(t) === date) n += 1; }
  return n;
}

// The days of the forecast, each with its worst hour. Today is what is left of today.
export function daily(slots, species, tz) {
  const levels = SPECIES[species].levels;
  const day = localDay(tz);
  const days = new Map();
  for (const s of slots) { const d = day(s.at); if (!days.has(d)) days.set(d, []); days.get(d).push(s); }
  const from = slots[0]?.at ?? 0;
  return [...days].filter(([, l], i) => i === 0 || l.length >= 20).slice(0, 7).map(([date, l]) => {
    const known = l.filter((s) => s.thi !== null);
    // The hours of the day from now on that the forecast does not reach are missing too.
    const missing = Math.max(l.length, hoursOf(date, l[0].at, from, day)) - known.length;
    const gap = missing ? ` ${count(missing, 'hour')} of this day ${missing === 1 ? 'has' : 'have'} no forecast` : '';
    if (!known.length) return { date, level: null, serious: false, peak: null, peak_at: null, hot_hours: null, missing_hours: missing, text: 'No forecast for this day.' };
    const peak = known.reduce((a, b) => (b.thi > a.thi ? b : a));
    const level = peak.rank ? levels[peak.rank - 1] : null;
    const hot = known.filter((s) => s.rank > 0).length;
    const peaks = `The index peaks at ${peak.thi} around ${hourName(peak.at, tz)}.`;
    const text = level
      ? `${peaks} ${count(hot, 'hour')} at ${levels[0].from} or above.${gap && `${gap}, so it may be worse.`}`
      : `${peaks} The first level starts at ${levels[0].from}.${gap && `${gap}.`}`;
    return { date, level: level?.name ?? null, serious: !!level?.high, peak: peak.thi, peak_at: iso(peak.at), hot_hours: hot, missing_hours: missing, text };
  });
}

// Everything the heat panel shows. `forecast` is what kit.forecastOf() gives, or null.
export function heatView(species, forecast, now) {
  const choices = Object.entries(SPECIES).map(([key, s]) => ({ key, name: s.name, scale: s.scale, caveat: s.caveat ?? null, levels: s.levels.map(({ name, from }) => ({ name, from })) }));
  const base = { species: isSpecies(species) ? species : null, choices, lead_days: LEAD_H / 24, tz: null, issued_at: null, days: [], next: null, unknown_hours: null };
  if (!base.species) return { ...base, status: 'choose' };
  const slots = forecast?.tz ? forecastSlots(forecast.hours, base.species, now) : [];
  if (!slots.some((s) => s.thi !== null)) return { ...base, status: 'no_forecast' };
  const spell = findSpell(slots, now);
  const words = spell ? describe(spell, base.species, forecast.tz) : null;
  return {
    ...base, status: 'ok', tz: forecast.tz, issued_at: forecast.issued_at ?? null,
    days: daily(slots, base.species, forecast.tz), unknown_hours: unknownHours(slots, now),
    next: words && { level: SPECIES[base.species].levels[spell.rank - 1].name, serious: words.severity === 'high', title: words.title, summary: words.summary },
  };
}

// --- pasture ----------------------------------------------------------------------
// A change smaller than this is called "little changed". Passes one day apart differed
// by up to 0.021 in the December 2026 probe (crop-series.mjs), so 0.05 is clear of that.
export const STEADY = 0.05;
export const OLD_DAYS = 21;   // an older reading is said to be old

const shortDay = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

// The trend of one pasture from its checked readings. `zone` is one entry of
// kit.cropHealthByZone(): { readings, latest, change, since, unconfirmed }, where `change`
// is the newest trusted reading minus the trusted reading about a month before it.
// Greenness only: this says nothing about how much forage there is.
export function pastureTrend(zone, now) {
  const { latest = null, change = null, since = null } = zone ?? {};
  const unconfirmed = !!zone?.unconfirmed;
  if (!latest) return { value: null, date: null, age_days: null, change: null, since: null, direction: null, unconfirmed, text: 'No clear satellite pass over this pasture yet.' };
  const age = Math.max(0, Math.floor((now - Date.parse(latest.date)) / DAY));
  const direction = change === null || !since ? null : Math.abs(change) < STEADY ? 'steady' : change > 0 ? 'up' : 'down';
  const was = `Greenness was ${latest.value.toFixed(2)} on ${shortDay(latest.date)}`;
  const moved = Math.abs(change ?? 0) < 0.005 ? 'the same as on' : `${change > 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(2)} from`;
  const text = [
    direction === null ? `${was}. There is no reading from about a month earlier to compare it with.` : `${was}, ${moved} ${shortDay(since)}.`,
    age > OLD_DAYS && `That pass was ${age} days ago, so the pasture may look different now.`,
    unconfirmed && 'The newest pass shows a sharp drop. It will count once a second clear pass agrees.',
  ].filter(Boolean).join(' ');
  return { value: latest.value, date: latest.date, age_days: age, change: direction === null ? null : change, since: direction === null ? null : since, direction, unconfirmed, text };
}
