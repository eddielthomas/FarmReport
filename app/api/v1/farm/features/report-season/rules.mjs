// =============================================================================
// report-season/rules.mjs: how the season went, zone by zone.
// -----------------------------------------------------------------------------
// Pure: no database, no clock, no network. feature.mjs reads; this decides.
//
//   defaultSeason()  the usual season for the farm's crops, said to be a default
//   firstYear()      the first year whose default can be reviewed
//   checkSeason()    is a season the person picked one we can review?
//   zoneSeason()     one zone's season from its checked greenness readings
//   seasonWeather()  rain and growing degree days over the season, and the usual
//   compose()        the report as it is stored
//
// Only readings the platform trusts (status 'ok', crop-series.mjs) are counted. A
// number we cannot work out is null, never zero. This reviews greenness. It is not a
// yield estimate, and it never says why greenness changed.
//
// Every threshold below is a starting point, not a field-tested value. Where each came
// from is in docs/features/report-season.md.
// =============================================================================

export const DROP = 0.1;          // a sharp drop: the same step the platform's check uses (crop-series.mjs)
export const MIN_RISE = 0.15;     // a smaller swing over the season is not called a rise or a fall
export const MIN_DAYS = 28;       // a shorter "season" is not reviewed
export const MAX_DAYS = 400;      // the longest period the platform accepts for any report
export const FIRST_YEAR = 2016;   // Sentinel-2 passes are regular from about here
export const CONTEXT_DAYS = 60;   // readings read before the season, so a drop on its first pass is seen
export const AFTER_DAYS = 20;     // and after it, so a drop on its last pass can be confirmed (crop-series.mjs CONFIRM_DAYS)
const TOP = 5;
const EPS = 1e-9;
const DAY = 86_400_000;

const dayNum = (d) => Math.floor(Date.parse(`${d.slice(0, 10)}T00:00:00Z`) / DAY);
const dayStr = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const days = (a, b) => dayNum(b) - dayNum(a);
const round = (v, k = 2) => (v === null || v === undefined ? null : (Number(v.toFixed(k)) || 0));
// Raw values are compared, as the platform's own check compares them (crop-series.mjs);
// they are rounded only where they are stored.
const pass = (r) => ({ date: r.date.slice(0, 10), value: Number(r.value) });
const rounded = (p) => ({ date: p.date, value: round(p.value) });
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (s) => typeof s === 'string' && ISO_DAY.test(s) && dayStr(dayNum(s)) === s;

// --- the default season ------------------------------------------------------------
// Rough windows from planting to harvest for US farms, our own starting points
// (docs/features/report-season.md). [start 'MM-DD', end 'MM-DD', starts the year before]
export const WINDOWS = {
  corn: ['04-01', '10-31', false, 'corn'],
  soybean: ['05-01', '10-31', false, 'soybeans'],
  sorghum: ['05-01', '10-31', false, 'sorghum'],
  cotton: ['04-15', '11-30', false, 'cotton'],
  rice: ['04-01', '09-30', false, 'rice'],
  sugarbeet: ['04-01', '10-31', false, 'sugarbeets'],
  sunflower: ['05-01', '10-31', false, 'sunflowers'],
  canola: ['04-01', '08-31', false, 'canola'],
  'spring-wheat': ['04-01', '08-31', false, 'spring wheat'],
  'winter-wheat': ['10-01', '07-31', true, 'winter wheat'],
  wheat: ['10-01', '08-31', true, 'wheat'],   // spring or winter is not said: the wider of the two
  barley: ['04-01', '08-31', false, 'barley'],
  oats: ['04-01', '08-31', false, 'oats'],
  hay: ['03-15', '10-31', false, 'hay'],
};
const ALIAS = { maize: 'corn', soy: 'soybean', soya: 'soybean', soybeans: 'soybean', 'sugar beet': 'sugarbeet', sugarbeets: 'sugarbeet',
  sunflowers: 'sunflower', 'spring wheat': 'spring-wheat', 'winter wheat': 'winter-wheat', alfalfa: 'hay', pasture: 'hay', grass: 'hay' };
