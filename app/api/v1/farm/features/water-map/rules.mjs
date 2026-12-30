// =============================================================================
// water-map/rules.mjs: what the public maps say about where water is likely to collect.
// -----------------------------------------------------------------------------
// Pure: no database and no network, so every rule here has a unit test
// (tests/unit/water-map.test.mjs). feature.mjs asks the maps (sources.mjs) and measures
// with PostGIS; this file decides what the answers mean and how they are said.
//
// What it can say: which FEMA flood zones a field lies in, which of its soils the USDA soil
// survey describes as wet, and which streams, drainageways and ponds USGS maps there.
// What it cannot say: where water is now, or how long it stays. That needs radar.
// Every threshold here is a starting point; where each came from is in docs/features/water-map.md.
// =============================================================================

export const PARTS = ['flood', 'soil', 'water'];
export const MAX_ACRES = 60_000;   // the land profile's ceiling for one outline (land/land.mjs)
export const MAX_SPAN_DEG = 0.37;  // the land reader's window; a wider box would ask the maps for far too much
export const SHALLOW_WATER_TABLE_CM = 30;   // about 12 in: the shallow depth NRCS hydric soil criteria use
export const EDGE_M = 30;          // a stream this close to the outline counts as running along it
const SHOWN = 10;
const r3 = (x) => Math.max(0, Math.min(1, Number(x.toFixed(3))));
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

