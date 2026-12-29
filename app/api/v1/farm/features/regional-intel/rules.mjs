// =============================================================================
// regional-intel/rules.mjs: every decision of regional trends. Pure: no database, no clock.
// -----------------------------------------------------------------------------
// Two halves:
//
// 1. A farm's own monthly numbers (its "contribution"), worked out inside the farm's own
//    account from what other features already store:
//      greenness       the middle of the clear satellite readings of its zones (crop health)
//      event_coverage  the share of its waterings the soil probes could judge (response-iq)
//      probe_response  of those, the share where the probes rose (response-iq, the kit's
//                      majority rule)
//      water_in        inches applied over the wetted area someone checked (water-iq)
//    The last three come from the farm's own records, so they also need its data
//    agreement (farm-consent v1). Each is per crop and growth stage the grower set.
//
// 2. The disclosure rule for a group of farms. The database function
//    farm.regional_intel_cells() (684) applies it; cellOf() here is the same rule in
//    JavaScript, so the tests can check the two against each other and the notes can
//    point at one place. The thresholds are the same numbers as in the SQL; a unit test
//    reads them out of the migration and fails if they differ.
//
// Thresholds are starting points chosen by us, not findings. docs/features/regional-intel.md
// says where each came from.
// =============================================================================

// --- the disclosure rule -----------------------------------------------------------
export const MIN_FARMS = 5;          // a group needs at least this many farms
export const MIN_CUSTOMERS = 3;      // from at least this many separate accounts
export const MAX_TOP_SHARE = 0.5;    // and no account may hold more than this share of its farms, or of its acres
export const MONTHS = 12;            // months shown, newest first
export const STEPS = Object.freeze({ greenness: 0.02, event_coverage: 0.05, probe_response: 0.05, water_in: 0.1 });
export const METRICS = Object.freeze(['greenness', 'event_coverage', 'probe_response', 'water_in']);
// The three that come from the farm's own instrument records, so need the data agreement too.
export const RECORD_METRICS = Object.freeze(['event_coverage', 'probe_response', 'water_in']);
// The least a farm needs behind its own number before it is added at all.
export const MIN_SUPPORT = Object.freeze({ greenness: 1, event_coverage: 3, probe_response: 3, water_in: 1 });
export const BANDS = Object.freeze([[50, '50 or more'], [20, '20 to 49'], [10, '10 to 19'], [MIN_FARMS, '5 to 9']]);

// How many farms, said as a band: an exact count would let two months be subtracted.
export function band(n) {
  for (const [from, words] of BANDS) if (n >= from) return words;
  return null;
}

// To the nearest step, as the SQL does it (half away from zero). The SQL divides exact
// decimals, so 0.63 / 0.02 is 31.5 there and 31.4999… here: the small nudge makes them agree.
export function roundTo(v, step) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const k = Math.round(Math.abs(v) / step + 1e-9) * step * Math.sign(v);
  return Math.round(k * 100) / 100 + 0;
}

// Linear interpolation between order statistics, as Postgres's percentile_cont.
export function quantile(sorted, p) {
  if (!sorted.length) return null;
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at); const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

const median = (values) => quantile([...values].sort((a, b) => a - b), 0.5);

// May this group be shown? → null when it may, or why not (never shown to anyone: the
// viewer is not told a group exists unless it is shown).
// group: { farms, customers, topFarms, topAcres, acres }
export function refusal({ farms, customers, topFarms, topAcres, acres }) {
  if (farms < MIN_FARMS) return 'too_few_farms';
  if (customers < MIN_CUSTOMERS) return 'too_few_customers';
  if (topFarms > MAX_TOP_SHARE * farms) return 'one_customer_has_most_farms';
  if (!(acres > 0) || topAcres > MAX_TOP_SHARE * acres) return 'one_customer_has_most_acres';
  return null;
}

