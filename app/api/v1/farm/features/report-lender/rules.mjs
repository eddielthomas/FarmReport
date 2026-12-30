// =============================================================================
// report-lender/rules.mjs: what goes into a lender field report, and its fingerprint.
// -----------------------------------------------------------------------------
// Pure: no database, no network, no clock. feature.mjs reads what is stored and passes
// it in, with the report's reference and the moment it was made.
//
//   periodOk()     is the asked-for end close enough to now?
//   seasons()      this season's greenness, and every earlier season we hold: up to the
//                  same date, and over its whole year
//   compose()      the report as it is stored, sealed
//   canonical()    the one way the stored content is written out for hashing
//   fingerprint()  SHA-256 of that, leaving out the seal itself
//   verify()       does a copy still match its own fingerprint?
//
// A lender may rely on this. So every sentence says where it comes from, nothing is
// filled in, and the report says plainly what it is not. The thresholds below are
// starting points; docs/features/report-lender.md says where each came from.
// =============================================================================

import { createHash } from 'node:crypto';

export const KIND = 'lender';
export const EARLIER = 10;      // earlier seasons compared at most, as many as the crop history has
export const FEW = 3;           // fewer clear passes than this: the highest may have been missed
export const STEADY = 0.05;     // a smaller difference in greenness is not called a difference
export const ALERT_KINDS = ['greenness-drop', 'below-minimum'];

const r2 = (v) => { const r = Number(Number(v).toFixed(2)); return r === 0 ? 0 : r; };   // never -0
const r1 = (v) => (v === null || v === undefined ? null : Number(Number(v).toFixed(1)));
const pct = (x) => (x > 0 && x < 0.01 ? 'under 1%' : `${Math.round(x * 100)}%`);
const day = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dayYear = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const n2 = (v) => v.toFixed(2);