export const FALLBACK = ['03-01', '11-30'];

// 'Soybeans ' → 'soybean'. → a key of WINDOWS, or null.
export function cropKey(name) {
  if (typeof name !== 'string') return null;
  const s = name.trim().toLowerCase().replace(/[_\s]+/g, ' ');
  if (Object.hasOwn(ALIAS, s)) return ALIAS[s];
  const dashed = s.replace(/ /g, '-');
  if (Object.hasOwn(WINDOWS, dashed)) return dashed;
  const single = dashed.replace(/s$/, '');
  return Object.hasOwn(WINDOWS, single) ? single : null;
}

// The usual season for a farm in `year` (the year it ends). crops: the farm's crop names.
// lat: the farm's latitude, or null. → { year, start, end, basis }; basis says, in words, why.
export function defaultSeason(crops, year, lat = null) {
  if (typeof lat === 'number' && lat < 0) {
    return { year, start: `${year - 1}-07-01`, end: `${year}-06-30`, basis: 'A whole year from July to June, because our usual dates are for farms north of the equator.' };
  }
  const known = [...new Set((Array.isArray(crops) ? crops : []).map(cropKey).filter(Boolean))];
  if (!known.length) {
    return { year, start: `${year}-${FALLBACK[0]}`, end: `${year}-${FALLBACK[1]}`, basis: 'March to November, because the farm has no crops we know the usual season for.' };
  }
  const starts = known.map((k) => `${WINDOWS[k][2] ? year - 1 : year}-${WINDOWS[k][0]}`);
  const ends = known.map((k) => `${year}-${WINDOWS[k][1]}`);
  const end = ends.sort().at(-1); let start = starts.sort()[0];
  // Crops sown in autumn beside crops harvested late can span more than a year: keep the last year.
  const cut = days(start, end) + 1 > 366;
  if (cut) start = dayStr(dayNum(`${year - 1}${end.slice(4)}`) + 1);
  const names = known.map((k) => WINDOWS[k][3]);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return { year, start, end, basis: `The usual planting to harvest for ${list} on US farms, roughly${cut ? ', cut to one year' : ''}.` };
}

// The latest year whose usual season has ended by `today` ('YYYY-MM-DD').
export function defaultYear(crops, today, lat = null) {
  const y = Number(today.slice(0, 4));
  return defaultSeason(crops, y, lat).end <= today ? y : y - 1;
}

// The first year whose usual season starts on or after FIRST_YEAR-01-01: winter wheat and
// farms south of the equator start the year before, so their FIRST_YEAR cannot be reviewed.
export function firstYear(crops, lat = null) {
  let y = FIRST_YEAR;
  while (defaultSeason(crops, y, lat).start < `${FIRST_YEAR}-01-01`) y++;
  return y;
}

// → null when the season can be reviewed, or a reason in snake_case.
export function checkSeason({ start, end }, today) {
  if (!realDay(start) || !realDay(end)) return 'invalid_date';
  if (dayNum(start) < dayNum(`${FIRST_YEAR}-01-01`)) return 'too_early';
  if (start > today) return 'not_started';
  const span = days(start, end) + 1;
  if (span < MIN_DAYS) return 'too_short';
  if (span > MAX_DAYS - 1) return 'too_long';
  return null;
}