// One group of contributions (one month, crop, stage and measure, inside one area) →
// what may be shown, or null. rows: [{ tenantId, farmId, value, acres }], one per farm.
export function cellOf(metric, rows) {
  const byCustomer = new Map();
  for (const r of rows) {
    const t = byCustomer.get(r.tenantId) ?? { farms: 0, acres: 0 };
    t.farms += 1; t.acres += r.acres;
    byCustomer.set(r.tenantId, t);
  }
  const each = [...byCustomer.values()];
  const group = {
    farms: rows.length, customers: byCustomer.size, acres: rows.reduce((s, r) => s + r.acres, 0),
    topFarms: Math.max(0, ...each.map((t) => t.farms)), topAcres: Math.max(0, ...each.map((t) => t.acres)),
  };
  if (refusal(group)) return null;
  const sorted = rows.map((r) => r.value).sort((a, b) => a - b);
  const step = STEPS[metric];
  return { farms: band(rows.length), low: roundTo(quantile(sorted, 0.25), step), middle: roundTo(quantile(sorted, 0.5), step), high: roundTo(quantile(sorted, 0.75), step) };
}

// The database's cells → groups for the screen: one per measure, crop and stage, each with
// its months newest first. Anything the screen cannot read is dropped, not guessed.
export function groupCells(cells) {
  const groups = new Map();
  for (const c of cells) {
    if (!METRICS.includes(c.metric) || !STAGE_IDS.includes(c.stage) || typeof c.crop !== 'string') continue;
    const key = `${c.metric}|${c.crop}|${c.stage}`;
    if (!groups.has(key)) groups.set(key, { metric: c.metric, crop: c.crop, crop_name: cropName(c.crop), stage: c.stage, stage_name: stageName(c.stage), months: [] });
    groups.get(key).months.push({ month: dayText(c.period), farms: c.farms, low: num(c.low), middle: num(c.middle), high: num(c.high) });
  }
  const order = (m) => METRICS.indexOf(m);
  return [...groups.values()]
    .map((g) => ({ ...g, months: g.months.sort((a, b) => b.month.localeCompare(a.month)) }))
    .sort((a, b) => order(a.metric) - order(b.metric) || a.crop_name.localeCompare(b.crop_name) || STAGE_IDS.indexOf(a.stage) - STAGE_IDS.indexOf(b.stage));
}
const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const dayText = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

// --- crops and stages ---------------------------------------------------------------
// The grower's own choice in irrigation planning (farm.irrigation_zone). The names are those
// of irrigation-planning/crops.mjs and its STAGES (features may not import one another's
// folders): keep the two alike.
export const STAGE_IDS = Object.freeze(['initial', 'development', 'mid', 'late']);
const STAGE_NAMES = Object.freeze({ initial: 'Just planted', development: 'Growing', mid: 'Full cover', late: 'Ripening' });
const CROP_NAMES = Object.freeze({
  'corn-grain': 'Corn for grain', 'corn-sweet': 'Sweet corn', 'wheat-winter': 'Winter wheat', 'wheat-spring': 'Spring wheat',
  barley: 'Barley', oats: 'Oats', 'sorghum-grain': 'Grain sorghum', rice: 'Rice', soybeans: 'Soybeans', 'beans-dry': 'Dry beans',
  'beans-green': 'Green beans', peanuts: 'Peanuts', cotton: 'Cotton', sunflower: 'Sunflower', canola: 'Canola', potatoes: 'Potatoes',
  'sugar-beets': 'Sugar beets', 'alfalfa-hay': 'Alfalfa hay', lettuce: 'Lettuce', cabbage: 'Cabbage', broccoli: 'Broccoli',
  carrots: 'Carrots', 'onions-dry': 'Onions (dry)', tomatoes: 'Tomatoes', 'peppers-bell': 'Bell peppers', watermelon: 'Watermelon',
  cantaloupe: 'Cantaloupe', pumpkin: 'Pumpkin and winter squash',
});
export const CROP_RE = /^[a-z][a-z0-9-]{1,40}$/;   // as farm.irrigation_zone.crop
export const cropName = (key) => (Object.hasOwn(CROP_NAMES, key) ? CROP_NAMES[key]
  : String(key).replace(/-/g, ' ').replace(/^./, (s) => s.toUpperCase()));