// --- the fingerprint -------------------------------------------------------------
// Canonical JSON as RFC 8785 writes it for data like ours: object keys sorted by their
// UTF-16 code units, no spaces, numbers and strings exactly as JSON.stringify writes them.
// The screen has the same function (src/crm/features/report-lender/seal.ts).
export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined || typeof x === 'function' ? 'null' : canonical(x))).join(',')}]`;
  const keys = Object.keys(v).filter((k) => v[k] !== undefined && typeof v[k] !== 'function').sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

export const SEAL_METHOD = 'SHA-256 of the stored content of this report (everything in it, as stored, except this seal), written as canonical JSON (RFC 8785: keys sorted, no spaces).';

// How a reader can and cannot use the fingerprint. Stored in each report, so it is sealed too.
// The fingerprint proves the content behind the shared link is unchanged. It cannot prove a
// paper copy is unchanged on its own: whoever edits a copy can leave the fingerprint as it was.
export const CHECKING = [
  'The fingerprint shows that the content behind the shared link has not changed since the report was made. The shared page works it out again from that content each time it opens.',
  'On its own it does not prove that a printed or forwarded copy is unchanged: whoever changed a copy could leave the fingerprint on it as it was.',
  'To check a copy: ask the account holder for the shared link and open it. Check that the page says the content matches its fingerprint, and that the fingerprint is the same as on the copy. Then compare the copy with that page.',
  'To work the fingerprint out yourself, download the sealed content from the shared page. Any SHA-256 tool gives the fingerprint from that file as it is.',
  'The report number is a label sealed into the report. It cannot be used to look the report up.',
];

// → 64 hex characters
export function fingerprint(sections) {
  const { seal: _seal, ...rest } = sections ?? {};
  return createHash('sha256').update(canonical(rest), 'utf8').digest('hex');
}

// The body as the database will hold it (plain JSON), with its fingerprint added.
export function seal(body) {
  const plain = JSON.parse(JSON.stringify(body));
  delete plain.seal;
  return { ...plain, seal: { sha256: fingerprint(plain), method: SEAL_METHOD } };
}

export const verify = (sections) => typeof sections?.seal?.sha256 === 'string' && sections.seal.sha256 === fingerprint(sections);

// --- the period ------------------------------------------------------------------
// The report is always as of the moment it is made: we do not keep how a field's land
// profile or alerts stood on an earlier day, and a year that has not happened has nothing
// to say. A period that ends more than a day ago, or more than five minutes from now, is
// refused (422, nothing made, nothing charged), as report-command and attention do. The
// slack allows for a caller's clock. The page sends no end, so the server's "now" is used.
const PAST_SLACK_MS = 86_400_000;
const AHEAD_SLACK_MS = 5 * 60_000;
export const periodOk = (periodEnd, now) => {
  const end = Date.parse(periodEnd);
  return Number.isFinite(end) && end >= now - PAST_SLACK_MS && end <= now + AHEAD_SLACK_MS;
};

// --- the season --------------------------------------------------------------------
// A season is a calendar year, up to the report's end. Earlier seasons are cut at the same
// moment of their year, so like is compared with like.
export function seasonOf(end) {
  const e = new Date(end);
  return { year: e.getUTCFullYear(), start: new Date(Date.UTC(e.getUTCFullYear(), 0, 1)).toISOString(), end: e.toISOString() };
}
const sameMoment = (end, year) => {
  const e = new Date(end);
  return Date.UTC(year, e.getUTCMonth(), e.getUTCDate(), e.getUTCHours(), e.getUTCMinutes(), e.getUTCSeconds(), e.getUTCMilliseconds());
};

// readings: checked readings for one field (crop-series.mjs: each { date, value, status }).
// → [{ year, passes, peak: { value, date } | null, set_aside, whole_year }], this season first.
// Every earlier season we hold any reading in is listed, also when none of its readings falls
// before the same date: then passes and set_aside are 0 and whole_year still says what we hold.
// whole_year is { passes, peak, set_aside } over that whole calendar year; null for this season.
const tally = (rows) => {
  const ok = rows.filter((r) => r.status === 'ok');
  let peak = null;
  for (const r of ok) if (!peak || r.value > peak.value) peak = r;
  return { passes: ok.length, peak: peak && { value: r2(peak.value), date: peak.date }, set_aside: rows.length - ok.length };
};
export function seasons(readings, end, earlier = EARLIER) {
  const now = seasonOf(end);
  const out = [];
  for (let y = now.year; y >= now.year - earlier; y--) {
    const from = Date.UTC(y, 0, 1); const to = sameMoment(end, y);
    const upTo = y === now.year ? to : Date.UTC(y + 1, 0, 1) - 1;
    const inYear = readings.filter((r) => { const t = Date.parse(r.date); return t >= from && t <= upTo; });
    if (y !== now.year && !inYear.length) continue;
    const toDate = inYear.filter((r) => Date.parse(r.date) <= to);
    out.push({ year: y, ...tally(toDate), whole_year: y === now.year ? null : tally(inYear) });
  }
  return out;
}

// One sentence per earlier season, said against this one. Never a number we do not have.
// list[0] is this season, with its end.
export function compareWords(list) {
  const [now, ...before] = list;
  if (!now) return [];
  const out = [];
  const to = day(now.end ?? now.peak?.date);
  if (now.peak) out.push(`This season, to ${to}: highest greenness ${n2(now.peak.value)} on ${day(now.peak.date)}, from ${now.passes} clear ${now.passes === 1 ? 'pass' : 'passes'}.`);
  else out.push('This season: no clear satellite pass yet, so there is nothing to compare.');
  if (!before.length) out.push('We hold no greenness readings for this field from earlier seasons, so this season cannot be compared with them.');
  for (const b of before) {
    const w = b.whole_year;
    const whole = !w ? '' : w.peak ? ` Over the whole of ${b.year}: highest ${n2(w.peak.value)} on ${day(w.peak.date)}, from ${w.passes} clear ${w.passes === 1 ? 'pass' : 'passes'}.`
      : ` None of its readings over the whole year was clear enough to use.`;
    if (!b.passes && !b.set_aside) { out.push(`${b.year}: we hold readings for this year, but none before ${to}, so it cannot be compared with this season to the same date.${whole}`); continue; }
    if (!b.peak) { out.push(`${b.year}: we hold readings to the same date, but none clear enough to use.${whole}`); continue; }
    let s = `${b.year}, to the same date: highest ${n2(b.peak.value)} on ${day(b.peak.date)}, from ${b.passes} clear ${b.passes === 1 ? 'pass' : 'passes'}.`;
    if (now.peak) {
      const d = r2(now.peak.value - b.peak.value);
      if (now.passes < FEW || b.passes < FEW) s += ' Too few clear passes in one of the two seasons to compare them fairly.';
      else if (Math.abs(d) < STEADY) s += ' About the same as this season.';
      else s += ` This season's highest is ${n2(Math.abs(d))} ${d > 0 ? 'higher' : 'lower'}.`;
    }
    if (w && w.passes > b.passes) s += whole;
    out.push(s);
  }
  return out;
}

