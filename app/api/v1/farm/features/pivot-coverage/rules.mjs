// =============================================================================
// pivot-coverage/rules.mjs: parts of a centre pivot that read warm again and again.
// Pure: no database, no clock (the caller passes `today`).
// -----------------------------------------------------------------------------
// RF2 board, "New high-value combinations", row 4: "Convert pivot track and nozzle sectors to
// actual irrigated footprint. Stack matched thermal residuals over rotations. Flag repeating
// arcs for nozzle inspection. Control for tracks, crop rows and shadows."
//
// The heat figures are the AGEO experimenter's (decision D1): per pixel, per satellite pass,
// a matched surface-temperature residual in kelvin with its uncertainty, and masks for the
// pixels the experimenter set aside (tracks, crop rows, shadow, cloud). This file fits
// nothing and processes no image. It only:
//
//   1. places each pixel under the pivot: its distance from the centre and its bearing
//      (clockwise from north), so it falls in one ring (between two edges along the arm) and
//      one sector (a wedge of the swept arc): a "part" of the pivot;
//   2. sets pixels aside: outside the footprint or the swept arc; masked by the experimenter;
//      within TRACK_BUFFER of a tower's wheel track; at the outer edge, where a pixel mixes in
//      the land beyond; no value or no uncertainty;
//   3. per pass, compares each part with the rest of the same pivot on the same pass (same
//      crop, same weather, same time of day): the part's median residual minus the median of
//      every usable pixel outside it. A part is "warm" on a pass when it is at least WARM_K
//      warmer than the rest AND warmer by more than the median uncertainty of its pixels;
//   4. judges each part over its last WINDOW_N comparable passes within WINDOW_DAYS: flagged
//      when at least NEED of them were warm. Fewer comparable passes: not judged;
//   5. holds a flag back when the arm stood in much the same place at every warm pass (the
//      part the arm reaches last before a pass is always the driest), when that is known;
//   6. groups the flags into checks: a ring warm most of the way round (the nozzles along
//      that stretch of the arm), a sector warm across most rings (that wedge's settings),
//      or a single part.
//
// Every setting below is a PROVISIONAL starting point (see docs/features/pivot-coverage.md for
// where each comes from). None has been checked against field reports, and every answer says
// so: "Needs checking before use". A flag is a reason to look, never a diagnosis.
// =============================================================================

export const WARM_K = 2;            // the RF2 kit's review mark, as thermal-iq uses it (provisional)
export const MIN_PIXELS = 3;        // usable pixels a part needs on a pass to be read (ours, provisional)
export const WINDOW_N = 5;          // the last five comparable passes (task brief; persistence-iq's count)
export const NEED = 3;              // three of the five (task brief, provisional)
export const WINDOW_DAYS = 60;      // thermal passes are sparser than greenness passes (ours, provisional)
export const STALE_DAYS = 21;       // matches field-watch (provisional)
export const PASS_COVER = 0.5;      // a pass must read at least half the parts that can be read (ours)
export const GROUP_SHARE = 0.5;     // a ring or sector check: at least half its judged parts flagged (ours)
export const ORDER_SPREAD_DEG = 90; // the arm's positions at the warm passes must spread this far (ours)
export const MAX_PARTS = 400;       // rings × sectors at most

export const NEEDS_CHECKING = 'Needs checking before use: not yet validated against field reports';

const M_PER_DEG_LAT = 110_540;
const M_PER_DEG_LNG = 111_320;
const FT_PER_M = 3.28084;
const DAY = 86_400_000;
const dayNo = (ymd) => Date.parse(`${ymd}T00:00:00Z`) / DAY;
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;
const num = (v) => typeof v === 'number' && Number.isFinite(v);