// Is a farm's middle in the United States? A hand-drawn outline of the land borders, as
// [lon, lat] corners, generous only over open sea. It follows the 49th parallel, the Great
// Lakes and their rivers, the Maine border, the Rio Grande and the Mexican border to within
// a few kilometres, so Canadian and Mexican towns beside the border are outside it. A farm
// within a few kilometres of a land border may be judged wrongly either way; the maps then
// say they have nothing there (see noCover below). Traced by hand, not from a survey.
const LOWER_48 = [
  // the 49th parallel, then the Northwest Angle, Rainy River and the boundary waters
  [-123.32, 49.0], [-95.15, 49.0], [-95.15, 49.38], [-94.83, 49.32], [-94.7, 48.78], [-94.6, 48.72],
  [-93.85, 48.63], [-93.4, 48.605], [-92.95, 48.62], [-92.45, 48.5], [-92.0, 48.33], [-91.55, 48.1],
  [-91.0, 48.2], [-90.4, 48.1], [-89.58, 48.0],
  // Lake Superior north of Isle Royale, the St. Marys River, Lake Huron
  [-88.37, 48.3], [-84.8, 46.92], [-84.36, 46.507], [-84.08, 46.45], [-84.05, 46.1], [-83.45, 45.97],
  [-82.5, 45.33], [-82.2, 44.0], [-82.42, 43.0],
  // the St. Clair River, Lake St. Clair and the Detroit River
  [-82.47, 42.85], [-82.52, 42.6], [-82.7, 42.45], [-82.92, 42.35], [-83.03, 42.325], [-83.074, 42.313],
  [-83.1, 42.29], [-83.12, 42.22], [-83.13, 42.05],
  // Lake Erie, the Niagara River, Lake Ontario
  [-82.68, 41.68], [-81.0, 42.25], [-80.0, 42.37], [-79.2, 42.7], [-78.93, 42.86], [-78.906, 42.906],
  [-79.01, 43.03], [-79.05, 43.1], [-79.06, 43.26], [-79.2, 43.45], [-78.0, 43.63], [-77.0, 43.62],
  [-76.45, 43.9], [-76.42, 44.08], [-76.3, 44.12], [-76.15, 44.25],
  // the St. Lawrence River, the 45th parallel, the Maine border, Passamaquoddy Bay
  [-75.95, 44.35], [-75.8, 44.45], [-75.5, 44.7], [-75.2, 44.88], [-74.99, 44.98], [-74.66, 45.0],
  [-71.5, 45.01], [-71.08, 45.3], [-70.85, 45.23], [-70.4, 45.75], [-70.25, 45.95], [-70.0, 46.7],
  [-69.23, 47.45], [-68.9, 47.18], [-68.3, 47.36], [-67.79, 47.07], [-67.78, 45.94], [-67.43, 45.6],
  [-67.3, 45.17], [-67.05, 45.0], [-66.98, 44.82],
  // the Atlantic, kept west of the Bahamas and north of Cuba, then the Gulf of Mexico
  [-67.2, 44.4], [-69.5, 42.9], [-69.6, 41.1], [-75.0, 35.0], [-80.2, 30.0], [-80.0, 28.5],
  [-79.6, 27.0], [-79.85, 25.5], [-80.2, 24.4], [-82.0, 24.35], [-83.2, 24.45], [-90.0, 25.5], [-96.8, 25.9],
  // the Rio Grande, El Paso to the Pacific
  [-97.14, 25.96], [-97.5, 25.88], [-97.95, 26.06], [-98.26, 26.09], [-98.82, 26.37], [-99.17, 26.56],
  [-99.44, 27.05], [-99.51, 27.5], [-99.8, 27.75], [-100.51, 28.7], [-100.9, 29.35], [-101.56, 29.8],
  [-102.3, 29.88], [-102.68, 29.74], [-102.95, 29.18], [-103.15, 28.97], [-103.6, 29.15], [-104.19, 29.45],
  [-104.39, 29.56], [-104.68, 30.14], [-105.0, 30.68], [-105.85, 31.29], [-106.2, 31.47], [-106.45, 31.76],
  [-106.53, 31.784], [-108.21, 31.784], [-108.21, 31.333], [-111.07, 31.333], [-114.81, 32.49], [-114.72, 32.72],
  [-117.12, 32.53],
  // the Pacific, and the Strait of Juan de Fuca and Haro Strait (Victoria is Canadian)
  [-119.0, 32.3], [-125.5, 40.0], [-125.5, 48.5], [-124.75, 48.49], [-124.0, 48.29], [-123.4, 48.22],
  [-123.24, 48.3], [-123.25, 48.68], [-123.05, 48.78],
];
const ALASKA = [
  // the 141st meridian, the panhandle along the Coast Mountains to Portland Canal, Dixon Entrance
  [-168.98, 72], [-141.0, 72], [-141.0, 60.3], [-139.07, 60.35], [-138.7, 59.9], [-137.6, 59.24],
  [-136.6, 59.15], [-135.47, 59.8], [-134.95, 59.4], [-134.1, 58.95], [-133.4, 58.4], [-132.0, 57.0],
  [-131.0, 56.4], [-130.1, 56.1], [-130.0, 55.9], [-130.0, 54.7], [-134.0, 54.5],
  // the Gulf of Alaska and the Aleutians, then the sea border with Russia to the Bering Strait
  [-160.0, 50.5], [-180, 50.5], [-180, 60.0], [-176.0, 62.0], [-172.0, 63.9], [-168.98, 65.0],
];
const box = (w, s, e, n) => [[w, s], [e, s], [e, n], [w, n]];
export const US_OUTLINES = [
  LOWER_48, ALASKA,
  box(172, 51, 180, 53.5),              // the western Aleutians
  box(-161, 18.5, -154, 22.5),          // Hawaii
  box(-68, 17.8, -65.2, 18.6),          // Puerto Rico, Vieques and Culebra
  box(-65.1, 18.28, -64.65, 18.375),    // St. Thomas and St. John (the British islands are north)
  box(-65.0, 17.6, -64.5, 17.85),       // St. Croix
  box(144.5, 13, 146.3, 20.8),          // Guam and the Northern Mariana Islands
  box(-171.2, -14.7, -168, -11),        // American Samoa
];
// Even-odd ray test: is the point inside the ring?
export function inRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]; const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export const inUS = (lat, lon) => isNum(lat) && isNum(lon) && US_OUTLINES.some((ring) => inRing(lat, lon, ring));

// A map covers "all" of a field at 99% or more. Below that, what we say names the share it covers.
export const FULL = 0.99;
// Neither FEMA nor the soil survey has a map of it: an empty answer from USGS may only mean
// the field is outside what these maps cover, so it is not said as "no stream here".
export const noCover = ({ flood, soil }) => flood?.none === 'no_map' && soil?.none === 'no_map';

