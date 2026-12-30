// =============================================================================
// report-land/rules.mjs: what counts as an outline, and what goes into the report.
// -----------------------------------------------------------------------------
// Pure: no database and no network, so every rule here has a unit test
// (tests/unit/report-land.test.mjs). feature.mjs measures the outline with PostGIS
// and asks the maps.
//
// The limits are starting points, not findings. Where each came from is in
// docs/features/report-land.md.
// =============================================================================

export const NAME_MAX = 80;
export const MAX_POINTS = 5000;      // corners in the whole outline, counted as sent
// Widest and tallest an outline may be, in degrees. The slope reader reads at most 4,000
// pixels of 1/10800 degree a side (MAX_SIDE in services/land-reader/land_reader.py), about
// 0.37 degrees. Anything wider would always come back without slope, so it is refused here.
export const MAX_SPAN_DEG = 0.37;
export const MIN_ACRES = 0.1;
export const MAX_ACRES = 60_000;     // the land profile's ceiling for one outline (land/land.mjs)
export const FRESH_DAYS = 180;       // the land profile looks again twice a year, for new map editions
export const CROP_YEARS = 10;        // YEARS in land/sources.mjs

export const PARTS = ['soil', 'crops', 'terrain'];
const DAY = 86_400_000;
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

// Where the three maps can have anything: generous boxes around the United States and the
// places its surveys cover, as [west, south, east, north]. An outline whose box touches none
// of them is refused before anyone is charged; one near a border is allowed, and the report
// then says which map does not cover it. A starting point, not a coverage map.
export const US_BOXES = [
  [-125.5, 24, -66.5, 49.5],     // the lower 48 states
  [-180, 51, -129.5, 72],        // Alaska
  [172, 51, 180, 53.5],          // the western Aleutians, past 180 degrees
  [-161, 18.5, -154, 22.5],      // Hawaii
  [-68, 17.5, -64.5, 18.7],      // Puerto Rico and the US Virgin Islands
  [144.5, 13, 146.3, 20.8],      // Guam and the Northern Mariana Islands
  [-171.2, -14.7, -168, -11],    // American Samoa
];
const touchesUs = (w, s, e, n) => US_BOXES.some(([bw, bs, be, bn]) => w <= be && e >= bw && s <= bn && n >= bs);

// → { name } or { error }. Control and invisible format characters (zero-width spaces,
// direction overrides) are taken out first, and a name needs a letter or a digit.
export function checkName(v) {
  if (typeof v !== 'string') return { error: 'name_required' };
  const name = v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!name || !/[\p{L}\p{N}]/u.test(name)) return { error: 'name_required' };
  if (name.length > NAME_MAX) return { error: 'name_too_long' };
  return { name };
}

// Is this a GeoJSON Polygon or MultiPolygon we are willing to measure? Everything that can
// be told without geometry: its form, the numbers, where on earth, how many corners, how
// far apart. Whether it crosses itself and how many acres it is are PostGIS's to say.
// → { geometry, points } with only longitude and latitude kept, or { error }
export function checkOutline(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return { error: 'outline_required' };
  if (v.type !== 'Polygon' && v.type !== 'MultiPolygon') return { error: 'outline_not_polygon' };
  const polygons = v.type === 'Polygon' ? [v.coordinates] : v.coordinates;
  if (!Array.isArray(polygons) || !polygons.length) return { error: 'outline_bad_coordinates' };
  let points = 0; let west = Infinity; let south = Infinity; let east = -Infinity; let north = -Infinity;
  const kept = [];
  for (const rings of polygons) {
    if (!Array.isArray(rings) || !rings.length) return { error: 'outline_bad_coordinates' };
    const polygon = [];
    for (const ring of rings) {
      if (!Array.isArray(ring)) return { error: 'outline_bad_coordinates' };
      points += ring.length;
      if (points > MAX_POINTS) return { error: 'outline_too_many_points' };
      const clean = [];
      for (const p of ring) {
        // A third number is a height; it is dropped.
        if (!Array.isArray(p) || p.length < 2 || p.length > 3 || !p.every(isNum)) return { error: 'outline_bad_coordinates' };
        const [lon, lat] = p;
        if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return { error: 'outline_off_the_map' };
        west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat);
        clean.push([lon, lat]);
      }
      const first = clean[0]; const last = clean.at(-1);
      if (clean.length < 4 || first[0] !== last[0] || first[1] !== last[1]) return { error: 'outline_ring_open' };
      polygon.push(clean);
    }
    kept.push(polygon);
  }
  if (east - west > MAX_SPAN_DEG + 1e-9 || north - south > MAX_SPAN_DEG + 1e-9) return { error: 'outline_too_spread_out' };   // 1e-9: rounding in the subtraction
  if (!touchesUs(west, south, east, north)) return { error: 'outline_outside_us' };
  return { points, geometry: v.type === 'Polygon' ? { type: 'Polygon', coordinates: kept[0] } : { type: 'MultiPolygon', coordinates: kept } };
}

