// =============================================================================
// report-growth/curve.mjs: is this season's greenness tracking the field's own past?
// -----------------------------------------------------------------------------
// Pure: no database, no clock. It takes ONE zone's checked greenness readings
// (crop-series.mjs decides which can be trusted) and compares the newest trusted one with
// the same zone's earlier seasons, read at the same date of the year.
//
//   readAt()    one season's greenness on one day, or null
//   growth()    the comparison for one zone: the band of earlier seasons, where this one sits
//   words()     the sentences people read
//   compose()   the report as it is stored
//
// Only this zone's own readings are used. Never another field's, farm's or customer's.
// Every number is a stored reading, a straight line between two stored readings at most
// GAP_DAYS apart, or the difference of such numbers. What cannot be read is null.
//
// The numbers below are starting points, not field-tested values. Where each came from is
// in docs/features/report-growth.md.
// =============================================================================

export const GAP_DAYS = 20;      // two passes further apart than this are not joined by a line
export const AROUND_DAYS = 30;   // "the comparable weeks": this many days either side of the date
export const MIN_PASSES = 3;     // clear passes an earlier season needs in the comparable weeks
export const MIN_SEASONS = 2;    // earlier seasons needed before anything is compared
export const MAX_YEARS = 10;     // how many seasons back we look (crop history goes back ten years)
export const NOW_DAYS = 45;      // the newest clear pass must be this recent to stand for "now"
export const NOISE = 0.02;       // passes a day apart differ by about this with nothing changed
export const CHART_BACK = 182;   // the chart shows about six months up to now
export const CHART_AHEAD = 42;   // and six weeks of earlier seasons after it
const STEP = 7;
const DAY = 86_400_000;
const EPS = 1e-9;

const t = (iso) => Date.parse(iso);
const round = (v, p = 2) => { const r = Number(v.toFixed(p)); return r === 0 ? 0 : r; };   // never -0
const iso = (ms) => new Date(ms).toISOString();

// The same moment k years earlier, by the calendar (UTC). Feb 29 becomes Feb 28.
export function yearsBefore(ms, k) {
  const d = new Date(ms);
  const y = d.getUTCFullYear() - k; const m = d.getUTCMonth();
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
}

// passes: [{ t (ms), value }] oldest first, trusted only. → greenness at `at`, or null.
// A pass on the moment itself, or a straight line between the passes either side when they
// are no more than GAP_DAYS apart. Nothing is read past the first or last pass.
export function readAt(passes, at) {
  let before = null; let after = null;
  for (const p of passes) {
    if (p.t <= at) before = p;
    if (p.t >= at) { after = p; break; }
  }
  if (!before || !after) return null;
  if (before.t === after.t) return before.value;
  if (after.t - before.t > GAP_DAYS * DAY + EPS) return null;
  return before.value + ((after.value - before.value) * (at - before.t)) / (after.t - before.t);
}

// --- crops ---------------------------------------------------------------------------
// The crop map's classes that are not a named crop: land cover, "no data", and the "Other …"
// groups (also what an unknown code becomes). A season showing one of these cannot be said to
// have grown the same crop or a different one. Names as in land/crop-names.json.
const NOT_A_CROP = new Set(['background', 'no data', 'fallow or idle', 'forest', 'shrubland', 'barren', 'developed', 'water', 'wetlands',
  'not farmed', 'aquaculture', 'open water', 'ice or snow', 'built-up, open space', 'built-up', 'deciduous forest', 'evergreen forest',
  'mixed forest', 'grass or pasture', 'woody wetlands', 'herbaceous wetlands', 'clover or wildflowers']);
const key = (s) => String(s ?? '').trim().toLowerCase();
export const isNamedCrop = (name) => !!key(name) && !NOT_A_CROP.has(key(name)) && !key(name).startsWith('other');
const cropWords = (s) => key(s).replace(/[^a-z ]+/g, ' ').split(/\s+/).filter((w) => w && !['and', 'or', 'two', 'crop', 'crops'].includes(w)).map((w) => w.replace(/s$/, ''));