// The box sent to FEMA and USGS instead of the outline: the outline's bounds, widened by
// about 50 m so a stream along the edge is found, and rounded outward to 3 decimals
// (about 100 m) so the exact field cannot be read back from it. → [w, s, e, n] or null
export function boxAround({ west, south, east, north }) {
  if (![west, south, east, north].every(isNum) || west > east || south > north) return null;
  const pad = 0.0005;
  const down = (v) => Math.floor((v - pad) * 1000) / 1000; const up = (v) => Math.ceil((v + pad) * 1000) / 1000;
  return [down(west), down(south), up(east), up(north)].map((v) => Number(v.toFixed(3)));
}
export const tooWide = (box) => !box || box[2] - box[0] > MAX_SPAN_DEG || box[3] - box[1] > MAX_SPAN_DEG;

// --- FEMA flood zones ------------------------------------------------------------------
// FEMA's own grouping. SFHA_TF = 'T' is the Special Flood Hazard Area: a 1% chance of
// flooding in any year (the "100-year flood"). Zone X shaded is 0.2% (the "500-year"),
// X unshaded is minimal hazard, D is possible but not studied.
export function floodClass(zone, subtype, sfha) {
  const z = String(zone ?? '').trim().toUpperCase(); const s = String(subtype ?? '').toUpperCase();
  if (sfha === true || sfha === 'T') return 'high';
  if (z === 'OPEN WATER') return 'water';
  if (z === 'D') return 'undetermined';
  if (z === 'X' || z === 'B' || z === 'C') return /0\.2\s*PCT|0\.2\s*PERCENT|0\.2-PCT|500/.test(s) || z === 'B' ? 'moderate' : 'minimal';
  if (/^(A|AE|AH|AO|AR|A99|V|VE|A\d+|V\d+)$/.test(z)) return 'high';   // in case the flag is missing
  return 'other';
}
export const FLOOD_WORDS = {
  high: 'High risk: a 1% or greater chance of flooding each year (FEMA\'s "100-year" flood zone)',
  moderate: 'Moderate risk: a 0.2% chance each year (FEMA\'s "500-year" flood zone)',
  minimal: 'Minimal flood hazard, as FEMA maps it',
  undetermined: 'Possible flood hazard that FEMA has not studied',
  water: 'Open water on FEMA\'s map',
  other: 'Another FEMA zone',
};

// rows: [{ zone, subtype, sfha, share }] from measuring FEMA's areas inside the outline.
// panels: the effective dates (ms) of the FEMA map panels under the box.
// → { data } or { none: 'no_map' } when no digital FEMA map covers any of it.
export function summarizeFlood(rows, panels = []) {
  const kept = (rows ?? []).filter((r) => isNum(r.share) && r.share > 0.0005);
  if (!kept.length) return { none: 'no_map' };
  const by = { high: 0, moderate: 0, minimal: 0, undetermined: 0, water: 0, other: 0 };
  const zones = new Map();
  for (const r of kept) {
    const kind = floodClass(r.zone, r.subtype, r.sfha);
    by[kind] += r.share;
    const key = `${r.zone}|${r.subtype ?? ''}`;
    const z = zones.get(key) ?? { zone: String(r.zone ?? '').slice(0, 20), subtype: r.subtype ? String(r.subtype).slice(0, 120) : null, kind, share: 0 };
    z.share += r.share; zones.set(key, z);
  }
  const mapped = r3(Math.min(1, kept.reduce((a, r) => a + r.share, 0)));
  const dates = (panels ?? []).filter(isNum).sort((a, b) => a - b);
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  return { data: {
    ...Object.fromEntries(Object.entries(by).map(([k, v]) => [k, r3(v)])), mapped,
    zones: [...zones.values()].map((z) => ({ ...z, share: r3(z.share) })).filter((z) => z.share > 0).sort((a, b) => b.share - a.share),
    effective_from: dates.length ? day(dates[0]) : null, effective_to: dates.length ? day(dates.at(-1)) : null,
  } };
}