// → the reason an area is refused, or null
export const checkSize = (acres) => (!(acres >= MIN_ACRES) ? 'outline_too_small' : acres > MAX_ACRES ? 'outline_too_large' : null);

// Is an answer we kept still new enough to use without asking again?
export const isFresh = (at, now = Date.now()) => now - Date.parse(at) < FRESH_DAYS * DAY;

// The promise's own answer if it comes within `ms`; otherwise it is refused here and the
// promise is left to finish on its own.
export const within = (promise, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`no answer within ${Math.round(ms / 1000)} s`)), ms);
  promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
});

// Asks each map about one outline, each on its own: one that fails or is slow never
// holds back the others. `kept` is what each said last time, `ask[part]()` asks now,
// `keep(part, answer)` stores an answer. An answer newer than 180 days is used as it is.
// One that arrives after we stopped waiting is still kept, for the next report.
// `finished()` is called once every question has ended, late ones included (or at once when
// nothing was asked), so the caller can let others ask about this outline again.
// → { soil, crops, terrain }, each { data, at, old? } | { none, at } | { failed: true }
export async function gather({ kept, ask, keep, waitMs, now = Date.now(), note = () => {}, finished = () => {} }) {
  const parts = {}; const asked = [];
  await Promise.all(PARTS.map(async (part) => {
    const had = kept?.[part] ?? null;
    if (had && isFresh(had.at, now)) { parts[part] = had; return; }
    const answer = (async () => {
      const got = { ...(await ask[part]()), at: new Date(now).toISOString() };
      await keep(part, got);
      return got;
    })();
    asked.push(answer);
    try { parts[part] = await within(answer, waitMs); } catch (e) {
      note(part, e);
      // What we knew before is still what we knew, dated: an answer, or "does not cover this place".
      parts[part] = had?.data || had?.none ? { ...had, old: true } : { failed: true };
    }
  }));
  Promise.allSettled(asked).then(() => finished()).catch(() => {});
  return parts;
}

// The parts that need asking: never answered, or answered more than 180 days ago.
export const due = (kept, now = Date.now()) => PARTS.filter((part) => !(kept?.[part] && isFresh(kept[part].at, now)));

// --- the report -------------------------------------------------------------------
const pct = (x) => (x > 0 && x < 0.01 ? 'under 1%' : `${Math.round(x * 100)}%`);
const feet = (n) => n.toLocaleString('en-US');
const dayOf = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

// CLASSES in services/land-reader/land_reader.py. The words are stored in the report, so
// a report made today reads the same if the classes are ever changed.
export const SLOPE_CLASSES = ['Nearly level, under 2%', 'Gentle, 2 to 5%', 'Rolling, 5 to 9%', 'Steep, 9 to 14%', 'Very steep, over 14%'];