// Is crop a the same as crop b? true, false, or null when the names cannot tell:
// either is not a named crop, or one name holds the other ("wheat" and "Winter Wheat",
// "corn" and "Sweet Corn"), or a two-crop year shares a crop with the other.
export function sameCrop(a, b) {
  if (!isNamedCrop(a) || !isNamedCrop(b)) return null;
  const x = cropWords(a); const y = cropWords(b);
  if (x.join(' ') === y.join(' ')) return true;
  const sx = new Set(x); const sy = new Set(y);
  if (x.every((w) => sy.has(w)) || y.every((w) => sx.has(w))) return null;
  if ((/^two crops/.test(key(a)) || /^two crops/.test(key(b))) && x.some((w) => sy.has(w))) return null;
  return false;
}

// The crop map's main class for each year of an outline. cropYears: [{ year, cover: [{ name, share }] }]
export const mainCrops = (cropYears) => new Map((cropYears ?? []).filter((y) => y.cover?.length).map((y) => [y.year, y.cover[0].name]));

// This year's crop comes from the crop map only. It comes out early the next year, so during
// the season it is usually not known: then null. The farm's own list is a farm-wide entry,
// not this zone's crop this year, so it never stands in for it here (see listedCrop).
export function cropThisYear(history, year) {
  return history?.has(year) ? { name: history.get(year), from: 'map' } : null;
}
// The farm's own single listed crop, or null. Used only in a sentence that says "if".
export function listedCrop(farmCrops = []) {
  const listed = (farmCrops ?? []).filter((c) => typeof c === 'string' && c.trim());
  return listed.length === 1 ? listed[0].trim() : null;
}

// readings: one zone, as checkSeries() gives them: [{ date, value, status }].
// end: the report's last day (ISO). history: mainCrops() for this zone, or null when crop
// history is not available. farmCrops: the farm's own list (only ever used as an "if").
// → {
//   now        { date, value } the newest trusted pass up to `end`, no older than NOW_DAYS; or null
//   pending    { date, value } when the newest pass is a sharp drop still held back; else null
//   seasons    earlier seasons that have a pass near this date, newest first:
//              { year, date, value, passes, counted, crop, differs }
//              value    greenness on the same date that year, or null
//              counted  passes >= MIN_PASSES and value is not null
//              crop     the crop map's main class that year, or null
//              differs  true / false against this year's crop from the map; null when either
//                       is unknown or the names cannot tell (sameCrop)
//   held, counted   how many seasons there are, and how many count
//   enough     counted >= MIN_SEASONS and `now` is known
//   band       { low, high } of the counted seasons on now's date, or null
//   position   'above' | 'within' | 'below' | null
//   by         above: now − high; below: now − low (negative); within: null
//   fromLow, toHigh   now − low and high − now, when there is a band
//   crop       this year's crop from the crop map { name, from: 'map' }, or null
//   listed     when crop is null and crop history is known: the farm's single listed crop, or null
//   curve      [{ date, low, high }] weekly, from CHART_BACK days before now to CHART_AHEAD after;
//              low and high null where fewer than MIN_SEASONS counted seasons can be read
//   series     this year's trusted passes in the chart's span: [{ date, value, joined }]
//              joined: a line may be drawn from the pass before (at most GAP_DAYS apart)
// }
export function growth(readings, { end, history = null, farmCrops = [] }) {
  const endT = t(end);
  const rows = readings.filter((r) => t(r.date) <= endT).sort((a, b) => t(a.date) - t(b.date));
  const trusted = rows.filter((r) => r.status === 'ok' && Number.isFinite(r.value)).map((r) => ({ t: t(r.date), value: round(r.value) }));
  const last = trusted.at(-1);
  const now = last && endT - last.t <= NOW_DAYS * DAY + EPS ? last : null;
  const pending = rows.at(-1)?.status === 'unconfirmed' ? { date: rows.at(-1).date, value: round(rows.at(-1).value) } : null;
  const crop = now ? cropThisYear(history, new Date(now.t).getUTCFullYear()) : null;
  const listed = now && !crop && history ? listedCrop(farmCrops) : null;

  const seasons = [];
  if (now) {
    for (let k = 1; k <= MAX_YEARS; k += 1) {
      const at = yearsBefore(now.t, k);
      const near = trusted.filter((p) => Math.abs(p.t - at) <= AROUND_DAYS * DAY + EPS).length;
      if (!near) continue;
      const v = readAt(trusted, at);
      const year = new Date(at).getUTCFullYear();
      const c = history?.get(year) ?? null;
      seasons.push({
        k, year, date: iso(at), value: v === null ? null : round(v), passes: near,
        counted: near >= MIN_PASSES && v !== null,
        crop: c, differs: c && crop ? (sameCrop(c, crop.name) === null ? null : !sameCrop(c, crop.name)) : null,
      });
    }
  }
  const counted = seasons.filter((s) => s.counted);
  const enough = !!now && counted.length >= MIN_SEASONS;

  // The band on any day: lowest and highest of the counted seasons that can be read then.
  const bandAt = (ms) => {
    const vs = counted.map((s) => readAt(trusted, yearsBefore(ms, s.k))).filter((v) => v !== null);
    return vs.length >= MIN_SEASONS ? { low: round(Math.min(...vs)), high: round(Math.max(...vs)) } : null;
  };

  let band = null; let position = null; let by = null; let fromLow = null; let toHigh = null; const curve = [];
  if (enough) {
    band = { low: round(Math.min(...counted.map((s) => s.value))), high: round(Math.max(...counted.map((s) => s.value))) };
    position = now.value > band.high + EPS ? 'above' : now.value < band.low - EPS ? 'below' : 'within';
    by = position === 'above' ? round(now.value - band.high) : position === 'below' ? round(now.value - band.low) : null;
    fromLow = round(now.value - band.low); toHigh = round(band.high - now.value);
    for (let ms = now.t - CHART_BACK * DAY; ms <= now.t + CHART_AHEAD * DAY + EPS; ms += STEP * DAY) {
      const b = Math.abs(ms - now.t) < DAY / 2 ? band : bandAt(ms);
      curve.push({ date: iso(ms), low: b?.low ?? null, high: b?.high ?? null });
    }
  }
  const shown = now ? trusted.filter((p) => p.t >= now.t - CHART_BACK * DAY) : [];
  const series = shown.map((p, i) => ({ date: iso(p.t), value: p.value, joined: i > 0 && p.t - shown[i - 1].t <= GAP_DAYS * DAY + EPS }));

  return {
    now: now ? { date: iso(now.t), value: now.value } : null, pending,
    seasons: seasons.map(({ k: _, ...s }) => s),
    held: seasons.length, counted: counted.length, enough,
    band, position, by, fromLow, toHigh, crop, listed, curve, series,
  };
}