// --- one zone ------------------------------------------------------------------------
// readings: checked readings for ONE zone ({ date, value, status }), which may reach
// CONTEXT_DAYS before the season and AFTER_DAYS beyond it. `upTo` is the last day the
// season can have a pass: its end, or today if it has not ended.
// → { passes, held, gap, peak, rose, fell, drops, series }
//   passes   clear passes that count, inside the season
//   held     passes inside the season that do not count (a drop not confirmed, or haze)
//   gap      { days, from, to }: the longest stretch with no pass that counts, counting
//            the season's first and last day as its edges
//   peak     { date, value } the highest pass that counts, the earliest if two are equal
//   rose     { date, after } the first pass halfway up from the low before the peak, and
//            the pass before it; or { none: 'before_peak' | 'small' }. null: no passes.
//   fell     { date, after } the first pass halfway down from the peak to the low after
//            it, and the pass before it; or { none: 'after_peak' | 'small' }.
//   drops    [{ date, from, to, lowest, back, days, open }]: sharp drops (more than DROP
//            from one pass that counts to the next). `from` is the pass before. `back` is
//            the first pass back within DROP of `from.value`, or null; then `open` is true
//            and `days` runs to the last pass of the season. `after_peak`: open, and at or
//            after the peak, so the season's own fall (ripening and harvest look like this).
export function zoneSeason(readings, { start, end, upTo }) {
  const last = upTo < end ? upTo : end;
  const sorted = [...readings].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const inside = (r) => r.date.slice(0, 10) >= start && r.date.slice(0, 10) <= last;
  const trusted = sorted.filter((r) => r.status === 'ok');
  const mine = trusted.filter(inside).map(pass);
  const held = sorted.filter((r) => r.status !== 'ok' && inside(r)).length;
  const series = sorted.filter(inside).map((r) => ({ date: r.date, value: round(r.value, 3), status: r.status }));

  // The longest stretch without a pass that counts.
  const edges = [start, ...mine.map((p) => p.date), last];
  let gap = { days: 0, from: start, to: start };
  for (let i = 1; i < edges.length; i++) {
    const d = days(edges[i - 1], edges[i]);
    if (d > gap.days) gap = { days: d, from: edges[i - 1], to: edges[i] };
  }
  if (!mine.length) return { passes: 0, held, gap, peak: null, rose: null, fell: null, drops: [], series };

  let top = 0;
  mine.forEach((p, i) => { if (p.value > mine[top].value + EPS) top = i; });
  const peak = mine[top];

  // Halfway up from the lowest pass before the peak.
  let rose;
  if (top === 0) rose = { none: 'before_peak' };
  else {
    let low = 0;
    for (let i = 1; i < top; i++) if (mine[i].value < mine[low].value - EPS) low = i;
    const swing = peak.value - mine[low].value;
    if (swing < MIN_RISE - EPS) rose = { none: 'small' };
    else {
      const half = mine[low].value + swing / 2;
      const i = mine.findIndex((p, k) => k > low && p.value >= half - EPS);
      rose = { date: mine[i].date, after: mine[i - 1].date };
    }
  }
  // Halfway down to the lowest pass after it.
  let fell;
  if (top === mine.length - 1) fell = { none: 'after_peak' };
  else {
    let low = top + 1;
    for (let i = top + 2; i < mine.length; i++) if (mine[i].value < mine[low].value - EPS) low = i;
    const swing = peak.value - mine[low].value;
    if (swing < MIN_RISE - EPS) fell = { none: 'small' };
    else {
      const half = mine[low].value + swing / 2;
      const i = mine.findIndex((p, k) => k > top && p.value <= half + EPS);
      fell = { date: mine[i].date, after: mine[i - 1].date };
    }
  }

  // Sharp drops between passes that count. The pass before the first one may be from
  // before the season, so a drop on the season's first pass is seen.
  const before = trusted.filter((r) => r.date.slice(0, 10) < start).map(pass).at(-1) ?? null;
  const chain = before ? [before, ...mine] : mine;
  const drops = [];
  let open = null;
  for (let i = 1; i < chain.length; i++) {
    const p = chain[i];
    if (open) {
      if (p.value < open.lowest - EPS) open.lowest = p.value;
      if (p.value >= open.from.value - DROP - EPS) { open.back = p.date; open.days = days(open.date, p.date); open.open = false; open = null; }
      continue;
    }
    // Strictly more than DROP on the raw values, exactly as checkSeries() decides it.
    if (chain[i - 1].value - p.value > DROP) {
      open = { date: p.date, from: chain[i - 1], to: p.value, lowest: p.value, back: null, days: 0, open: true };
      drops.push(open);
    }
  }
  if (open) open.days = days(open.date, mine.at(-1).date);
  // A drop at or after the peak that never came back is the season's own fall, as
  // ripening and harvest make it. It is shown, and said apart from the others.
  // `last_pass`: open on the season's last pass that counts, so whether it came back is not known.
  for (const d of drops) { d.after_peak = d.open && d.date >= peak.date; d.last_pass = d.open && d.date === mine.at(-1).date; }
  const stored = drops.map((d) => ({ ...d, from: rounded(d.from), to: round(d.to), lowest: round(d.lowest) }));
  return { passes: mine.length, held, gap, peak: rounded(peak), rose, fell, drops: stored, series };
}