// --- wet soils (USDA soil survey) -------------------------------------------------------
const WET_DRAINAGE = new Set(['Somewhat poorly drained', 'Poorly drained', 'Very poorly drained']);
// Why the survey's description makes a soil wet-prone. Each is the survey's own rating, not ours.
export const WET_WORDS = {
  drainage: 'the survey rates it somewhat poorly drained or wetter',
  ponding: 'the survey records ponding',
  water_table: 'the water table comes within about 12 in of the surface in some part of the year',
  runoff: 'hydrologic group D: water soaks in very slowly when the soil is wet',
  flooding: 'the survey records flooding',
};
// unit: { drainage, hydgroup, ponding_pct, water_table_cm, flooding } → reason keys, in WET_WORDS order
export function wetReasons(u) {
  const out = [];
  if (u?.drainage && WET_DRAINAGE.has(u.drainage)) out.push('drainage');
  if (isNum(u?.ponding_pct) && u.ponding_pct > 0) out.push('ponding');
  if (isNum(u?.water_table_cm) && u.water_table_cm <= SHALLOW_WATER_TABLE_CM) out.push('water_table');
  // D, or a dual group (A/D, B/D, C/D): D while the land is not drained.
  if (typeof u?.hydgroup === 'string' && /(^|\/)D$/.test(u.hydgroup.trim())) out.push('runoff');
  if (u?.flooding && u.flooding !== 'None') out.push('flooding');
  return out;
}

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
// units: [{ name, share, drainage, hydgroup, ponding_pct, water_table_cm, flooding }] as the
// survey gives them per map unit; version: when the survey was last saved (ISO date) or null.
// → { data } or { none: 'no_map' }
export function summarizeSoil(units, version = null) {
  const byName = new Map();
  for (const u of units ?? []) {
    const share = num(u.share);
    if (!(share > 0.0005) || typeof u.name !== 'string') continue;
    const row = byName.get(u.name);
    // The survey draws one soil as several units where counties were mapped apart.
    if (row) { row.share += share; continue; }
    const wt = num(u.water_table_cm);
    const clean = { name: u.name.slice(0, 160), share, drainage: u.drainage ?? null, hydgroup: u.hydgroup ?? null,
      ponding_pct: num(u.ponding_pct), water_table_cm: wt, water_table_in: wt === null ? null : Math.round(wt / 2.54),
      flooding: u.flooding && u.flooding !== 'None' ? u.flooding : null };
    byName.set(u.name, { ...clean, wet: wetReasons({ ...u, ponding_pct: num(u.ponding_pct), water_table_cm: wt }) });
  }
  const all = [...byName.values()].sort((a, b) => b.share - a.share || a.name.localeCompare(b.name));
  if (!all.length) return { none: 'no_map' };
  const sum = (list) => r3(list.reduce((a, s) => a + s.share, 0));
  const share = (k) => sum(all.filter((s) => s.wet.includes(k)));
  return { data: {
    mapped: sum(all),
    wet: sum(all.filter((s) => s.wet.length)),
    by_reason: Object.fromEntries(Object.keys(WET_WORDS).map((k) => [k, share(k)])),
    // Wet ones first, so they are not cut off by the list's length.
    units: [...all.filter((s) => s.wet.length), ...all.filter((s) => !s.wet.length)].slice(0, SHOWN)
      .map(({ water_table_cm, ...s }) => ({ ...s, share: r3(s.share) })),
    others: Math.max(0, all.length - SHOWN),
    version,
  } };
}

// --- streams, drainageways and ponds (USGS) ----------------------------------------------
// The hydrography's own labels. Connectors are drawn lines that carry the network through
// lakes and under roads; they are not water on the ground, so they are left out.
const LINE_KINDS = { 'channel line': 'stream', river: 'stream', stream: 'stream', 'stream/river': 'stream', drainageway: 'drainageway', canal: 'canal or ditch', 'canal/ditch': 'canal or ditch', 'artificial path': null };
const BODY_KINDS = { lake: 'lake or pond', 'lake/pond': 'lake or pond', reservoir: 'reservoir', river: 'river', canal: 'canal or ditch', 'ocean or great lake': 'open water', swamp: 'swamp or marsh', 'swamp/marsh': 'swamp or marsh' };
export function lineKind(label) {
  const k = String(label ?? '').trim().toLowerCase();
  if (k.includes('connector')) return null;
  return Object.hasOwn(LINE_KINDS, k) ? LINE_KINDS[k] : 'other channel';
}
export const bodyKind = (label) => { const k = String(label ?? '').trim().toLowerCase(); return Object.hasOwn(BODY_KINDS, k) ? BODY_KINDS[k] : 'other water'; };