export function median(values) {
  const v = values.filter(num).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// The median of a sorted list once the values of a sorted sub-list are taken out, in one walk.
export function medianWithout(all, part) {
  const n = all.length - part.length;
  if (n <= 0) return null;
  const want = n % 2 ? [Math.floor(n / 2)] : [n / 2 - 1, n / 2];
  const got = [];
  let j = 0; let at = 0;
  for (let i = 0; i < all.length && got.length < want.length; i += 1) {
    if (j < part.length && all[i] === part[j]) { j += 1; continue; }
    if (at === want[got.length]) got.push(all[i]);
    at += 1;
  }
  return got.length === want.length ? got.reduce((a, b) => a + b, 0) / got.length : null;
}

// Distance (m) and bearing (degrees clockwise from north, 0..360) of a point from the centre.
// A flat-earth approximation: under a kilometre from the centre it is off by far less than a pixel.
export function polar([lng0, lat0], lng, lat) {
  const dx = (lng - lng0) * M_PER_DEG_LNG * Math.cos((lat0 * Math.PI) / 180);
  const dy = (lat - lat0) * M_PER_DEG_LAT;
  let b = (Math.atan2(dx, dy) * 180) / Math.PI;
  if (b < 0) b += 360;
  return { d: Math.hypot(dx, dy), b: b >= 360 ? b - 360 : b };
}

// The pivot as this file needs it. layout: { center: [lng, lat] | null, radius_m | null,
// arc_from_deg, arc_to_deg (both null: a full circle), sector_deg, towers_m, rings_m, track_buffer_m }
// → { ok: true, shape } or { ok: false, missing }.
export function shapeOf(layout) {
  const c = layout?.center;
  if (!Array.isArray(c) || !num(c[0]) || !num(c[1]) || !num(layout.radius_m) || layout.radius_m <= 0) return { ok: false, missing: 'geometry' };
  const radius = layout.radius_m;
  const full = layout.arc_from_deg === null || layout.arc_from_deg === undefined;
  const from = full ? 0 : layout.arc_from_deg;
  const span = full ? 360 : (((layout.arc_to_deg - from) % 360) + 360) % 360 || 360;
  const width = layout.sector_deg;
  const sectors = Math.ceil(span / width - 1e-9);
  const towers = (layout.towers_m ?? []).filter((t) => num(t) && t > 0 && t < radius);
  const inner = (layout.rings_m?.length ? layout.rings_m : towers).filter((t) => num(t) && t > 0 && t < radius);
  const edges = [0, ...[...new Set(inner)].sort((a, b) => a - b), radius];
  const rings = edges.length - 1;
  if (rings * sectors > MAX_PARTS) return { ok: false, missing: 'too_many_parts' };
  return { ok: true, shape: { center: c, radius, full, from, span, width, sectors, rings, edges, towers, buffer: layout.track_buffer_m ?? 0 } };
}

const sectorBounds = (s, i) => {
  const a = s.from + i * s.width;
  const b = s.from + Math.min((i + 1) * s.width, s.span);
  return [a % 360, b % 360 === 0 && b > 0 ? 360 : b % 360];
};
// Is a part big enough for this pass's pixels to say anything about it? Both its length along
// the arm and its width along the arc (at its middle) must be at least one native pixel.
export function partFits(s, ring, sector, pixelM) {
  const inner = s.edges[ring]; const outer = s.edges[ring + 1];
  const [a, b] = sectorBounds(s, sector);
  const deg = ((b - a) + 360) % 360 || 360;
  const arc = ((inner + outer) / 2) * ((deg * Math.PI) / 180);
  return outer - inner >= pixelM && arc >= pixelM;
}

// Where one pixel falls. → { ring, sector } or { aside: why }
export function place(s, pixelM, px) {
  if (!num(px.lng) || !num(px.lat)) return { aside: 'no_value' };
  const { d, b } = polar(s.center, px.lng, px.lat);
  if (d > s.radius) return { aside: 'outside' };
  const off = (((b - s.from) % 360) + 360) % 360;
  if (!s.full && off >= s.span) return { aside: 'outside' };
  if (px.mask) return { aside: 'masked' };
  if (d > s.radius - pixelM / 2) return { aside: 'edge' };
  if (s.towers.some((t) => Math.abs(d - t) < s.buffer)) return { aside: 'track' };
  if (!num(px.residual_k) || !(num(px.uncertainty_k) && px.uncertainty_k > 0)) return { aside: 'no_value' };
  let ring = s.edges.findIndex((e, i) => i < s.edges.length - 1 && d >= e && d < s.edges[i + 1]);
  if (ring < 0) ring = s.rings - 1;
  const sector = Math.min(Math.floor(off / s.width), s.sectors - 1);
  return { ring, sector };
}

const key = (ring, sector) => `${ring}:${sector}`;

// One pass. pass: { day, pixel_m, bearing_deg, pixels: [{ lng, lat, residual_k, uncertainty_k, mask }] }
// → { day, comparable, cover, aside: {why: n}, parts: Map(key → { pixels, excess_k, uncertainty_k, warm }) }
export function readPass(s, pass) {
  const aside = { outside: 0, masked: 0, edge: 0, track: 0, no_value: 0 };
  const byPart = new Map();
  const usable = [];
  for (const px of pass.pixels ?? []) {
    const p = place(s, pass.pixel_m, px);
    if (p.aside) { aside[p.aside] += 1; continue; }
    const k = key(p.ring, p.sector);
    if (!byPart.has(k)) byPart.set(k, []);
    byPart.get(k).push(px);
    usable.push({ k, r: px.residual_k });
  }
  let readable = 0;
  for (let ring = 0; ring < s.rings; ring += 1) for (let sec = 0; sec < s.sectors; sec += 1) if (partFits(s, ring, sec, pass.pixel_m)) readable += 1;
  const parts = new Map();
  const all = usable.map((u) => u.r).sort((a, b) => a - b);
  for (const [k, pxs] of byPart) {
    const [ring, sec] = k.split(':').map(Number);
    if (pxs.length < MIN_PIXELS || !partFits(s, ring, sec, pass.pixel_m)) continue;
    const rest = medianWithout(all, pxs.map((p) => p.residual_k).sort((a, b) => a - b));
    if (rest === null) continue;
    const excess = median(pxs.map((p) => p.residual_k)) - rest;
    const u = median(pxs.map((p) => p.uncertainty_k));
    parts.set(k, { pixels: pxs.length, excess_k: excess, uncertainty_k: u, warm: excess >= WARM_K && excess > u });
  }
  const cover = readable ? parts.size / readable : 0;
  return { day: pass.day, bearing_deg: num(pass.bearing_deg) ? pass.bearing_deg : null, pixel_m: pass.pixel_m, readable, comparable: readable > 0 && cover >= PASS_COVER, cover, aside, parts };
}

// The smallest arc holding every bearing, in degrees.
export function spread(bearings) {
  if (bearings.length < 2) return 0;
  const b = [...bearings].map((x) => ((x % 360) + 360) % 360).sort((x, y) => x - y);
  let gap = 360 - b.at(-1) + b[0];
  for (let i = 1; i < b.length; i += 1) gap = Math.max(gap, b[i] - b[i - 1]);
  return 360 - gap;
}

// One part over its passes (oldest first, from readPass) → its judgement.
export function judgePart(read, ring, sector) {
  const k = key(ring, sector);
  const seen = read.filter((p) => p.comparable && p.parts.has(k));
  if (!seen.length) return { ring, sector, state: 'unseen', window: [] };
  const last = seen.at(-1).day;
  const window = seen.filter((p) => dayNo(last) - dayNo(p.day) <= WINDOW_DAYS).slice(-WINDOW_N).map((p) => {
    const x = p.parts.get(k);
    return { day: p.day, bearing_deg: p.bearing_deg, pixels: x.pixels, excess_k: x.excess_k, uncertainty_k: x.uncertainty_k, warm: x.warm };
  });
  if (window.length < WINDOW_N) return { ring, sector, state: 'too_few', window, through: last };
  const warm = window.filter((w) => w.warm);
  if (warm.length < NEED) return { ring, sector, state: 'judged', flagged: false, warm: warm.length, window, through: last };
  const bearings = warm.map((w) => w.bearing_deg);
  const known = bearings.every((b) => b !== null);
  const held = known && spread(bearings) < ORDER_SPREAD_DEG;
  return { ring, sector, state: 'judged', flagged: !held, held, order_checked: known, warm: warm.length, window, through: last };
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const compass = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
const ft = (m) => Math.round(m * FT_PER_M);
const say = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export function partWords(s, ring, sector) {
  const [a, b] = sectorBounds(s, sector);
  const along = `${ft(s.edges[ring])} to ${ft(s.edges[ring + 1])} ft from the centre`;
  const wedge = `${Math.round(a)}° to ${Math.round(b)}° (${compass(a)} to ${compass(b)})`;
  return { along, wedge, ring_no: ring + 1, sector_no: sector + 1 };
}

export const ALTERNATIVES = Object.freeze([
  'The order the pivot watered in: the part the arm reached last before the pass is the driest and reads warmer.',
  'Bare or lighter soil, a thinner stand, a different crop or a later planting in that part.',
  'Slope, or soil that holds less water, in that part.',
  'Wheel tracks, crop rows or shadows that the masks and the track buffer did not catch.',
  'Thermal pixels close to the size of the part, which mix in the parts beside it.',
]);

const evidence = (j) => ({
  ring: j.ring + 1, sector: j.sector + 1, warm: j.warm, of: j.window.length,
  passes: j.window.map((w) => ({
    day: w.day, warm: w.warm, pixels: w.pixels,
    excess_k: r2(w.excess_k), excess_f: r1(w.excess_k * 1.8), uncertainty_k: r2(w.uncertainty_k), bearing_deg: w.bearing_deg,
  })),
});

// The flags of one pivot → the checks to make, words included. Grouped: a ring warm in at
// least GROUP_SHARE of its judged sectors; a sector warm in at least GROUP_SHARE of its judged
// rings (both need two rings or more and two judged parts or more); then single parts.
export function checksOf(s, judged) {
  const flagged = judged.filter((j) => j.flagged);
  const done = new Set();
  const out = [];
  const share = (list) => list.length >= 2 && list.filter((j) => j.flagged).length / list.length >= GROUP_SHARE && list.filter((j) => j.flagged).length >= 2;
  const through = (list) => list.map((j) => j.through).filter(Boolean).sort().at(-1) ?? null;
  if (s.rings >= 2) {
    for (let ring = 0; ring < s.rings; ring += 1) {
      const list = judged.filter((j) => j.ring === ring && j.state === 'judged');
      if (!share(list)) continue;
      const hit = list.filter((j) => j.flagged);
      hit.forEach((j) => done.add(key(j.ring, j.sector)));
      const w = partWords(s, ring, 0);
      out.push({
        key: `ring:${ring + 1}`, kind: 'ring', ring: ring + 1, from_m: r1(s.edges[ring]), to_m: r1(s.edges[ring + 1]),
        through: through(hit),
        title: `Ring ${ring + 1}, ${w.along}`,
        observation: `Warm in at least ${NEED} of its last ${WINDOW_N} passes in ${hit.length} of the ${list.length} sectors that could be judged, all along the same stretch of the arm.`,
        check: 'Check the nozzles along that stretch of the arm: blocked, worn or wrong nozzles, missing or bent drops, and the pressure there.',
        parts: hit.map(evidence),
      });
    }
    for (let sector = 0; sector < s.sectors; sector += 1) {
      const list = judged.filter((j) => j.sector === sector && j.state === 'judged');
      if (!share(list)) continue;
      const hit = list.filter((j) => j.flagged);
      hit.forEach((j) => done.add(key(j.ring, j.sector)));
      const w = partWords(s, 0, sector);
      const [a, b] = sectorBounds(s, sector);
      out.push({
        key: `sector:${sector + 1}`, kind: 'sector', sector: sector + 1, from_deg: r1(a), to_deg: r1(b),
        through: through(hit),
        title: `Sector ${sector + 1}, ${w.wedge}`,
        observation: `Warm in at least ${NEED} of its last ${WINDOW_N} passes in ${hit.length} of the ${list.length} rings that could be judged, across the whole wedge.`,
        check: 'Check what is set for that wedge: the speed or depth setting, the end gun if it runs there, and whether the arm stopped or slowed there.',
        parts: hit.map(evidence),
      });
    }
  }
  for (const j of flagged) {
    if (done.has(key(j.ring, j.sector))) continue;
    const w = partWords(s, j.ring, j.sector);
    const [a, b] = sectorBounds(s, j.sector);
    out.push({
      key: `part:${j.ring + 1}:${j.sector + 1}`, kind: 'part', ring: j.ring + 1, sector: j.sector + 1,
      from_m: r1(s.edges[j.ring]), to_m: r1(s.edges[j.ring + 1]), from_deg: r1(a), to_deg: r1(b),
      through: j.through,
      title: s.rings >= 2 ? `Ring ${j.ring + 1} in sector ${j.sector + 1}: ${w.along}, ${w.wedge}` : `Sector ${j.sector + 1}, ${w.wedge}`,
      observation: `Warm in ${j.warm} of its last ${WINDOW_N} passes.`,
      check: s.rings >= 2
        ? 'Walk that part and look at the nozzles on that stretch of the arm as it passes, and at the ground for anything that keeps water off.'
        : 'Walk that wedge and look at the nozzles as the arm passes, and at what is set for that wedge.',
      parts: [evidence(j)],
    });
  }
  return out;
}

// The parts for the drawing: one per ring and sector, with its state in words.
const STATE = { flagged: 'Warm again and again', held: 'Held back: the arm stood in much the same place each time', judged: 'Not flagged', too_few: 'Too few passes to judge', unseen: 'Not read' };
export function partsOf(s, judged) {
  return judged.map((j) => {
    const [a, b] = sectorBounds(s, j.sector);
    const state = j.state === 'judged' ? (j.flagged ? 'flagged' : j.held ? 'held' : 'judged') : j.state;
    return { ring: j.ring + 1, sector: j.sector + 1, from_m: r1(s.edges[j.ring]), to_m: r1(s.edges[j.ring + 1]), from_deg: r1(a), to_deg: r1(b), state, words: STATE[state], warm: j.warm ?? null, of: j.window.length };
  });
}

// One pivot's whole answer. passes: oldest first, of ONE origin, already checked by the
// science team (QUALIFIED) and one per day. today: 'YYYY-MM-DD'.
// frame: { finding, unavailable } from _rf2/shared.mjs.
// → { result, parts, checks, held }. Parts (for the drawing) only with a finding: nothing is drawn
//   while there is nothing judged to show.
export function judgePivot(layout, passes, { today, frame }) {
  const { finding, unavailable } = frame;
  const sh = shapeOf(layout);
  if (!sh.ok) {
    const note = sh.missing === 'too_many_parts'
      ? `This pivot is cut into more than ${MAX_PARTS} parts. Use wider sectors or fewer rings.`
      : 'This pivot has no centre and radius yet, so nothing can be placed under it. Link it to a pivot drawn in the Twin Studio, or enter its centre and radius.';
    return { result: unavailable('no_reference', { missing: sh.missing, note }), parts: [], checks: [], held: [] };
  }
  const s = sh.shape;
  if (!passes.length) return { result: unavailable('no_data', { note: 'No checked heat figures for this pivot yet. Nothing is shown until our science team has checked them. A missing figure is not an all-clear.' }), parts: [], checks: [], held: [] };
  const read = passes.map((p) => readPass(s, p));
  const judged = [];
  for (let ring = 0; ring < s.rings; ring += 1) for (let sec = 0; sec < s.sectors; sec += 1) judged.push(judgePart(read, ring, sec));
  const comparable = read.filter((p) => p.comparable);
  const newest = comparable.at(-1)?.day ?? null;
  const parts = partsOf(s, judged);
  const support = {
    passes: passes.length, comparable_passes: comparable.length, parts: s.rings * s.sectors,
    judged_parts: judged.filter((j) => j.state === 'judged').length,
    set_aside: read.reduce((a, p) => { for (const [k, n] of Object.entries(p.aside)) a[k] = (a[k] ?? 0) + n; return a; }, {}),
  };
  if (!comparable.length) {
    // No pixel of any pass fell under the pivot at all: the passes cover somewhere else.
    const touched = read.some((p) => Object.entries(p.aside).some(([why, n]) => why !== 'outside' && n > 0) || p.parts.size > 0);
    const note = touched
      ? `None of the ${passes.length} checked ${passes.length === 1 ? 'pass' : 'passes'} saw at least half of this pivot clearly enough, or the pixels are larger than its parts. Wider sectors or fewer rings may help.`
      : `None of the ${passes.length} checked ${passes.length === 1 ? 'pass covers' : 'passes cover'} this pivot: no pixel fell under it. Nothing can be said about it yet.`;
    return { result: unavailable('no_data', { note, support }), parts: [], checks: [], held: [] };
  }
  if (dayNo(today) - dayNo(newest) > STALE_DAYS) {
    return { result: unavailable('stale', { note: `The newest pass that saw this pivot clearly was on ${say(newest)}, more than ${STALE_DAYS} days ago.`, judged_on: newest, support }), parts: [], checks: [], held: [] };
  }
  if (!support.judged_parts) {
    return { result: unavailable('no_data', { note: `No part of this pivot has ${WINDOW_N} comparable passes within ${WINDOW_DAYS} days yet (${comparable.length} so far). It is judged once it has.`, judged_on: newest, support }), parts: [], checks: [], held: [] };
  }
  const checks = checksOf(s, judged);
  const held = judged.filter((j) => j.held).map(evidence);
  const unchecked = judged.some((j) => j.flagged && !j.order_checked);
  const first = comparable[0].day;
  return {
    result: finding({
      observation: `${comparable.length} checked ${comparable.length === 1 ? 'pass' : 'passes'} from ${say(first)} to ${say(newest)} saw this pivot clearly. `
        + `${support.judged_parts} of its ${support.parts} parts had ${WINDOW_N} of them to judge by.`,
      inference: checks.length
        ? `${checks.length === 1 ? 'One place' : `${checks.length} places`} under this pivot read at least ${WARM_K} K (${(WARM_K * 1.8).toFixed(1)} °F) warmer than the rest of the pivot in at least ${NEED} of ${WINDOW_N} passes. Worth checking on the ground. This does not say what is wrong.`
        : `No part read warm in at least ${NEED} of its last ${WINDOW_N} passes. That is not an all-clear: parts with too few passes, and anything smaller than a pixel, were not judged.`,
      alternatives: checks.length ? [...ALTERNATIVES, ...(unchecked ? ['Where the arm was at each pass is not known, so the watering order could not be ruled out.'] : [])] : [],
      observedAt: `${newest}T00:00:00.000Z`,
      support,
      nextCheck: checks.length ? 'Look at the places listed below. Record what you found, so these checks can be tested against what was really there.' : 'Nothing to do from this. It is judged again with each checked pass.',
      provisional: true,
      source: 'Heat figures checked by our science team, placed under this pivot by Report.Farm',
    }),
    parts, checks, held,
  };
}

export const RULE = Object.freeze({
  warm_k: WARM_K, warm_f: WARM_K * 1.8, need: NEED, count: WINDOW_N, window_days: WINDOW_DAYS, min_pixels: MIN_PIXELS,
  stale_days: STALE_DAYS, pass_cover: PASS_COVER, group_share: GROUP_SHARE, order_spread_deg: ORDER_SPREAD_DEG, provisional: true,
});