const n = (v) => v.toFixed(2);
const day = (s, year = false) => new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const plural = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const lower = (s) => String(s).toLowerCase();

// The words for one zone, from growth()'s answer. → { headline, notes }
export function words(g, { end }) {
  const notes = [];
  if (!g.now) {
    return {
      headline: g.pending
        ? `The newest pass, on ${day(g.pending.date)}, shows a sharp drop that is held back until a second clear pass agrees, and there is no other clear pass in the ${NOW_DAYS} days up to ${day(end)}. Nothing to compare yet.`
        : `No clear satellite pass in the ${NOW_DAYS} days up to ${day(end)}, so there is nothing to compare yet.`,
      notes,
    };
  }
  const years = g.seasons.filter((s) => s.counted).map((s) => s.year).sort();
  let headline;
  if (!g.enough) {
    headline = g.held === 0
      ? `Not enough history yet: we hold no earlier season of this field for this time of year. At least ${MIN_SEASONS} are needed.`
      : `Not enough history yet: we hold ${plural(g.held, 'earlier season')} of this field for this time of year, and ${g.counted === 0 ? 'none has' : g.counted === 1 ? 'only 1 has' : `${g.counted} have`} enough clear passes. At least ${MIN_SEASONS} are needed.`;
  } else {
    const at = `On ${day(g.now.date)} greenness was ${n(g.now.value)}`;
    const range = `the range of this field's ${plural(years.length, 'earlier season')} on the same date (${list(years.map(String))}: ${n(g.band.low)} to ${n(g.band.high)})`;
    headline = g.position === 'above' ? `${at}, above ${range}, by ${n(g.by)}.`
      : g.position === 'below' ? `${at}, below ${range}, by ${n(-g.by)}.`
      : `${at}, within ${range}: ${n(g.fromLow)} above the lowest and ${n(g.toHigh)} below the highest.`;
    if (g.by !== null && Math.abs(g.by) <= NOISE + EPS) notes.push(`That is about as much as two passes a day apart can differ with nothing changed on the ground.`);
  }
  if (g.pending) notes.push(`The newest pass, on ${day(g.pending.date)}, shows a sharp drop. It is not counted until a second clear pass agrees.`);
  const short = g.seasons.filter((s) => !s.counted).map((s) => s.year).sort();
  if (g.enough && short.length) notes.push(`Not counted, too few clear passes near this date or none close enough on each side of it: ${list(short.map(String))}.`);

  for (const s of g.seasons.filter((x) => x.differs)) notes.push(`In ${s.year} the crop map shows ${lower(s.crop)}, not ${lower(g.crop.name)} as this year, so that season is a weaker comparison.`);
  if (g.crop) {
    if (!isNamedCrop(g.crop.name)) {
      notes.push(`This year the crop map shows ${lower(g.crop.name)} for this zone rather than a named crop, so we cannot tell whether earlier seasons grew the same crop.`);
    } else {
      for (const s of g.seasons.filter((x) => x.crop && x.differs === null)) {
        notes.push(isNamedCrop(s.crop)
          ? `We cannot tell from the crop map's names whether ${s.year} (${lower(s.crop)}) grew the same crop as this year (${lower(g.crop.name)}).`
          : `In ${s.year} the crop map shows ${lower(s.crop)} rather than a named crop, so we cannot tell whether it grew the same crop as this year.`);
      }
    }
  } else if (g.seasons.some((s) => s.crop)) {
    notes.push('This year\'s crop is not on the crop map yet (each year\'s map comes out early the next year), so earlier seasons are not marked as a different crop.');
    const other = g.listed ? g.seasons.filter((s) => s.crop && sameCrop(s.crop, g.listed) === false) : [];
    if (other.length) {
      const named = list(other.map((s) => `${s.year} (${lower(s.crop)})`));
      notes.push(`Your farm's details list ${lower(g.listed)}. If this zone grows ${lower(g.listed)} this year, ${named} ${other.length === 1 ? 'is a weaker comparison' : 'are weaker comparisons'}.`);
    }
  }
  return { headline, notes };
}