const MAPS = {
  soil: { what: 'soil and drainage', map: 'the USDA soil survey' },
  crops: { what: 'crop history', map: "USDA's Cropland Data Layer" },
  terrain: { what: 'slope and height', map: 'the USGS elevation map' },
};
// no_map is the map's own answer. The two sizes are our readers' limits, not the map's:
// crop history needs 25 of the map's 30 m squares a year (MIN_PIXELS in land/sources.mjs),
// slope at most 4,000 pixels a side (land_reader.py).
// Each: (map, then) → the reason, said now or, when `then`, as what was true when last asked.
const WHY_NOT = {
  no_map: (map, then) => (then ? 'it did not cover this place' : `${map} does not cover this place`),
  outline_too_small: () => 'we do not read it for an outline this small',
  outline_too_large: () => 'we do not read it for an outline this large',
};
const NOTHING = (map, then) => (then ? 'it had nothing for this outline' : `${map} has nothing for this outline`);
// Each names the source and says what it cannot tell. `day` is when we read it.
const SOURCE = {
  soil: (day) => `Soil and drainage: Soil Survey Staff, Natural Resources Conservation Service, United States Department of Agriculture. Soil Survey Geographic (SSURGO) Database, read ${day}. It describes mapped areas, not single spots, and does not replace a soil test. Drainage is the class the survey gives each soil: it does not show tile drains, ditches or where water runs.`,
  crops: (day) => `Crop history: United States Department of Agriculture, National Agricultural Statistics Service, Cropland Data Layer, read ${day}. Read from satellite images, not reported by whoever farmed the land. USDA says a state's main crops are usually 85 to 95% right, and other crops less. It does not show yields or how the land was farmed.`,
  terrain: (day) => `Slope and height: map services and data available from U.S. Geological Survey, National Geospatial Program (1/3 arc-second elevation, pixels about 33 ft across), read ${day}. Terraces, ditches and tile lines are smaller than a pixel and do not show.`,
};
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// What we have for each part: { data, at, old? } | { none: reason } | { failed: true } | null.
// → the stored report body, or null when not one map had anything to say.
// `charged` is false when a part neither came back nor had an earlier answer to use (its
// map could not be reached): the report is still made, says which part, and costs nothing
// (owner's decision of 2026-12-29, docs/features/report-land.md). A map's own answer that
// it has nothing here ({ none }) is an answer, and an earlier answer used with its date is
// the part, so neither makes a report free.
export const unreached = (parts) => PARTS.filter((part) => { const p = parts?.[part]; return !p?.data && !p?.none; });

export function compose({ name, acres, near = null, shape = null, parts }) {
  const missing = []; const sources = []; const got = {};
  for (const part of PARTS) {
    const p = parts?.[part] ?? null; const { what, map } = MAPS[part];
    if (p?.data) {
      got[part] = p.data;
      sources.push(SOURCE[part](dayOf(p.at)));
      if (p.old) missing.push(`${cap(what)}: ${map} could not be reached for this report, so this is what it said on ${dayOf(p.at)}.`);
    } else {
      got[part] = null;
      const why = p?.none ? (Object.hasOwn(WHY_NOT, p.none) ? WHY_NOT[p.none] : NOTHING)(map, !!p.old) : null;
      missing.push(!p?.none ? `No ${what}: ${map} could not be reached when this report was made.`
        : p.old ? `No ${what}: ${map} could not be reached for this report. When we last asked, on ${dayOf(p.at)}, ${why}.`
        : `No ${what}: ${why}.`);
    }
  }
  const { soil, crops, terrain } = got;
  if (!soil && !crops && !terrain) return null;

  if (soil && soil.mapped < 0.995) missing.push(`Soil: the survey covers ${pct(soil.mapped)} of this outline. The rest is not mapped.`);
  if (crops && crops.years.length < CROP_YEARS) missing.push(`Crop history: ${crops.years.length} of the last ${CROP_YEARS} mapped years could be read for this outline.`);

  const highlights = [];
  if (soil?.soils[0]) highlights.push(`Main soil: ${soil.soils[0].name}, ${pct(soil.soils[0].share)} of the outline.`);
  const drains = soil?.drainage.find((d) => d.name !== 'Not rated');
  if (drains) highlights.push(`Most common drainage class: ${drains.name.toLowerCase()}, ${pct(drains.share)} of the outline.`);
  const newest = crops?.years[0];
  if (newest) highlights.push(`${newest.year}, the newest year mapped: ${newest.cover.map((c) => `${c.name} ${pct(c.share)}`).join(', ')}.`);
  if (terrain) highlights.push(`Average slope ${terrain.slope_mean_pct}%, from ${feet(terrain.low_ft)} to ${feet(terrain.high_ft)} ft above sea level.`);
  const absent = PARTS.filter((part) => !got[part]).map((part) => MAPS[part].what);
  if (absent.length) highlights.push(`Not in this report: ${absent.join('; ')}. The reason is under "What is missing".`);
  const down = unreached(parts).map((part) => MAPS[part].what);
  const charged = down.length === 0;
  if (!charged) highlights.push(`Not charged: ${down.join('; ')} could not be reached, so this report cost no credits. Make it again later for the whole report.`);

  return {
    name, acres: Number(acres.toFixed(1)), near, shape, highlights, soil, crops,
    terrain: terrain && { low_ft: terrain.low_ft, high_ft: terrain.high_ft, slope_mean_pct: terrain.slope_mean_pct,
      slopes: SLOPE_CLASSES.map((label, i) => ({ label, share: terrain.slope_shares?.[i] ?? null })) },
    missing, sources, charged,
  };
}