export const stageName = (id) => (Object.hasOwn(STAGE_NAMES, id) ? STAGE_NAMES[id] : null);

// --- a farm's own numbers -------------------------------------------------------------

// The farm's own month: 'YYYY-MM-01'. `day` is 'YYYY-MM-DD'.
export const monthOf = (day) => `${String(day).slice(0, 7)}-01`;
export function nextMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}
// The day a moment fell on in a time zone, 'YYYY-MM-DD'. Unknown zones fall back to UTC.
export function dayIn(tz, when) {
  const d = when instanceof Date ? when : new Date(when);
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); }
  catch { return d.toISOString().slice(0, 10); }
}

// A clear reading, as field-watch counts one: checkSeries believes it, and it is a greenness value.
const clear = (r) => r?.status === 'ok' && typeof r.value === 'number' && Number.isFinite(r.value) && r.value >= -1 && r.value <= 1;

// Greenness for the zones of one crop and stage on one farm, in one month.
// zones: [{ acres, readings }] with readings already checked (cropHealthByZone) and already
// cut to the month and to the days since the farm said yes.
// → { value, support, zones, acres } or null when no zone has a clear reading.
// Each zone's middle reading counts once, so a zone seen often does not outweigh one seen once;
// the farm's number is the middle of its zones'.
export function greenness(zones) {
  const used = zones.map((z) => ({ acres: z.acres, values: (z.readings ?? []).filter(clear).map((r) => r.value) })).filter((z) => z.values.length);
  const support = used.reduce((s, z) => s + z.values.length, 0);
  if (support < MIN_SUPPORT.greenness) return null;
  return { value: r4(median(used.map((z) => median(z.values)))), support, zones: used.length, acres: sumAcres(used) };
}

// The kit's majority rule (response-iq/rules.mjs `majority`; keep the two alike): a depth
// responds when at least 2 of its exactly 3 probes rose by 0.003 or more.
export const RISE = 0.003;
// Only a rain-free watering with no other inside its response period is judged, as the
// response-iq tallies count them. A missing rain reading is not rain-free.
const rainFree = (mm) => mm !== null && mm !== undefined && Number(mm) === 0 && !(typeof mm === 'string' && mm.trim() === '');
// One watering → { judged, responded }. judged: at least one depth the rule could be applied to.
export function judgeWatering(w, probes) {
  if (!rainFree(w.rain_mm) || w.overlapped === true) return { judged: false, responded: false };
  const at = new Map();
  for (const p of probes) { if (!at.has(p.depth_cm)) at.set(p.depth_cm, []); at.get(p.depth_cm).push(p); }
  let judged = false; let responded = false;
  for (const ps of at.values()) {
    if (ps.length !== 3 || ps.some((p) => typeof p.rise !== 'number' || !Number.isFinite(p.rise))) continue;
    judged = true;
    if (ps.filter((p) => p.rise >= RISE - 1e-12).length >= 2) responded = true;
  }
  return { judged, responded };
}

// The waterings of one crop and stage on one farm in one month.
// zones: [{ acres, waterings: [{ judged, responded }] }]
// → { event_coverage, probe_response }, each { value, support, zones, acres } or null.
export function waterings(zones) {
  const all = zones.flatMap((z) => z.waterings.map((w) => ({ ...w, z })));
  const judged = all.filter((w) => w.judged);
  const zonesOf = (list) => [...new Set(list.map((w) => w.z))];
  const make = (list, hits) => ({ value: r4(hits / list.length), support: list.length, zones: zonesOf(list).length, acres: sumAcres(zonesOf(list)) });
  return {
    event_coverage: all.length >= MIN_SUPPORT.event_coverage ? make(all, judged.length) : null,
    probe_response: judged.length >= MIN_SUPPORT.probe_response ? make(judged, judged.filter((w) => w.responded).length) : null,
  };
}