// How the numbers were made, stored with the report so it reads the same next year.
export const METHOD = [
  `Each zone is compared only with its own earlier seasons. No other field, farm or customer is used. A season is the same date in an earlier year, up to ${MAX_YEARS} years back.`,
  `"Now" is the zone's newest clear satellite pass, if it is no older than ${NOW_DAYS} days. Each earlier season is read on the same date: a clear pass on that day, or a straight line between the clear passes either side of it when they are no more than ${GAP_DAYS} days apart.`,
  `An earlier season counts when it has at least ${MIN_PASSES} clear passes within ${AROUND_DAYS} days either side of that date and can be read on the date itself. With fewer than ${MIN_SEASONS} seasons that count, nothing is compared.`,
  'The band is the lowest and the highest of the seasons that count. Above or below means outside every one of them.',
  'This is the field\'s own past, which may itself have had good or bad years. Being within the band says the crop is like those years, not that it is doing well. A different crop in an earlier year makes that season a weaker comparison; those seasons are named. This year\'s crop is taken only from the USDA crop map, which comes out early the next year, so during the season it is usually not known and nothing is marked.',
  'This says how greenness compares, never why. Planting date, variety, weather, irrigation, pests and disease all change it, and from above they can look alike.',
];

// Zone names need not be unique: where one repeats, each gets a number, in the order the
// zones were made, so every line points at one zone without an id.
function distinct(names) {
  const total = new Map(); for (const x of names) total.set(x, (total.get(x) ?? 0) + 1);
  const k = new Map();
  return names.map((x) => { if (total.get(x) === 1) return x; k.set(x, (k.get(x) ?? 0) + 1); return `${x} (${k.get(x)})`; });
}

const TOP = 5;
const fix = (v, p) => (v === null || v === undefined ? null : Number(v.toFixed(p)));