// --- what the report is not ----------------------------------------------------------
// Stored in each report, so the words a lender read are the words the fingerprint covers.
export const NOT = [
  'It is not a valuation or an appraisal of the land.',
  'It is not an estimate of yield, production or income, and nothing in it should be read as one.',
  'It is not a credit opinion, and it does not say whether to lend.',
  'It is not an inspection. Nobody visited the field. Everything in it comes from public maps, satellite readings and the account holder\'s own records, listed at the end.',
  'It does not show who owns or farms the field, or any title, lease, lien or insurance.',
  'The outline was drawn by the account holder. It is not a surveyed or legal boundary, and the acres are measured from that outline.',
  'Greenness shows how green the field looked from space on clear days. It does not say why it changed or what the crop will yield.',
];

// --- the report ---------------------------------------------------------------------
// Who closed it is said in every line: a reason the account holder chose is theirs, not ours.
const CLOSED = {
  harvest: 'Closed by the account holder as harvest, mowing or planned work',
  dealt_with: 'Closed by the account holder as dealt with',
  false_alarm: 'Closed by the account holder, who marked it a false alarm',
  other: 'Closed by the account holder for another reason',
  recovered: 'Closed by Report.Farm: greenness came back',
  passed: 'Closed by Report.Farm',
};
export const outcome = (reason) => (typeof reason === 'string' && Object.hasOwn(CLOSED, reason) ? CLOSED[reason] : 'Closed; who closed it and why is not recorded');
export const STILL_OPEN = 'Still open when this report was made';

export const SLOPE_CLASSES = ['Nearly level, under 2%', 'Gentle, 2 to 5%', 'Rolling, 5 to 9%', 'Steep, 9 to 14%', 'Very steep, over 14%'];
const PARTS = { soil: 'soil and drainage', crops: 'crop history', terrain: 'slope' };
const MAPS = { soil: 'the USDA soil survey', crops: "USDA's Cropland Data Layer", terrain: 'the USGS elevation map' };

const SOURCE = {
  outline: 'Outline and acres: drawn by the account holder in Report.Farm. Acres are measured from that outline on the WGS84 spheroid, not from a survey or deed. The location is the middle of the outline, rounded to two decimals (about half a mile).',
  soil: (d) => `Soil and drainage: Soil Survey Staff, Natural Resources Conservation Service, United States Department of Agriculture. Soil Survey Geographic (SSURGO) Database, read ${d}. It describes mapped areas, not single spots, and does not replace a soil test. Drainage is the class the survey gives each soil; it does not show tile drains or ditches.`,
  crops: (d) => `Crop history: United States Department of Agriculture, National Agricultural Statistics Service, Cropland Data Layer, read ${d}. Read from satellite images, not reported by whoever farmed the land. USDA states: "The major crop types for a CDL state will normally have a classification accuracy of 85% to 95%." Other crops are less accurate. It does not show yields or how the land was farmed.`,
  terrain: (d) => `Slope: map services and data available from U.S. Geological Survey, National Geospatial Program (1/3 arc-second elevation, pixels about 33 ft across), read ${d}. Terraces, ditches and tile lines are smaller than a pixel and do not show.`,
  greenness: (years) => 'Greenness: the NDVI index from Sentinel-2 satellite images, averaged over the field; higher means more green cover. A sharp drop is not used until a second clear pass agrees, and a drop that bounces straight back is set aside as likely haze. '
    + `It has not been checked against measurements on this field. Contains modified Copernicus Sentinel data ${years.join(', ')}.`,
  alerts: 'Alerts: raised by Report.Farm when two clear satellite passes in a row were lower than the field had been, or below a level the account holder set. They say greenness fell, not why. Where an alert was closed by the account holder, the reason is the one they chose from a list; Report.Farm did not check it.',
};