// Meter intervals, the same rules as water-iq/rules.mjs `intervals` (keep the two alike):
// a register meter delivers the difference between two good readings, and a register that
// went down leaves that interval unknown; an interval meter's reading is what came through.
// readings [{ t, v, ok, day }] by time → [{ day, litres }] (litres null: not known)
export function intervals(mode, readings) {
  const good = (r) => r.ok && r.v !== null;
  const out = [];
  let prev = null;
  for (const r of readings) {
    if (mode === 'total') {
      if (!good(r)) continue;
      if (prev) out.push({ day: r.day, litres: r.v < prev.v ? null : r.v - prev.v });
      prev = r;
    } else {
      out.push({ day: r.day, litres: good(r) ? r.v : null });
      prev = r;
    }
  }
  return out;
}

// What a zone's meters delivered from `from` to `to` (days, inclusive). → litres, or null when
// any interval could not be read or there was nothing to read: never a part counted as the whole.
export function deliveredLitres(meters, from, to) {
  let litres = 0; let n = 0;
  for (const m of meters) {
    for (const iv of intervals(m.mode, m.readings)) {
      if (iv.day < from || iv.day > to) continue;
      n += 1;
      if (iv.litres === null) return null;
      litres += iv.litres;
    }
  }
  return n ? litres : null;
}

export const M2_PER_ACRE = 4046.8564224;
export const MM_PER_IN = 25.4;
// Inches applied over the checked wetted area, for the zones of one crop and stage.
// zones: [{ acres, litres, wetted_m2 }]; a zone with no checked wetted area, or whose delivery
// is not known, is left out. → { value, support, zones, acres } or null
export function waterInches(zones) {
  const used = zones.filter((z) => typeof z.litres === 'number' && Number.isFinite(z.litres) && z.litres >= 0 && z.wetted_m2 > 0);
  if (used.length < MIN_SUPPORT.water_in) return null;
  const mm = used.reduce((s, z) => s + z.litres, 0) / used.reduce((s, z) => s + z.wetted_m2, 0);   // 1 L/m² = 1 mm
  return { value: r4(mm / MM_PER_IN), support: used.length, zones: used.length, acres: sumAcres(used) };
}

const r4 = (v) => Math.round(v * 10_000) / 10_000 + 0;
const sumAcres = (zones) => Math.round(zones.reduce((s, z) => s + (Number(z.acres) > 0 ? Number(z.acres) : 0), 0) * 100) / 100;

// Everything one farm adds for one month: [{ crop, stage, metric, value, support, zones, acres }].
// zones: [{ crop, stage, acres, readings, waterings, litres, wetted_m2 }]; `records` says whether
// the farm's own records may be used (its data agreement). A group with no acres is left out:
// the database needs acres to see whether one customer holds most of a group.
export function contributions(zones, { records }) {
  const out = [];
  const cells = new Map();
  for (const z of zones) {
    if (!STAGE_IDS.includes(z.stage) || !CROP_RE.test(String(z.crop))) continue;
    const key = `${z.crop}|${z.stage}`;
    if (!cells.has(key)) cells.set(key, { crop: z.crop, stage: z.stage, zones: [] });
    cells.get(key).zones.push(z);
  }
  for (const { crop, stage, zones: zs } of cells.values()) {
    const add = (metric, v) => { if (v && v.acres > 0) out.push({ crop, stage, metric, ...v }); };
    add('greenness', greenness(zs));
    if (records) {
      const w = waterings(zs.map((z) => ({ acres: z.acres, waterings: z.waterings ?? [] })));
      add('event_coverage', w.event_coverage);
      add('probe_response', w.probe_response);
      add('water_in', waterInches(zs.map((z) => ({ acres: z.acres, litres: z.litres ?? null, wetted_m2: z.wetted_m2 ?? null }))));
    }
  }
  return out.sort((a, b) => a.crop.localeCompare(b.crop) || STAGE_IDS.indexOf(a.stage) - STAGE_IDS.indexOf(b.stage) || METRICS.indexOf(a.metric) - METRICS.indexOf(b.metric));
}

