// =============================================================================
// certainty-labels/rules.mjs: how fresh a number is, and how much stands behind it.
// -----------------------------------------------------------------------------
// Pure: no database, no clock, no network. Every function answers
//   { level, reasons, …facts }
// level is 'strong' | 'fair' | 'thin', or null when there is no number to label.
//
// A level says how much evidence there is and how old it is. It is NOT a measured
// accuracy: none of these numbers has been checked against the customer's fields, and
// no sentence here may suggest it has.
//
// RULES and TOP are starting points. Where each one came from is in
// docs/features/certainty-labels.md.
// =============================================================================

export const LEVELS = ['thin', 'fair', 'strong'];   // least to most

export const RULES = {
  greenness: { freshDays: 10, windowDays: 30, enoughPasses: 3 },
  forecast: { fetchedHours: 12, issuedHours: 24 },
  land: { lookupDays: 365, soilMapped: 0.9, cropYears: 5 },
};

// The most each kind can reach when nothing is wrong. Only greenness is measured on the
// farm itself, again and again. A forecast is a prediction, and the land maps were not
// made from this farm. This is a product decision: change it here.
export const TOP = { greenness: 'strong', forecast: 'fair', soil: 'fair', crops: 'fair', slope: 'fair' };

const DAY = 86_400_000;
const HOUR = 3_600_000;
const ms = (t) => new Date(t).getTime();
const iso = (t) => (t ? new Date(t).toISOString() : null);
// Whole calendar days (UTC), which is what "6 days ago" means beside a date shown in UTC.
const daysOld = (t, now) => Math.floor(now / DAY) - Math.floor(ms(t) / DAY);
const hoursOld = (t, now) => Math.max(0, (now - ms(t)) / HOUR);
const lower = (level, top) => (LEVELS.indexOf(level) > LEVELS.indexOf(top) ? top : level);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pct = (x) => `${Math.round(x * 100)}%`;
const none = (reason, facts) => ({ level: null, reasons: [reason], ...facts });