// lines: [{ label, name, inside_ft, near }], bodies: [{ label, name, inside_acres, near }],
// each one feature that lies in the outline or within EDGE_M of it; dates: feature dates (ms).
// → { data }. No feature is an answer too: USGS maps none here.
export function summarizeWater(lines = [], bodies = [], dates = []) {
  const group = (list, kindOf, amount) => {
    const m = new Map();
    for (const f of list) {
      const kind = kindOf(f.label);
      if (!kind) continue;
      const name = typeof f.name === 'string' && f.name.trim() ? f.name.trim().slice(0, 120) : null;
      const key = `${kind}|${name ?? ''}`;
      const g = m.get(key) ?? { kind, name, [amount]: 0, pieces: 0 };
      g[amount] += isNum(f[amount]) ? f[amount] : 0; g.pieces++;
      m.set(key, g);
    }
    return [...m.values()].map((g) => ({ kind: g.kind, name: g.name, [amount]: amount === 'inside_ft' ? Math.round(g[amount]) : Number(g[amount].toFixed(1)),
      along_edge_only: g[amount] < (amount === 'inside_ft' ? 1 : 0.05) }))
      .sort((a, b) => b[amount] - a[amount] || a.kind.localeCompare(b.kind) || String(a.name).localeCompare(String(b.name))).slice(0, 30);
  };
  const ok = (dates ?? []).filter(isNum);
  return { data: {
    lines: group(lines, lineKind, 'inside_ft'),
    bodies: group(bodies, bodyKind, 'inside_acres'),
    mapped_to: ok.length ? new Date(Math.max(...ok)).toISOString().slice(0, 10) : null,
  } };
}

// --- one field, as the page shows it -----------------------------------------------------
const pct = (x) => (x > 0 && x < 0.01 ? 'under 1%' : `${Math.round(x * 100)}%`);
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

// The plain findings for one field, each a sentence. Nothing about what was not read, and
// "none" only where the map covers the whole field; otherwise the share it covers is named.
export function findings({ flood, soil, water }) {
  const out = [];
  const f = flood?.data; const s = soil?.data; const w = water?.data;
  if (f) {
    if (f.high > 0) out.push(`${pct(f.high)} of this field is in FEMA's high-risk flood zone.`);
    const way = (f.zones ?? []).filter((z) => /FLOODWAY/i.test(z.subtype ?? '')).reduce((a, z) => a + z.share, 0);
    if (way > 0) out.push(`${pct(way)} is in FEMA's regulatory floodway, the channel kept clear to carry a flood.`);
    if (f.moderate > 0) out.push(`${pct(f.moderate)} is in FEMA's moderate-risk ("500-year") zone.`);
    if (!f.high && !f.moderate) {
      out.push(f.mapped >= FULL ? 'FEMA maps no high- or moderate-risk flood zone in this field.'
        : `FEMA's digital map covers ${pct(f.mapped)} of this field and shows no high- or moderate-risk flood zone in that part.`);
    } else if (f.mapped < FULL) out.push(`FEMA's digital map covers only ${pct(f.mapped)} of this field.`);
  }
  if (s) {
    if (s.wet > 0) out.push(`The soil survey describes ${pct(s.wet)} of this field as wet-prone.${s.mapped < FULL ? ` It covers ${pct(s.mapped)} of the field.` : ''}`);
    else out.push(s.mapped >= FULL ? 'The soil survey describes none of this field as wet-prone.'
      : `The soil survey covers ${pct(s.mapped)} of this field and describes none of that part as wet-prone.`);
  }
  if (w) {
    const inside = w.lines.filter((l) => !l.along_edge_only);
    const drains = inside.filter((l) => l.kind === 'drainageway').reduce((a, l) => a + l.inside_ft, 0);
    const streams = inside.filter((l) => l.kind !== 'drainageway').reduce((a, l) => a + l.inside_ft, 0);
    if (streams) out.push(`USGS maps ${streams.toLocaleString('en-US')} ft of stream or ditch inside it.`);
    if (drains) out.push(`USGS maps ${drains.toLocaleString('en-US')} ft of drainageway inside it, where water runs after rain.`);
    const ponds = w.bodies.filter((b) => !b.along_edge_only);
    if (ponds.length) out.push(`${plural(ponds.length, 'pond, lake or other water body lies', 'ponds, lakes or other water bodies lie')} at least partly inside it.`);
    if (!inside.length && !ponds.length) {
      out.push(w.lines.length || w.bodies.length ? 'USGS maps water along the edge of this field but none inside it.'
        : noCover({ flood, soil }) ? 'USGS shows no stream, drainageway or pond here, but neither FEMA nor the soil survey has a map of this field, so it may lie outside what these maps cover.'
          : 'USGS maps no stream, drainageway or pond in or along this field.');
    }
  }
  return out;
}