// --- weather -------------------------------------------------------------------------
// How each crop's degree days are counted, from North Dakota State University's NDAWN, as
// the season-weather feature counts them (docs/features/season-weather.md).
export const GDD_CROPS = {
  corn: { label: 'corn', base_f: 50, cap_f: 86 },
  soybean: { label: 'soybeans', base_f: 50, cap_f: 86 },
  sugarbeet: { label: 'sugarbeets', base_f: 34, cap_f: 86 },
  sunflower: { label: 'sunflowers', base_f: 44, cap_f: null },
  canola: { label: 'canola', base_f: 41, cap_f: null },
  wheat: { label: 'wheat', base_f: 32, cap_f: 95, early: { cap_f: 70, until: 395 } },
  barley: { label: 'barley', base_f: 32, cap_f: 95, early: { cap_f: 70, until: 384 } },
};
export const YEARS = 10;          // how far back "usual" looks, as the season-weather panel does
export const MIN_YEARS = 5;       // fewer whole years than this is not a "usual"
export const MAX_MISSING = 0.1;   // a season missing more of its days than this is not added up

// The crop the degree days are for: the one the farm chose on its weather panel, else
// the first of its crops that has a rule, else corn. → a key of GDD_CROPS
export function gddCrop(chosen, crops) {
  if (typeof chosen === 'string' && Object.hasOwn(GDD_CROPS, chosen)) return chosen;
  for (const c of Array.isArray(crops) ? crops : []) {
    const k = cropKey(c);
    const g = k === 'spring-wheat' || k === 'winter-wheat' ? 'wheat' : k;
    if (g && Object.hasOwn(GDD_CROPS, g)) return g;
  }
  return 'corn';
}

const toF = (c) => c * 9 / 5 + 32;
function gddDay(highF, lowF, crop, soFar) {
  const cap = crop.early && soFar < crop.early.until ? crop.early.cap_f : crop.cap_f ?? Infinity;
  const hold = (t) => Math.min(Math.max(t, crop.base_f), cap);
  return (hold(highF) + hold(lowF)) / 2 - crop.base_f;
}
const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
function yearsBefore(date, k) {
  const y = Number(date.slice(0, 4)) - k; const md = date.slice(5);
  return `${y}-${md === '02-29' && !leap(y) ? '02-28' : md}`;
}

// series: { from: 'YYYY-MM-DD', tmax_c: [], tmin_c: [], rain_mm: [] } as the season-weather
// feature stores it; null means the source does not say. A day counts only with all three.
// → { crop, rain_in, usual_rain_in, gdd, usual_gdd, years, days, missing_days }, or
//   { none: 'no_days' | 'gaps' } when the season cannot be added up.
export function seasonWeather(s, { start, end, crop: key }) {
  const crop = GDD_CROPS[key] ?? GDD_CROPS.corn;
  const size = Array.isArray(s?.rain_mm) ? s.rain_mm.length : 0;
  if (!size || !realDay(String(s.from ?? ''))) return { none: 'no_days' };
  const first = dayNum(s.from);
  const day = (n) => {
    const i = n - first;
    if (i < 0 || i >= size) return null;
    const [hi, lo, rain] = [s.tmax_c?.[i], s.tmin_c?.[i], s.rain_mm?.[i]];
    return typeof hi === 'number' && typeof lo === 'number' && typeof rain === 'number' ? { high: toF(hi), low: toF(lo), rain: rain / 25.4 } : null;
  };
  const a = dayNum(start); const b = dayNum(end);
  // Missing days are kept by their full date: in a season longer than a year the same
  // month and day can be missing in one year and present in the next.
  const missing = [];
  for (let n = a; n <= b; n++) if (!day(n)) missing.push(dayStr(n));
  const span = b - a + 1;
  if (missing.length === span) return { none: 'no_days' };
  if (missing.length > span * MAX_MISSING) return { none: 'gaps', days: span - missing.length, missing_days: missing.length };

  // k years before: the same days are left out, each moved back by k years.
  const totals = (k) => {
    const skip = new Set(missing.map((d) => dayNum(yearsBefore(d, k))));
    const from = dayNum(yearsBefore(start, k)); const to = dayNum(yearsBefore(end, k));
    let rain = 0; let gdd = 0;
    for (let n = from; n <= to; n++) {
      if (skip.has(n)) continue;
      const d = day(n);
      if (!d) return null;
      rain += d.rain; gdd += gddDay(d.high, d.low, crop, gdd);
    }
    return { rain, gdd };
  };
  const now = totals(0);
  const past = [];
  for (let k = 1; k <= YEARS; k++) { const t = totals(k); if (t) past.push(t); }
  const usual = past.length >= MIN_YEARS;
  const mean = (xs) => xs.reduce((x, y) => x + y, 0) / xs.length;
  return {
    crop: crop.label, rain_in: round(now.rain, 1), gdd: Math.round(now.gdd),
    usual_rain_in: usual ? round(mean(past.map((t) => t.rain)), 1) : null, usual_gdd: usual ? Math.round(mean(past.map((t) => t.gdd))) : null,
    years: past.length, days: span - missing.length, missing_days: missing.length,
  };
}

