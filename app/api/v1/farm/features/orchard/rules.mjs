// What the orchard panel decides. Pure: no database, no clock, no imports.
//
// Block vigor compares greenness between blocks. It never says why a block is behind:
// young trees, another variety or spacing, and the ground cover between rows all change
// greenness. Every level here is a starting point, not a field-tested value; where each
// came from is in docs/features/orchard.md.

export const LAG_GAP = 0.15;       // this far below the farm's middle is "lagging"
export const MIN_BLOCKS = 3;       // fewer than this is nothing to compare
export const FRESH_DAYS = 10;      // a block is compared only if its reading is this close to the farm's newest
export const STALE_DAYS = 21;      // older than this, the screen says the comparison is old
export const EARLIER_DAYS = 60;    // "earlier in the season": the trusted reading closest to this long before
export const HISTORY_DAYS = 180;   // how far back readings are read
export const MIN_SPREAD_FT = 10;   // blocks closer in middle height than this are not ranked apart
export const NOT_PLANTED = ['barn', 'wetland'];   // zone types that are not blocks

export const SETTINGS = {
  lag_gap: LAG_GAP, min_blocks: MIN_BLOCKS, fresh_days: FRESH_DAYS, stale_days: STALE_DAYS,
  earlier_days: EARLIER_DAYS, history_days: HISTORY_DAYS, min_spread_ft: MIN_SPREAD_FT,
};

const DAY = 86_400_000;
const r3 = (x) => Number(x.toFixed(3));
// Two decimals, as people read it. A gap is judged on the number that is shown.
const r2 = (x) => Math.round(x * 100) / 100 || 0;
const point = (r) => (r ? { date: r.date, value: r.value } : null);

// A zone counts as a block unless it was drawn as something that is not planted.
export const isBlock = (type) => !NOT_PLANTED.includes(String(type ?? '').trim().toLowerCase());

// The middle value: half are above it, half below. → null for an empty list
export function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

// One block's readings, already checked (kit: cropHealthByZone), in any order.
// → its newest trusted reading, the trusted one closest to EARLIER_DAYS before that
//   (between half and one and a half times as long ago), and whether its newest pass
//   is a sharp drop still waiting for a second pass.
export function newestAndEarlier(checked) {
  const rows = [...checked].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const trusted = rows.filter((r) => r.status === 'ok' && Number.isFinite(r.value));
  const reading = trusted.at(-1) ?? null;
  let earlier = null;
  for (const r of reading ? trusted : []) {
    const back = (Date.parse(reading.date) - Date.parse(r.date)) / DAY;
    if (back < EARLIER_DAYS / 2 || back > EARLIER_DAYS * 1.5) continue;
    const off = Math.abs(back - EARLIER_DAYS);
    if (!earlier || off < earlier.off) earlier = { r, off };
  }
  return { reading: point(reading), earlier: point(earlier?.r), unconfirmed: rows.at(-1)?.status === 'unconfirmed' };
}

// blocks: [{ id, name, acres, readings }], readings as cropHealthByZone gives them.
// now: an ISO time.
// → { status, middle, compared, newest, age_days, stale, blocks }
//   status   'ok' | 'too_few_blocks' | 'no_readings' | 'too_few_readings'
//   middle   the median greenness of the compared blocks; null unless status is 'ok'
//   blocks   most behind first; each { id, name, acres, reading, earlier, change, unconfirmed, fresh, gap, lagging }
//            gap is the block's reading minus the middle, to two decimals; null when it was not compared
export function vigor(blocks, now) {
  const rows = blocks.map((b) => ({ id: b.id, name: b.name, acres: b.acres ?? null, ...newestAndEarlier(b.readings ?? []) }));
  const times = rows.filter((b) => b.reading).map((b) => Date.parse(b.reading.date));
  const newest = times.length ? Math.max(...times) : null;
  const isFresh = (b) => !!b.reading && (newest - Date.parse(b.reading.date)) / DAY <= FRESH_DAYS;
  const compared = rows.filter(isFresh);
  const status = rows.length < MIN_BLOCKS ? 'too_few_blocks' : newest === null ? 'no_readings'
    : compared.length < MIN_BLOCKS ? 'too_few_readings' : 'ok';
  const middle = status === 'ok' ? r3(median(compared.map((b) => b.reading.value))) : null;
  const age = newest === null ? null : Math.max(0, Math.floor((Date.parse(now) - newest) / DAY));
  const out = rows.map((b) => {
    const fresh = isFresh(b);
    const gap = middle !== null && fresh ? r2(b.reading.value - middle) : null;
    return { ...b, change: b.reading && b.earlier ? r2(b.reading.value - b.earlier.value) : null, fresh, gap, lagging: gap !== null && gap <= -LAG_GAP };
  });
  out.sort((a, b) => (a.gap ?? Infinity) - (b.gap ?? Infinity));   // stable: the rest keep their order
  return {
    status, middle, compared: compared.length,
    newest: newest === null ? null : new Date(newest).toISOString(),
    age_days: age, stale: age !== null && age > STALE_DAYS, blocks: out,
  };
}