// "Dec 18", with the year when it is not this year.
function day(t, now) {
  const year = (x) => new Date(x).getUTCFullYear();
  return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC', ...(year(t) === year(now) ? {} : { year: 'numeric' }) });
}
// "Dec 18, 6:00 AM" on the farm's clock, or in UTC (and saying so) when we do not know it.
function clock(t, tz) {
  const say = (zone) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone }).replace(/\u202f/g, ' ');
  try { if (tz) return say(tz); } catch { /* a time zone this server does not know */ }
  return `${say('UTC')} UTC`;
}
const daysAgo = (n) => (n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`);
const hoursAgo = (h) => (h < 1 ? 'less than an hour ago' : h < 48 ? `${count(Math.floor(h), 'hour')} ago` : `${Math.floor(h / 24)} days ago`);

// --- greenness, per zone -----------------------------------------------------------
// The newest pass in the last windowDays that was a sharp drop when it arrived, and what
// became of it. `recheck` is the platform's own drop check (kit.checkSeries): each pass is
// shown to it as if it were the newest, so what counts as "sharp" is decided in one place.
//   waiting    it is the newest pass, held back until a second clear pass agrees
//   confirmed  the next clear pass agreed
//   set_aside  the next clear pass bounced straight back: likely haze
//   unsettled  the next clear pass came too late to say either way
export function newestDrop(checked, { now, recheck }) {
  const last = checked.length - 1;
  for (let i = last; i >= 0 && daysOld(checked[i].date, now) <= RULES.greenness.windowDays; i--) {
    if (recheck(checked.slice(0, i + 1)).at(-1).status !== 'unconfirmed') continue;
    const s = checked[i].status;
    return { date: iso(checked[i].date), state: s === 'ok' ? 'confirmed' : s === 'rejected' ? 'set_aside' : i === last ? 'waiting' : 'unsettled' };
  }
  return null;
}

const DROP_WORDS = {
  waiting: (d) => `The newest pass, on ${d}, showed a sharp drop. It is held back until a second clear pass agrees, because haze looks the same. Until then the number you see may be out of date.`,
  confirmed: (d) => `The sharp drop on ${d} was confirmed by the next clear pass. Two hazy passes in a row can still look like that, and it does not say what caused the drop.`,
  set_aside: (d) => `A pass on ${d} showed a sharp drop that the next pass did not, so it was set aside as likely haze and is not counted.`,
  unsettled: (d) => `A pass on ${d} showed a sharp drop, and the next clear pass came too late to say whether it was real. It is left out.`,
};

// checked: one zone's readings, oldest first, each with the `status` the platform's drop
// check gave it (kit.cropHealthByZone).
// → { level, reasons, newest, age_days, passes, drop }
export function greenness(checked, { now, recheck }) {
  const R = RULES.greenness;
  const trusted = checked.filter((r) => r.status === 'ok');
  const newest = trusted.at(-1);
  if (!newest) return none('No clear satellite pass over this zone has been read yet, so there is no number to label.', { newest: null, age_days: null, passes: null, drop: null });

  const age = daysOld(newest.date, now);
  const passes = trusted.filter((r) => daysOld(r.date, now) <= R.windowDays).length;
  const drop = newestDrop(checked, { now, recheck });
  let level = lower(age <= R.freshDays && passes >= R.enoughPasses ? 'strong' : age <= R.windowDays ? 'fair' : 'thin', TOP.greenness);
  if (drop?.state === 'waiting') level = 'thin';              // the newest look disagrees with the number shown
  else if (drop?.state === 'unsettled') level = lower(level, 'fair');

  const when = `The newest reading we trust is from ${day(newest.date, now)}, ${daysAgo(age)}.`;
  return {
    level,
    reasons: [
      age > R.windowDays ? `${when} That is too old to say how the field looks now.`
        : age > R.freshDays ? `${when} The satellite passes about every 5 days, so the passes since then were cloudy or have not been checked.` : when,
      passes >= R.enoughPasses ? `${count(passes, 'clear pass', 'clear passes')} in the last ${R.windowDays} days.`
        : passes > 0 ? `Only ${count(passes, 'clear pass', 'clear passes')} in the last ${R.windowDays} days.`
        : `No reading in the last ${R.windowDays} days: every pass was cloudy, or new passes are not being checked.`,
      drop && DROP_WORDS[drop.state](day(drop.date, now)),
    ].filter(Boolean),
    newest: iso(newest.date), age_days: age, passes, drop,
  };
}

// --- the forecast, per farm --------------------------------------------------------
// row: { supported, source, tz, issued_at, fetched_at } as stored, or null when no forecast
// was ever asked for. located: false when the farm has no outline to forecast for.
// → { level, reasons, source, issued_at, fetched_at }
export function forecast(row, { now, located = true }) {
  const facts = { source: row?.source ?? null, issued_at: iso(row?.issued_at), fetched_at: iso(row?.fetched_at) };
  if (!located) return none("Draw the farm's boundary first, so there is a place to forecast for.", facts);
  if (!row) return none('No forecast has been fetched for this farm yet.', facts);
  if (!row.supported) return none('Forecasts cover farms in the United States only for now.', facts);
  if (!row.issued_at || !row.fetched_at) return none('We have not been able to get a forecast for this farm yet.', facts);

  const R = RULES.forecast;
  const issued = hoursOld(row.issued_at, now);
  const stale = hoursOld(row.fetched_at, now) > R.fetchedHours;   // the platform's own limit
  const old = issued > R.issuedHours;
  return {
    level: stale || old ? 'thin' : TOP.forecast,
    reasons: [
      `Issued ${clock(row.issued_at, row.tz)}, ${hoursAgo(issued)}${row.source ? `, by the ${row.source}` : ''}.`,
      stale ? `We have not been able to get a newer one since ${clock(row.fetched_at, row.tz)}, so this one is out of date.`
        : old ? 'That is more than a day old, so part of it has already passed.' : null,
      "It is one forecast for the whole farm, made for the area around the farm's middle. Single fields and low spots can differ.",
      'A forecast is a prediction, not a measurement. We have not checked how often it comes true on your farm.',
    ].filter(Boolean),
    ...facts,
  };
}

// --- soil, crop history and slope, per outline ---------------------------------------
// part: what the platform stored for one outline (kit.landOf):
//   { data, at } | { none: reason, at } | { failed: true } | null (not looked up yet)
// → { level, reasons, source, looked_up }
const NO_MAP = {
  no_map: 'The public map does not cover this field.',
  outline_too_small: 'This field is too small for this map.',
  outline_too_large: 'This outline is too large for this map. Draw single fields instead.',
};

function landPart(part, source, now, describe) {
  const facts = { source, looked_up: iso(part?.at) };
  if (part?.data) {
    const days = part.at ? daysOld(part.at, now) : null;
    return { ...describe(part.data, { days, when: part.at ? `looked up ${day(part.at, now)}` : 'looked up on a date we did not record' }), ...facts };
  }
  if (part?.none) return none(Object.hasOwn(NO_MAP, part.none) ? NO_MAP[part.none] : 'This map has nothing for this field.', facts);
  if (part?.failed) return none('We could not reach this map, so there is nothing to label. It is tried again within the hour.', facts);
  return none('Not looked up yet. It takes about a minute once the Soil and land panel has been opened.', facts);
}

// Both USDA maps come out again every year, so a lookup older than that has missed one.
const outdated = (days) => (days === null ? 'Without that date we cannot tell whether a newer edition of the map exists.'
  : days > RULES.land.lookupDays ? 'That is more than a year ago. The map is republished every year, so a newer edition may differ.' : null);

export const soil = (part, { now }) => landPart(part, 'USDA soil survey (SSURGO)', now, (d, look) => {
  const partial = typeof d.mapped === 'number' && d.mapped < RULES.land.soilMapped;
  const late = outdated(look.days);
  return {
    level: partial || late ? 'thin' : TOP.soil,
    reasons: [
      `From the USDA soil survey (SSURGO), ${look.when}.`,
      late,
      partial && `The survey covers only ${pct(d.mapped)} of this field.`,
      'The survey describes whole mapped areas and was made for planning. It was not measured on your land and does not replace a soil test.',
    ].filter(Boolean),
  };
});

export const crops = (part, { now }) => landPart(part, 'USDA Cropland Data Layer', now, (d, look) => {
  const years = (Array.isArray(d.years) ? d.years : []).map((y) => y?.year).filter(Number.isInteger).sort((a, b) => a - b);
  const few = years.length < RULES.land.cropYears;
  const late = outdated(look.days);
  const span = years.at(-1) - years[0] + 1 === years.length ? `${years[0]} to ${years.at(-1)}` : `between ${years[0]} and ${years.at(-1)}`;
  return {
    level: few || late ? 'thin' : TOP.crops,
    reasons: [
      `From the USDA Cropland Data Layer, ${look.when}.`,
      late,
      !years.length ? 'It holds no year we can read for this field.'
        : `It holds ${count(years.length, 'year')} for this field${years.length > 1 ? `, ${span}` : `: ${years[0]}`}.${few ? ' That is a short history.' : ''}`,
      'USDA reads each year\'s crop from satellite images. It states that the main crops in a state are normally 85% to 95% right in this map, and other crops less, so a single year can be wrong for your field.',
    ].filter(Boolean),
  };
});

// When we looked is not counted here: the ground changes slowly, and this map is not yearly.
export const slope = (part, { now }) => landPart(part, 'U.S. Geological Survey elevation map', now, (_d, look) => ({
  level: TOP.slope,
  reasons: [
    `From the U.S. Geological Survey elevation map, ${look.when}.`,
    'The map has one height about every 30 feet, and slope is worked out from it. It was not surveyed for this farm and does not show terraces or ditches.',
  ],
}));