// --- the stored report ---------------------------------------------------------------
// Zone names need not be unique. Where one repeats, each use gets a number, "North (1)",
// "North (2)", in the order the zones were made, so every line points at one zone. No ids.
export function distinct(names) {
  const total = new Map(); for (const x of names) total.set(x, (total.get(x) ?? 0) + 1);
  const taken = new Set(names.filter((x) => total.get(x) === 1)); const k = new Map();
  return names.map((x) => {
    if (total.get(x) === 1) return x;
    let label;
    do { k.set(x, (k.get(x) ?? 0) + 1); label = `${x} (${k.get(x)})`; } while (taken.has(label));
    taken.add(label); return label;
  });
}

const md = (iso) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const n2 = (v) => v.toFixed(2);
const plural = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const named = (list) => (list.length <= TOP ? list.join(', ') : plural(list.length, 'zone'));

const CLOSED = { harvest: 'Closed: harvest, mowing or planned work', dealt_with: 'Closed: dealt with', false_alarm: 'Closed: nothing was wrong', other: 'Closed',
  recovered: 'Closed by itself: greenness came back', passed: 'Closed by itself: it was over', forecast_changed: 'Withdrawn: the forecast changed' };
export const CROP_ALERTS = ['greenness-drop', 'below-minimum'];
export const WEATHER_ALERTS = ['frost', 'heat', 'wind', 'rain'];
export const MAX_ALERTS = 200;

// One alert as the report shows it: no ids, no people, no notes. How it closed comes from
// the close reason, a fixed list, never from what a person typed.
// Closed: resolved or suppressed, or given a close time. feature.mjs counts the same in SQL.
export const isClosed = (a) => a.status === 'resolved' || a.status === 'suppressed' || !!a.closed_at;
export function alertOut(a, zoneName) {
  const done = isClosed(a);
  return {
    kind: WEATHER_ALERTS.includes(a.category) ? 'weather' : 'crop',
    title: a.title, zone: zoneName ?? null,
    raised: new Date(a.created_at).toISOString(), closed: done && a.closed_at ? new Date(a.closed_at).toISOString() : null,
    outcome: done ? (Object.hasOwn(CLOSED, a.close_reason ?? '') ? CLOSED[a.close_reason] : 'Closed') : a.status === 'ack' ? 'Still open: seen, not closed' : 'Still open',
  };
}