// Arranges what is stored. farm, zones and crop are what the kit's farmOf(), zonesOf() and
// cropHealthByZone() give; land is landOf()'s answer, or null when crop history is not the
// customer's to use. → { title, summary, body }, or { empty: true } when no zone has a reading.
// The body holds names and numbers only: no ids, since outsiders read it by link.
export function compose({ farm, zones, crop, land }, { end }) {
  if (!crop.some((z) => z.readings.length)) return { empty: true };
  const acres = new Map(zones.map((z) => [z.id, z.acres]));
  const cropsOf = new Map((land ?? []).map((p) => [p.id, p.crops ?? null]));
  const names = distinct(crop.map((z) => z.name));

  const list = crop.map((z, i) => {
    const part = cropsOf.get(z.zone_id) ?? null;
    const years = part?.data?.years ?? null;
    // Why a zone has no crop history: the map does not cover it, the lookup failed, or not looked up yet.
    const cropHistory = years ? 'data' : part?.none ? 'none' : part?.failed ? 'failed' : 'pending';
    const g = growth(z.readings, { end, history: years ? mainCrops(years) : null, farmCrops: farm.crops });
    return { name: names[i], acres: fix(acres.get(z.zone_id), 1), ...g, ...words(g, { end }), cropHistory };
  });

  const counts = { above: 0, within: 0, below: 0 };
  for (const z of list) if (z.position) counts[z.position] += 1;
  const short = list.filter((z) => z.now && !z.enough);
  const unseen = list.filter((z) => !z.now);
  const highlights = [];
  const compared = counts.above + counts.within + counts.below;
  if (compared) {
    highlights.push(`Against their own earlier seasons on the same date: ${[
      counts.above && `${plural(counts.above, 'zone')} above the range`, counts.within && `${plural(counts.within, 'zone')} within it`, counts.below && `${plural(counts.below, 'zone')} below it`,
    ].filter(Boolean).join(', ')}.`);
  }
  for (const z of list.filter((x) => x.position && x.position !== 'within').slice(0, TOP)) highlights.push(`${z.name}: ${z.headline}`);
  if (short.length) highlights.push(`Not enough history yet to compare: ${short.length <= TOP ? short.map((z) => z.name).join(', ') : plural(short.length, 'zone')}.`);
  if (unseen.length) highlights.push(`No recent clear satellite pass: ${unseen.length <= TOP ? unseen.map((z) => z.name).join(', ') : plural(unseen.length, 'zone')}.`);

  const missing = [];
  if (short.length) missing.push(`Zones with fewer than ${MIN_SEASONS} earlier seasons that count are not compared. History builds up as the field is watched year after year.`);
  if (!land) missing.push('Crop history is not part of this account, so earlier seasons are not checked for a different crop.');
  else {
    const why = new Set(list.filter((z) => z.now).map((z) => z.cropHistory));
    if (why.has('none')) missing.push('The crop map does not cover some zones (it is US only, and skips outlines too small or too large for it), so their earlier seasons are not checked for a different crop.');
    if (why.has('failed')) missing.push('The crop map could not be read for some zones. It will be tried again; until then their earlier seasons are not checked for a different crop.');
    if (why.has('pending')) missing.push('Crop history has not been looked up yet for some zones, so their earlier seasons are not checked for a different crop.');
  }

  const years = [...new Set(crop.flatMap((z) => z.readings.map((r) => r.date.slice(0, 4))))].sort();
  const sources = ['Greenness is the NDVI index from Sentinel-2 satellite images, averaged over each zone; higher means more green cover. '
    + 'It shows how green, not why, and has not been checked against measurements on this farm. '
    + `Contains modified Copernicus Sentinel data ${years.join(', ')}.`];
  if (list.some((z) => z.seasons.some((s) => s.crop) || z.crop)) sources.push('Crop in earlier years: USDA NASS Cropland Data Layer, read from satellites by USDA; about 9 in 10 right for corn and soybeans, less for other crops.');

  return {
    title: `Season growth curve: ${farm.name}`,
    summary: highlights.join(' ') || 'Not enough history yet to compare any zone.',
    body: {
      farm: { name: farm.name, crops: farm.crops ?? [], acres: fix(farm.acres, 0) },
      asOf: end, highlights,
      zones: list.map(({ cropHistory: _, ...z }) => z),
      method: METHOD, missing, sources,
    },
  };
}