// A stored part as the page gets it: what we have, when we read it, and whether the last
// try failed (then what we have is older than it should be).
export function partView(p) {
  if (!p) return null;
  if (p.data) return { data: p.data, at: p.at ?? null, stale: !!p.stale };
  if (p.none) return { none: p.none, at: p.at ?? null };
  return { failed: true };
}

// --- when each part is asked again ------------------------------------------------------
// Each part keeps its own next time. An answer (facts, or "nothing here") is kept 90 days.
// A failure is tried again after 1 hour, then 6, then 24, then once a week while it keeps
// failing, so a field that can never be read does not ask the maps every hour for ever.
export const KEEP_DAYS = 90;
export const RETRY_HOURS = [1, 6, 24, 168];
const H_MS = 3_600_000;
// had: the stored part before asking; answer: { data } | { none }, or null when the ask failed.
// → the part to store: { data|none|failed, at, stale?, fails?, due_at }
export function settlePart(had, answer, now = Date.now()) {
  if (answer) return { ...answer, at: new Date(now).toISOString(), due_at: new Date(now + KEEP_DAYS * 24 * H_MS).toISOString() };
  const fails = (Number.isInteger(had?.fails) ? had.fails : 0) + 1;
  const wait = RETRY_HOURS[Math.min(fails, RETRY_HOURS.length) - 1] * H_MS;
  // What we had is still what we had, marked old, with the day it was read.
  const kept = had?.data ? { data: had.data, at: had.at ?? null, stale: true } : had?.none ? { none: had.none, at: had.at ?? null } : { failed: true };
  return { ...kept, fails, due_at: new Date(now + wait).toISOString() };
}
export const partDue = (p, now = Date.now()) => !p || typeof p.due_at !== 'string' || !(Date.parse(p.due_at) > now);
// The row's next look: the soonest part.
export const nextTryOf = (parts) => new Date(Math.min(...parts.map((p) => Date.parse(p?.due_at)).map((t) => (Number.isFinite(t) ? t : 0)))).toISOString();

// --- the drainage report ---------------------------------------------------------------
const MM_PER_IN = 25.4;
// The rain the forecast expects over the next 3 and 7 days, from now. Hours the forecast
// gives no amount for are counted, so the total says "at least". → null without hours.
export function rainAhead(forecast, now = Date.now()) {
  const hours = Array.isArray(forecast?.hours) ? forecast.hours : [];
  const ahead = hours.filter((h) => { const t = Date.parse(h?.t); return t >= now - 3_600_000 && t < now + 7 * 86_400_000; });
  if (!ahead.length) return null;
  const sum = (days) => {
    const within = ahead.filter((h) => Date.parse(h.t) < now + days * 86_400_000);
    const known = within.filter((h) => isNum(h.rain_mm));
    const total = known.reduce((a, h) => a + h.rain_mm, 0) / MM_PER_IN;
    const covered = within.length ? (Date.parse(within.at(-1).t) - now) / 86_400_000 : 0;
    return { inches: known.length ? Number(total.toFixed(2)) : null, hours_without_amount: within.length - known.length,
      complete: known.length === within.length && covered >= days - 1 / 24 - 1e-9 };
  };
  const chance = Math.max(...ahead.map((h) => (isNum(h.pop) ? h.pop : -1)));
  return { issued_at: forecast.issued_at ? new Date(forecast.issued_at).toISOString() : null, next3: sum(3), next7: sum(7), top_chance: chance >= 0 ? chance : null };
}

