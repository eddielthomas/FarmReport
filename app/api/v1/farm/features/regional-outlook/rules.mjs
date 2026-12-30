// =============================================================================
// regional-outlook/rules.mjs: the decisions, with no database and no network.
// -----------------------------------------------------------------------------
// A sourcing region is measured through the counties it lies in. Each county counts
// for as much of the region as lies inside it, and the Drought Monitor's own county
// numbers are added up with those weights. That assumes drought is spread evenly
// inside a county, which is the one thing these numbers cannot see past.
//
// Nothing here fills a gap: a county with no numbers is left out and reported as
// unmeasured, a week that is not there gives no comparison, and an answer we cannot
// read is no answer.
// =============================================================================

export const CLASSES = ['none', 'd0', 'd1', 'd2', 'd3', 'd4'];
// Starting points, not findings. The Drought Monitor comes out every Thursday for the
// Tuesday before, so a map is normally at most nine days old; past two weeks one was missed.
export const DROUGHT_OLD_DAYS = 14;
export const COMPARE_WEEKS = 4;

const DAY = 86_400_000;
const r1 = (x) => Math.round(x * 10) / 10;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// The box sent to find a region's counties: its bounds pushed outward to two decimals,
// about a kilometre. The outline itself never leaves us. → [west, south, east, north] or null
export function boxFor(b) {
  const v = [b?.west, b?.south, b?.east, b?.north];
  if (!v.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
  const [w, s, e, n] = v;
  if (w < -180 || e > 180 || s < -90 || n > 90 || w > e || s > n) return null;
  const down = (x) => Math.floor(x * 100 + 1e-7) / 100; const up = (x) => Math.ceil(x * 100 - 1e-7) / 100;
  return [Math.max(-180, down(w)), Math.max(-90, down(s)), Math.min(180, up(e)), Math.min(90, up(n))];
}

// One outline as the county service sent it → MultiPolygon coordinates of plain [lon, lat]
// pairs, [] when nothing with an area is left, or null when it is not an outline at all.
// The database is given only what has been checked here.
function outline(g) {
  if (g == null) return [];
  const polygons = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : null;
  if (!Array.isArray(polygons)) return null;
  const out = [];
  for (const polygon of polygons) {
    if (!Array.isArray(polygon)) return null;
    const rings = [];
    for (const ring of polygon) {
      if (!Array.isArray(ring)) return null;
      const points = [];
      for (const p of ring) {
        if (!Array.isArray(p) || typeof p[0] !== 'number' || typeof p[1] !== 'number' || !(Math.abs(p[0]) <= 180) || !(Math.abs(p[1]) <= 90)) return null;
        points.push([p[0], p[1]]);
      }
      if (points.length && (points[0][0] !== points.at(-1)[0] || points[0][1] !== points.at(-1)[1])) points.push([...points[0]]);
      if (points.length >= 4) rings.push(points);
      else if (!rings.length) break;   // the outer ring thinned away: the holes go with it
    }
    if (rings.length) out.push(rings);
  }
  return out;
}

// What the county service sent → [{ fips, name, state, geometry }], or null when it is not a
// list of counties. An empty list means "no county here", which we report as outside the
// United States, so anything we cannot read must not end up looking like one.
export function cleanCounties(features) {
  if (!Array.isArray(features)) return null;
  const out = [];
  for (const f of features) {
    const p = f?.properties ?? {};
    if (typeof p.fips !== 'string' || !/^\d{5}$/.test(p.fips)) return null;
    const coordinates = outline(f.geometry);
    if (!coordinates) return null;
    if (!coordinates.length) continue;   // a county thinned away to nothing has no area to share out
    out.push({
      fips: p.fips,
      name: typeof p.countyname === 'string' && p.countyname.trim() ? p.countyname.trim().slice(0, 60) : null,
      state: typeof p.state === 'string' && /^[A-Z]{2}$/.test(p.state) ? p.state : null,
      geometry: { type: 'MultiPolygon', coordinates },
    });
  }
  return features.length && !out.length ? null : out;
}

// Does the customer say this region is in the United States? Then an empty county answer
// cannot mean "outside the United States": the county map failed, and we ask again.
// Only the region's own country field decides; a point near a border proves nothing.
export function saysUS(country) {
  return /^(us|usa|u\.s\.a?\.?|united states( of america)?)$/i.test(String(country ?? '').trim());
}

// M/D/YYYY, the way the Drought Monitor's service takes dates.
export const usDate = (ms) => { const d = new Date(ms); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`; };

// One county in one week → { date, fips, parts } or null when it cannot be trusted. The six
// classes must be the "categorical" kind, each on its own, and add up to the whole county.
// The service's other kind counts a county in D2 as also in D1 and D0, which would be read
// here as far more drought than there is.
function reading(row) {
  const date = /^(\d{4}-\d{2}-\d{2})(T|$)/.exec(String(row?.mapDate ?? ''))?.[1];
  if (!date || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return null;
  if (typeof row.fips !== 'string' || !/^\d{5}$/.test(row.fips) || row.statisticFormatID !== 2) return null;
  const parts = CLASSES.map((k) => row[k]);
  if (!parts.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) return null;
  if (Math.abs(parts.reduce((a, b) => a + b, 0) - 100) > 0.5) return null;
  return { date, fips: row.fips, parts };
}

// counties: [{ fips, share }], share being the part of the region's outline in that county.
// rows: what the Drought Monitor sent for those counties over the last weeks.
// → { map_date, shares: { none, d0 … d4 }, in_drought, measured, before, change } or null.
//   shares      percent of the measured part of the region in each class, newest map
//   in_drought  D1 to D4 together (D0 is "abnormally dry", which is not drought)
//   measured    0..1: how much of the region's counted area had numbers
//   before      the same for the map COMPARE_WEEKS earlier, or null if that week, or any
//               county in it, is missing: a comparison of two different areas is no comparison
//   no_compare  why `before` is null: 'no_map' (no map that week) or 'part_missing' (the map
//               is there, but numbers for part of the region are missing in one of the weeks)
//   change      points of in_drought since `before`, or null
export function summarize(counties, rows, { weeks = COMPARE_WEEKS } = {}) {
  const list = (Array.isArray(counties) ? counties : []).filter((c) => c && typeof c.fips === 'string' && c.share > 0);
  const total = list.reduce((a, c) => a + c.share, 0);
  if (!(total > 0)) return null;
  const byDate = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const r = reading(row);
    if (!r) continue;
    if (!byDate.has(r.date)) byDate.set(r.date, new Map());
    byDate.get(r.date).set(r.fips, r.parts);
  }
  const at = (date) => {
    const got = byDate.get(date);
    if (!got) return null;
    let weight = 0; const sum = CLASSES.map(() => 0); const used = [];
    for (const c of list) {
      const parts = got.get(c.fips);
      if (!parts) continue;
      weight += c.share; used.push(c.fips);
      parts.forEach((v, i) => { sum[i] += v * c.share; });
    }
    if (!used.length) return null;
    const shares = Object.fromEntries(CLASSES.map((k, i) => [k, r1(sum[i] / weight)]));
    return { used: used.join(), weight, out: { map_date: date, shares, in_drought: r1((sum[2] + sum[3] + sum[4] + sum[5]) / weight) } };
  };
  const newest = [...byDate.keys()].sort().reverse().map(at).find(Boolean);
  if (!newest) return null;
  const then = day(Date.parse(`${newest.out.map_date}T00:00:00Z`) - weeks * 7 * DAY);
  const earlier = at(then);
  const before = earlier && earlier.used === newest.used ? earlier.out : null;
  return {
    ...newest.out, measured: Math.round((newest.weight / total) * 1000) / 1000, before,
    no_compare: before ? null : byDate.has(then) ? 'part_missing' : 'no_map',
    change: before ? r1(newest.out.in_drought - before.in_drought) : null,
  };
}

// → 'ok' | 'old' | 'unavailable'
export function droughtStatus(drought, now) {
  if (!drought?.map_date) return 'unavailable';
  return Math.floor((now - Date.parse(`${drought.map_date}T00:00:00Z`)) / DAY) > DROUGHT_OLD_DAYS ? 'old' : 'ok';
}

// --- NOAA's one-month outlook ---------------------------------------------------------
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "Jan 2027" → "2027-01". Anything else, such as a three-month season, is not ours to read.
export function outlookMonth(text) {
  const m = /^([A-Za-z]{3})\s+(\d{4})$/.exec(String(text ?? '').trim());
  const i = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return i < 0 ? null : `${m[2]}-${String(i + 1).padStart(2, '0')}`;
}

const LEANS = [[/^above$/i, 'above'], [/^below$/i, 'below'], [/^(normal|near normal|near)$/i, 'near'], [/^(ec|equal chances)$/i, 'equal']];

// The outlook areas found under one point → { month, issued, lean, prob }, or
// { outside: true } where the outlook does not reach, or null when it cannot be read.
//   lean  'above' | 'below' | 'near' | 'equal' (no lean either way)
//   prob  the edge of the shaded band the point is in: 33, 40, 50 … 90, meaning "at least
//         this chance". null for 'equal', which is a third each by definition.
// The bands do not overlap, so a point is in one, or two on a shared edge. More than that
// is the service answering for the whole country, which it does when it cannot read a point.
export function readOutlook(features) {
  if (!Array.isArray(features) || features.length > 2) return null;
  if (!features.length) return { outside: true };
  let best = null;
  for (const f of features) {
    const a = f?.attributes ?? {};
    const lean = LEANS.find(([re]) => re.test(String(a.cat ?? '').trim()))?.[1];
    const month = outlookMonth(a.valid_seas);
    if (!lean || !month) return null;
    const leaning = lean !== 'equal';
    if (leaning && !(typeof a.prob === 'number' && a.prob >= 33 && a.prob <= 100)) return null;
    const issued = typeof a.fcst_date === 'number' && a.fcst_date > 9e11 && a.fcst_date < 5e12 ? day(a.fcst_date) : null;
    const one = { month, issued, lean, prob: leaning ? Math.round(a.prob) : null };
    if (!best) { best = one; continue; }
    if (best.month !== one.month) return null;
    const bothLean = best.lean !== 'equal' && leaning;
    if (bothLean && best.lean !== one.lean) return null;   // two answers that disagree are no answer
    if ((best.lean === 'equal' && leaning) || (bothLean && one.prob > best.prob)) best = one;
  }
  return best;
}

// Temperature and precipitation together → { month, issued, temp, rain }, { outside: true },
// or null when either could not be read or they are for different months.
export function joinOutlook(temp, rain) {
  if (!temp || !rain) return null;
  if (temp.outside && rain.outside) return { outside: true };
  const a = temp.outside ? null : temp; const b = rain.outside ? null : rain;
  if (a && b && a.month !== b.month) return null;
  const pick = (x) => (x ? { lean: x.lean, prob: x.prob } : null);
  return { month: (a ?? b).month, issued: [a?.issued, b?.issued].filter(Boolean).sort().at(-1) ?? null, temp: pick(a), rain: pick(b) };
}

// → 'ok' | 'old' (its month is over) | 'unsupported' | 'unavailable'
export function outlookStatus(outlook, now) {
  if (!outlook) return 'unavailable';
  if (outlook.outside) return 'unsupported';
  const m = /^(\d{4})-(\d{2})$/.exec(outlook.month ?? '');
  if (!m) return 'unavailable';
  return now >= Date.UTC(Number(m[1]), Number(m[2]), 1) ? 'old' : 'ok';
}

// --- what the customer sees for one region ------------------------------------------------
// region: { id, name, area, shape } (shape is null while it has no outline)
// row:    what is stored for it, or null
// → status 'no_outline' | 'pending' | 'unavailable' | 'unsupported' | 'ok'
export function view(region, row, now) {
  const base = { id: region.id, name: region.name, area: region.area ?? null, covered: null, counties: null, drought: null, outlook: null };
  if (!region.shape) return { ...base, status: 'no_outline' };
  // Never one outline's numbers under another.
  const kept = row && row.shape === region.shape ? row : null;
  if (!kept || !Array.isArray(kept.counties)) return { ...base, status: kept?.error ? 'unavailable' : 'pending' };
  if (!kept.counties.length) return { ...base, status: 'unsupported' };
  // The counties are in, and the first drought and outlook answers are still on their way:
  // nothing has failed yet, so nothing is said to have failed.
  if (kept.drought == null && kept.outlook == null && !kept.error) return { ...base, status: 'pending' };
  const drought = kept.drought ?? null; const outlook = kept.outlook ?? null;
  const o = outlookStatus(outlook, now);
  return {
    ...base, status: 'ok',
    covered: typeof kept.covered === 'number' ? Math.round(kept.covered * 1000) / 1000 : null,
    counties: {
      count: kept.counties.length,
      main: [...kept.counties].sort((a, b) => b.share - a.share).slice(0, 3).map((c) => ({ name: c.name ?? null, state: c.state ?? null })),
    },
    drought: { status: droughtStatus(drought, now), ...(drought ?? {}) },
    outlook: o === 'ok' || o === 'old' ? { status: o, ...outlook } : { status: o },
  };
}