// --- saying yes ---------------------------------------------------------------------
export const HISTORY = 20;   // the newest changes shown on the farm page

// The body of "yes". It must name the version of the words the owner was shown.
export function readGive(body, current) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return { error: 'invalid_body' };
  if (typeof body.version !== 'string' || body.version.length > 32) return { error: 'version_must_be_text' };
  if (body.version !== current) return { error: 'not_the_current_version' };
  return {};
}

// Where a farm's yes stands. live: the newest row not withdrawn, or null. history rows carry names.
// → { state: 'given'|'outdated'|'not_given', current_version, live, history }
export function standing(live, history, current) {
  const at = (t) => (t ? new Date(t).toISOString() : null);
  const row = live ? history.find((h) => h.id === live.id) : null;
  return {
    state: !live ? 'not_given' : live.version === current ? 'given' : 'outdated',
    current_version: current,
    live: live ? { version: live.version, given_at: at(live.given_at), given_by: row ? row.given_by ?? null : null } : null,
    history: history.map((h) => ({ version: h.version, given_at: at(h.given_at), given_by: h.given_by ?? null, revoked_at: at(h.revoked_at), revoked_by: h.revoked_at ? h.revoked_by ?? null : null })),
  };
}

// --- areas (staff) ------------------------------------------------------------------
export const AREA_KINDS = Object.freeze(['county', 'district', 'cooperative']);
export const MAX_AREAS = 50;               // per account
export const MAX_POINTS = 5000;            // in one outline
export const MIN_AREA_ACRES = 640;         // one square mile: smaller is almost surely a mistake
export const MAX_AREA_ACRES = 32_000_000;  // 50,000 square miles

const clean = (s) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : null);
const position = (p) => Array.isArray(p) && p.length >= 2 && p.length <= 3 && p.every((x) => typeof x === 'number' && Number.isFinite(x))
  && p[0] >= -180 && p[0] <= 180 && p[1] >= -90 && p[1] <= 90;
const ring = (r) => Array.isArray(r) && r.length >= 4 && r.every(position)
  && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1];
const polygon = (p) => Array.isArray(p) && p.length >= 1 && p.length <= 100 && p.every(ring);

// A new area from staff. → { name, kind, outline } or { error }. outline is GeoJSON text.
export function readArea(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return { error: 'invalid_body' };
  for (const k of Object.keys(body)) if (!['name', 'kind', 'outline'].includes(k)) return { error: 'unknown_field' };
  const name = clean(body.name);
  if (!name || name.length < 2 || name.length > 120) return { error: 'invalid_name' };
  if (typeof body.kind !== 'string' || !AREA_KINDS.includes(body.kind)) return { error: 'invalid_kind' };
  const o = body.outline;
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { error: 'invalid_outline' };
  const polys = o.type === 'Polygon' ? [o.coordinates] : o.type === 'MultiPolygon' ? o.coordinates : null;
  if (!Array.isArray(polys) || !polys.length || polys.length > 100 || !polys.every(polygon)) return { error: 'invalid_outline' };
  const points = polys.reduce((s, p) => s + p.reduce((t, r) => t + r.length, 0), 0);
  if (points > MAX_POINTS) return { error: 'outline_too_detailed' };
  return { name, kind: body.kind, outline: JSON.stringify({ type: 'MultiPolygon', coordinates: polys }) };
}