// A hint, not a forecast: on still, clear nights cold air drains to the lowest ground.
// Blocks are ranked by the middle of their height range, (lowest + highest) / 2, so a
// long block running down a slope is not taken for the lowest because of one low corner.
// blocks: [{ id, name }]. land: what landOf gives ([{ id, terrain }]), or null when the
// customer cannot use the land profile.
// → { status, spread_ft, blocks }
//   status     'ok' | 'level' (too close in height to say) | 'too_few' (one height only)
//              | 'no_heights' | 'unavailable'
//   spread_ft  highest middle height minus the lowest, in whole feet; judged as shown
//   blocks     lowest first, then those with no height; each
//              { id, name, low_ft, high_ft, mid_ft, above_lowest_ft, near_lowest }, null where not known.
//              near_lowest: within MIN_SPREAD_FT of the lowest block, too close to rank apart.
export function frostHint(blocks, land) {
  if (!Array.isArray(land)) return { status: 'unavailable', spread_ft: null, blocks: [] };
  const feet = (v) => (Number.isFinite(v) ? Math.round(v) : null);
  const terrain = new Map(land.map((l) => [l.id, l.terrain?.data ?? null]));
  const rows = blocks.map((b) => {
    const t = terrain.get(b.id);
    const low = feet(t?.low_ft);
    const high = low === null ? null : feet(t?.high_ft);
    const mid = low === null ? null : high === null ? low : (low + Math.max(low, high)) / 2;
    return { id: b.id, name: b.name, low_ft: low, high_ft: high, mid };
  });
  const known = rows.filter((b) => b.mid !== null).sort((a, b) => a.mid - b.mid);
  const lowest = known[0]?.mid ?? null;
  const spread = known.length > 1 ? Math.round(known.at(-1).mid - lowest) : null;
  const status = !known.length ? 'no_heights' : known.length < 2 ? 'too_few' : spread < MIN_SPREAD_FT ? 'level' : 'ok';
  const shown = ({ mid, ...b }, above) => ({ ...b, mid_ft: mid === null ? null : Math.round(mid), above_lowest_ft: above, near_lowest: above === null ? null : above < MIN_SPREAD_FT });
  return {
    status, spread_ft: spread,
    blocks: [
      ...known.map((b) => shown(b, Math.round(b.mid - lowest))),
      ...rows.filter((b) => b.mid === null).map((b) => shown(b, null)),
    ],
  };
}

// Everything the panel shows, from what the kit gives.
//   zones   zonesOf: [{ id, name, type, acres }]
//   health  cropHealthByZone: [{ zone_id, readings }]
//   land    landOf: [{ id, terrain }], or null when the customer cannot use the land profile
//   now     an ISO time
export function panel({ zones, health, land }, now) {
  const readings = new Map(health.map((z) => [z.zone_id, z.readings]));
  const blocks = zones.filter((z) => isBlock(z.type)).map((z) => ({
    id: z.id, name: z.name, acres: Number.isFinite(z.acres) ? Number(z.acres.toFixed(1)) : null, readings: readings.get(z.id) ?? [],
  }));
  return {
    vigor: vigor(blocks, now),
    frost: frostHint(blocks, land),
    left_out: zones.length - blocks.length,   // zones drawn as a barn or a wetland
    settings: SETTINGS,
  };
}