export const METHOD = [
  'Greenness is counted only from clear satellite passes the platform trusts. A sharp drop is not counted until a second clear pass agrees, and a pass that bounces straight back is taken as haze. Those passes show as hollow dots and are not in any number here.',
  `The peak is the highest pass that counts. "Rose" is the first pass at least halfway up from the lowest pass before the peak; "fell" is the first pass at least halfway down to the lowest pass after it. Both happened somewhere between that pass and the one before it. A swing smaller than ${n2(MIN_RISE)} is not called a rise or a fall.`,
  `A sharp drop is a fall of more than ${n2(DROP)} from one pass that counts to the next. It lasted until the first pass back within ${n2(DROP)} of where it started. Ripening and harvest also look like this.`,
  'The crop alerts listed below use their own measure: a fall from the highest clear pass of the 35 days before, held by two passes in a row, at the level set for the zone. A slow fall over several passes can raise one, so an alert can appear where this report finds no sharp drop.',
  'The longest gap is the most days in a row without a pass that counts, from the season\'s first day to its last. Clouds are the usual reason.',
  'This is a review of greenness, not a yield estimate. Greenness and yield are related, but this report has not been checked against any harvest, and it cannot say why greenness changed.',
];

// zones: [{ name, acres, readings }] (readings checked, as cropHealthByZone gives them).
// alerts: rows of farm.alert in the season, with zone_name (the first MAX_ALERTS are
// listed), or null when the customer has no alerts. alertCount: { total, open, crop }
// counted over every alert of the season, not only the listed ones; when not given it is
// counted from `alerts`. weather: seasonWeather()'s answer, or { none: 'not_in_plan' | 'no_data' }.
// season: { start, end, today, default: { start, end, basis } | null }
// → { title, summary, body } or { empty: true } when no zone has a pass that counts.
export function compose({ farm, zones, alerts, alertCount = null, alertKinds, weather }, { start, end, today, usual }) {
  const upTo = today < end ? today : end;
  const names = distinct(zones.map((z) => z.name));
  const list = zones.map((z, i) => ({ name: names[i], acres: round(z.acres, 1), ...zoneSeason(z.readings, { start, end, upTo }) }));
  if (!list.some((z) => z.passes)) return { empty: true };

  const isDefault = !!usual && usual.start === start && usual.end === end;
  const season = { start, end, days: days(start, end) + 1, ended: end <= today, made_through: upTo, default: isDefault, basis: isDefault ? usual.basis : null };
  const highlights = [];
  const missing = [];

  const seen = list.filter((z) => z.passes);
  const peaks = [...seen].sort((a, b) => b.peak.value - a.peak.value);
  for (const z of peaks.slice(0, TOP)) {
    const r = z.rose?.date ? `, rose by ${md(z.rose.date)}` : '';
    const f = z.fell?.date ? `${r ? ' and' : ','} fell by ${md(z.fell.date)}` : '';
    highlights.push(`${z.name}: greenness peaked at ${n2(z.peak.value)} on ${md(z.peak.date)}${r}${f}.`);
  }
  if (peaks.length > TOP) highlights.push(`${plural(peaks.length - TOP, 'more zone')} had clear passes. The report lists them.`);
  const during = (z) => z.drops.filter((d) => !d.after_peak);
  const drops = list.flatMap(during);
  if (drops.length) {
    const back = drops.filter((d) => !d.open).length;
    highlights.push(`${plural(drops.length, 'sharp drop')} confirmed by a second clear pass, in ${named(list.filter((z) => during(z).length).map((z) => z.name))}. ${back === drops.length ? 'Greenness came back after each.' : back ? `Greenness came back after ${back}.` : 'Greenness did not come back before the season ended.'}`);
  }
  const ending = list.filter((z) => z.drops.some((d) => d.after_peak)).map((z) => z.name);
  if (ending.length) highlights.push(`After the peak, greenness fell sharply and did not come back before the season ended in ${named(ending)}. Ripening and harvest look like this.`);
  const counted = alerts ? (alertCount ?? {
    total: alerts.length, open: alerts.filter((a) => !isClosed(a)).length, crop: alerts.filter((a) => CROP_ALERTS.includes(a.category)).length,
  }) : null;
  if (!drops.length) {
    // Said as what was measured, so it cannot read as "nothing happened" beside a crop alert.
    const none = `No${ending.length ? ' other' : ''} fall in greenness of more than ${n2(DROP)} from one clear pass to the next was confirmed this season.`;
    highlights.push(counted?.crop ? `${none} The crop alerts below use a different measure, so they can be raised when this finds none.` : none);
  }
  const unseen = list.filter((z) => !z.passes).map((z) => z.name);
  if (unseen.length) highlights.push(`No clear pass that counts this season: ${named(unseen)}.`);
  const longest = [...seen].sort((a, b) => b.gap.days - a.gap.days)[0];
  if (longest && longest.gap.days >= 30) highlights.push(`The longest stretch without a clear pass was ${longest.gap.days} days, ${md(longest.gap.from)} to ${md(longest.gap.to)}, in ${longest.name}.`);

  let alertPart = null;
  if (alerts) {
    const list = alerts.slice(0, MAX_ALERTS).map((a) => alertOut(a, a.zone_name));
    const { total, open } = counted;
    alertPart = { kinds: alertKinds, list, more: Math.max(0, total - list.length) };
    highlights.push(total ? `${plural(total, 'alert')} raised this season; ${open ? `${open} still open` : 'all closed'}.` : 'No alerts were raised this season.');
  } else missing.push('Alerts: not included, because alerts are not part of this account.');

  let weatherPart;
  if (weather && weather.rain_in !== undefined) {
    weatherPart = { included: true, ...weather };
    highlights.push(`Rain over the season: ${weather.rain_in.toFixed(1)} inches${weather.usual_rain_in !== null ? `, against a usual ${weather.usual_rain_in.toFixed(1)}` : ''}. Growing degree days for ${weather.crop}: ${weather.gdd.toLocaleString('en-US')}${weather.usual_gdd !== null ? `, against a usual ${weather.usual_gdd.toLocaleString('en-US')}` : ''}.`);
    if (weather.usual_rain_in === null) missing.push(`Weather: no usual to compare with. Only ${plural(weather.years, 'earlier year')} had every day of these dates; at least ${MIN_YEARS} are needed.`);
    if (weather.missing_days) missing.push(`Weather: ${plural(weather.missing_days, 'day')} of the season had no weather from the source, and ${weather.missing_days === 1 ? 'is' : 'are'} left out of this season and of the usual.`);
  } else {
    const why = weather?.none === 'not_in_plan' ? 'season weather is not part of this account'
      : weather?.none === 'gaps' ? 'too many days of the season have no weather from the source'
      : 'there is no stored weather for this farm over these dates';
    weatherPart = { included: false, why };
    missing.push(`Weather: not included, because ${why}.`);
  }

  for (const z of unseen) missing.push(`${z}: no clear satellite pass that counts between ${md(start)} and ${md(upTo)}.`);
  if (!season.ended) missing.push(`The season had not ended when this report was made. It covers ${md(start)} to ${md(upTo)}.`);

  const years = [...new Set(list.flatMap((z) => z.series.map((r) => r.date.slice(0, 4))))].sort();
  const sources = [
    'Greenness is the NDVI index from Sentinel-2 satellite images, averaged over each zone; higher means more green cover. '
      + 'It shows change, not its cause, and has not been checked against measurements or harvests on this farm. '
      + `Contains modified Copernicus Sentinel data ${years.join(', ')}.`,
  ];
  if (weatherPart.included) sources.push('Rain and temperature: the NASA POWER Project (NASA Langley Research Center), daily figures for the area around the farm, about 35 miles across, not a gauge in the field. Growing degree days follow North Dakota State University\'s NDAWN method.');
  if (alertPart?.list.length) sources.push('Alerts: raised by Report.Farm from the readings and forecasts above, and closed by the people on this account or by the platform.');

  return {
    title: `Season review ${start.slice(0, 4) === end.slice(0, 4) ? end.slice(0, 4) : `${start.slice(0, 4)}–${end.slice(0, 4)}`}: ${farm.name}`,
    summary: highlights.join(' '),
    body: {
      farm: { name: farm.name, crops: farm.crops ?? [], acres: round(farm.acres, 0) },
      season, highlights, zones: list, alerts: alertPart, weather: weatherPart, method: METHOD, missing, sources,
    },
  };
}