const landPart = (part, p, missing, sources) => {
  if (p?.data) { sources.push(SOURCE[part](p.at ? dayYear(p.at) : 'on a date not recorded')); return p.data; }
  const why = !p ? `${MAPS[part]} had not been looked up for this field when the report was made (a field drawn or redrawn recently is looked up within minutes)`
    : p.none === 'no_map' ? `${MAPS[part]} does not cover this field`
    : p.none ? `we do not read ${MAPS[part]} for an outline this ${p.none === 'outline_too_small' ? 'small' : p.none === 'outline_too_large' ? 'large' : 'shape'}`
    : `${MAPS[part]} could not be reached`;
  missing.push(`No ${PARTS[part]}: ${why}.`);
  return null;
};

// g: {
//   farm: { name }, zone: { name, acres, lat, lon, shape },
//   land: { soil, crops, terrain } (each { data, at } | { none } | { failed } | null), or null when the customer has no land profile,
//   readings: checked readings for the field, oldest first, or null when the customer has no crop health,
//   readingsCut: true when only the newest readings could be read (feature.mjs MAX_READINGS),
//   alerts: [{ title, summary, created_at, closed_at, close_reason, status }], oldest first, or null when the customer has no change alerts,
//   alertsHeld: how many alerts there are in all, when more than those passed in,
//   reference, madeAt }
// The report speaks as of the moment it was made: this season runs from 1 January of that
// year to madeAt. → the stored, sealed body, or null when there is nothing to report.
export function compose(g) {
  const missing = []; const sources = [SOURCE.outline]; const highlights = [];
  const season = seasonOf(g.madeAt);
  const startMs = Date.parse(season.start); const endMs = Date.parse(season.end);

  missing.push('County and state: not in the land data we hold, so they are not given. The location is given as rounded coordinates.');

  // Land
  let land = null;
  if (g.land) {
    const soil = landPart('soil', g.land.soil, missing, sources);
    const crops = landPart('crops', g.land.crops, missing, sources);
    const t = landPart('terrain', g.land.terrain, missing, sources);
    const terrain = t && { low_ft: t.low_ft ?? null, high_ft: t.high_ft ?? null, slope_mean_pct: t.slope_mean_pct ?? null,
      slopes: SLOPE_CLASSES.map((label, i) => ({ label, share: t.slope_shares?.[i] ?? null })) };
    if (soil || crops || terrain) land = { soil, crops, terrain };
    if (soil && soil.mapped < 0.995) missing.push(`Soil: the survey covers ${pct(soil.mapped)} of this field. The rest is not mapped.`);
    if (crops && crops.years.length < 10) missing.push(`Crop history: ${crops.years.length} of the last 10 mapped years could be read for this field.`);
    if (soil?.soils?.[0]) highlights.push(`Main soil: ${soil.soils[0].name}, ${pct(soil.soils[0].share)} of the field.`);
    const drains = soil?.drainage?.find((d) => d.name !== 'Not rated');
    if (drains) highlights.push(`Most common drainage class: ${drains.name.toLowerCase()}, ${pct(drains.share)} of the field.`);
    if (crops?.years?.length) highlights.push(`Crop history: ${crops.years.slice(0, 3).map((y) => `${y.year} ${y.cover[0] ? `${y.cover[0].name.toLowerCase()} ${pct(y.cover[0].share)}` : 'nothing mapped'}`).join(', ')}.`);
    if (terrain?.slope_mean_pct !== null && terrain?.slope_mean_pct !== undefined) highlights.push(`Average slope ${terrain.slope_mean_pct}%.`);
  } else {
    missing.push('Soil, drainage, slope and crop history: not part of this account\'s plan, so not in this report.');
  }

  // Greenness
  let greenness = null;
  if (g.readings) {
    const held = g.readings.filter((r) => Date.parse(r.date) <= endMs);
    const list = seasons(held, season.end);
    const [now] = list;
    const inSeason = held.filter((r) => Date.parse(r.date) >= startMs);
    const comparison = compareWords([{ ...now, end: season.end }, ...list.slice(1)]);
    if (held.length) {
      greenness = { seasons: list, comparison, series: inSeason.map((r) => ({ date: r.date, value: Number(Number(r.value).toFixed(3)), status: r.status })) };
      const years = [...new Set(held.map((r) => r.date.slice(0, 4)))].sort();
      sources.push(SOURCE.greenness(years));
      if (now.peak) highlights.push(comparison[0]);
    }
    if (!now.passes) missing.push('Greenness this season: no clear satellite pass yet.');
    // Said only when it is true: nothing at all before this season.
    if (!held.some((r) => Date.parse(r.date) < startMs)) missing.push('Greenness in earlier seasons: we hold no readings for this field before this season.');
    const late = list.slice(1).filter((b) => !b.passes && !b.set_aside).map((b) => b.year);
    if (late.length) missing.push(`Greenness in ${late.join(', ')}: we hold readings, but none from before ${day(season.end)} in ${late.length === 1 ? 'that year' : 'those years'}, so ${late.length === 1 ? 'it cannot' : 'they cannot'} be compared with this season to the same date. ${late.length === 1 ? 'Its' : 'Their'} highest over the whole year is given instead.`);
    if (now.set_aside) missing.push(`Greenness: ${now.set_aside} ${now.set_aside === 1 ? 'pass' : 'passes'} this season set aside as likely haze or waiting for a second clear pass.`);
    if (g.readingsCut) missing.push(`Greenness: only the newest readings could be used; the oldest seasons may be shown with fewer readings than we hold. The earliest used is from ${dayYear(held[0]?.date ?? season.start)}.`);
  } else {
    missing.push('Greenness: crop health is not part of this account\'s plan, so not in this report.');
  }

  // Alerts
  let alerts = null;
  if (g.alerts) {
    alerts = g.alerts.map((a) => {
      const raised = new Date(a.created_at).toISOString();
      const closedAt = a.closed_at ? new Date(a.closed_at).toISOString() : null;
      const closed = closedAt && Date.parse(closedAt) <= endMs ? closedAt : null;
      const live = !closed && (closedAt || !a.status || a.status === 'open' || a.status === 'ack');
      return { title: a.title, summary: a.summary ?? null, raised, closed, outcome: closed ? outcome(a.close_reason) : live ? STILL_OPEN : outcome(null) };
    });
    const all = Math.max(Number(g.alertsHeld) || 0, alerts.length);
    if (alerts.length) {
      sources.push(SOURCE.alerts);
      const open = alerts.filter((a) => a.outcome === STILL_OPEN).length;
      highlights.push(all > alerts.length
        ? `${all} crop alerts this season. The ${alerts.length} most recent are listed, ${open ? `${open} of them still open` : 'all of them closed'}.`
        : `${all} crop ${all === 1 ? 'alert' : 'alerts'} this season, ${open ? `${open} still open` : 'all closed'}.`);
      if (all > alerts.length) missing.push(`Alerts: only the ${alerts.length} most recent of ${all} are listed.`);
    } else if (greenness) highlights.push('No crop alerts on this field this season.');
  } else {
    missing.push('Alerts: crop alerts are not part of this account\'s plan, so none are listed.');
  }

  if (!land && !greenness && !alerts?.length) return null;

  return seal({
    version: 2, kind: KIND, reference: g.reference, made_at: g.madeAt,
    field: { name: g.zone.name, farm: g.farm.name, acres: r1(g.zone.acres),
      near: g.zone.lat === null || g.zone.lat === undefined ? null : { lat: g.zone.lat, lon: g.zone.lon }, shape: g.zone.shape ?? null },
    season, not: NOT, highlights, land, greenness, alerts, missing, sources, checking: CHECKING,
  });
}