const DATED = (iso) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : null);
const READ = (p) => (p?.at ? `, read ${DATED(p.at)}` : '');
const PART_WORDS = { flood: 'FEMA flood zones', soil: 'wet soils from the soil survey', water: 'USGS streams and ponds' };
const NONE_WORDS = {
  no_map: 'the map does not cover it', outline_too_large: 'the outline is too large to look up; smaller zones can be',
  too_much_mapped: 'the map has more there than can be read for one field; smaller zones can be', outside_us: 'it is outside the United States',
};

// fields: [{ name, acres, flood, soil, water, terrain }], each part as stored ({ data, at } |
// { none } | { failed } | null); terrain is the land profile's ({ data } | … | null).
// rain: rainAhead() or null. has: { land, weather } (the customer's own capabilities).
// more: there are more outlines than the report takes.
// → the stored report body, or null when not one field has anything from the maps.
// measured: drainage-watch's reportSection() or null. Stored as its own part of the report,
// beside the map findings: it adds no highlight, no finding and no score to them.
export function composeReport({ farm, fields, rain = null, has = {}, more = false, measured = null }) {
  const missing = []; const sources = new Set();
  let anything = false;
  const out = (fields ?? []).map((f) => {
    for (const part of PARTS) {
      const p = f[part];
      if (p?.data && p.stale) missing.push(`${f.name}: ${PART_WORDS[part]} could not be refreshed, so this is what the map said${READ(p)}.`);
      else if (!p?.data) missing.push(`${f.name}: no ${PART_WORDS[part]}. ${p?.none ? `${cap(Object.hasOwn(NONE_WORDS, p.none) ? NONE_WORDS[p.none] : 'the map has nothing for it')}.` : 'The map could not be reached.'}`);
    }
    if (f.flood?.data && f.flood.data.mapped < FULL) missing.push(`${f.name}: FEMA's digital map covers only ${pct(f.flood.data.mapped)} of it; the rest has no flood zone on the map, which is not the same as no risk.`);
    if (f.soil?.data && f.soil.data.mapped < FULL) missing.push(`${f.name}: the soil survey covers only ${pct(f.soil.data.mapped)} of it.`);
    // An empty USGS answer where neither other map reaches says nothing about the field.
    const blank = noCover(f) && f.water?.data && !f.water.data.lines.length && !f.water.data.bodies.length;
    if (f.flood?.data || f.soil?.data || (f.water?.data && !blank)) anything = true;
    const t = has.land ? f.terrain?.data ?? null : null;
    if (has.land && !t) missing.push(`${f.name}: no slope yet. ${f.terrain?.none === 'no_map' ? 'The elevation map does not cover it.' : 'Open the land tab to look it up.'}`);
    if (blank) missing.push(`${f.name}: USGS shows no stream or pond, but neither FEMA nor the soil survey has a map here, so the field may lie outside what these maps cover.`);
    const flood = f.flood?.data ?? null; const soil = f.soil?.data ?? null; const water = blank ? null : f.water?.data ?? null;
    if (flood) sources.add(`FEMA flood zones: Federal Emergency Management Agency, National Flood Hazard Layer${flood.effective_to ? `, map panels in effect from ${DATED(flood.effective_from)} to ${DATED(flood.effective_to)}` : ''}${READ(f.flood)}. Flood insurance maps: they show the chance of a river or coastal flood, not where rain water collects, and small streams are often not studied.`);
    if (soil) sources.add(`Wet soils: Soil Survey Staff, Natural Resources Conservation Service, USDA, Soil Survey Geographic (SSURGO) Database${soil.version ? `, version of ${DATED(soil.version)}` : ''}${READ(f.soil)}. It describes mapped areas, not single spots, and does not know about tile drains or ditches put in since.`);
    if (water) sources.add(`Streams, drainageways and ponds: U.S. Geological Survey, 3D Hydrography Program${water.mapped_to ? `, features dated up to ${DATED(water.mapped_to)}` : ''}${READ(f.water)}. Drawn from elevation and older maps; small ditches and tile lines are often missing, and a mapped channel may be dry most of the year.`);
    if (t) sources.add('Slope: U.S. Geological Survey, National Geospatial Program, 1/3 arc-second elevation (pixels about 33 ft across), through the land profile.');
    return {
      name: f.name, acres: isNum(f.acres) ? Number(f.acres.toFixed(1)) : null, flood, soil, water,
      slope: t ? { mean_pct: t.slope_mean_pct ?? null, level_share: isNum(t.slope_shares?.[0]) ? t.slope_shares[0] : null } : null,
      findings: findings(f),
    };
  });
  if (!anything) return null;
  if (more) missing.push(`Only the first ${out.length} fields are in this report.`);

  if (!has.weather) missing.push('Coming rain: weather warnings are not part of this account, so the forecast is not included.');
  else if (!rain) missing.push('Coming rain: no current forecast for this farm.');
  else {
    sources.add(`Coming rain: National Weather Service hourly forecast${rain.issued_at ? `, issued ${DATED(rain.issued_at)}` : ''}. A forecast, not a measurement.`);
    if (rain.next7.hours_without_amount || !rain.next7.complete) missing.push('Coming rain: the forecast leaves some hours without an amount or ends early, so the totals are at least what is shown.');
  }
  if (!has.land) missing.push('Slope: the soil and land profile is not part of this account.');
  missing.push('Where water is now, and how long it stays after rain: that needs radar images, which are not included.');

  const highlights = [];
  const wet = out.filter((f) => f.soil?.wet > 0).sort((a, b) => b.soil.wet - a.soil.wet);
  for (const f of wet.slice(0, 5)) highlights.push(`${f.name}: ${pct(f.soil.wet)} wet-prone soil, as the survey describes it.`);
  const high = out.filter((f) => f.flood?.high > 0);
  for (const f of high.slice(0, 5)) highlights.push(`${f.name}: ${pct(f.flood.high)} in FEMA's high-risk flood zone.`);
  if (!wet.length && !high.length) {
    // An all-clear only for what was read, over the whole of every field.
    const soilAll = out.every((f) => f.soil && f.soil.mapped >= FULL); const floodAll = out.every((f) => f.flood && f.flood.mapped >= FULL);
    if (soilAll && floodAll) highlights.push('The public maps show no wet-prone soil and no high-risk flood zone in these fields.');
    else {
      const said = (all, some, whole, part, absent) => highlights.push(all ? whole : some ? part : absent);
      said(soilAll, out.some((f) => f.soil), 'The soil survey shows no wet-prone soil in these fields.',
        'The soil survey shows no wet-prone soil in the parts of these fields it covers, but it does not cover all of them.',
        'Wet soils are not in this report: see what is missing.');
      said(floodAll, out.some((f) => f.flood), "FEMA's map shows no high-risk flood zone in these fields.",
        "FEMA's map shows no high-risk flood zone in the parts of these fields it covers, but it does not cover all of them.",
        'FEMA flood zones are not in this report: see what is missing.');
    }
  }
  if (rain && isNum(rain.next3?.inches)) {
    const amount = (r) => (isNum(r?.inches) ? `${!r.complete || r.hours_without_amount ? 'at least ' : ''}${r.inches.toFixed(2)} in` : null);
    const seven = amount(rain.next7);
    highlights.push(`Forecast: ${amount(rain.next3)} of rain over the next 3 days${seven ? `, ${seven} over 7` : '; the forecast gives no 7-day amount'}.`);
  }

  if (measured) sources.add(measured.source);
  return { farm: { name: farm.name, acres: isNum(farm.acres) ? Math.round(farm.acres) : null }, highlights, fields: out, rain, missing, sources: [...sources],
    ...(measured ? { measured } : {}) };
}
const cap = (s) => s[0].toUpperCase() + s.slice(1);
