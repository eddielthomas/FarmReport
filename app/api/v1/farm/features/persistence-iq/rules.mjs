// =============================================================================
// persistence-iq/rules.mjs: zones that keep falling behind their neighbours.
// -----------------------------------------------------------------------------
// Pure: no database, no clock. A port of panel() in the RF2 kit's farm.py
// (AGEO board, 2026-12-23):
//
//   deficit  = the zone's greenness minus an independent peer's, on the same day
//   window   = the valid deficits within WINDOW_DAYS up to the day judged, the last WINDOW_N
//   flag     = at least NEED of those WINDOW_N deficits are DEFICIT or lower
//   stale    = the day judged is more than STALE_DAYS before today
//
// The kit leaves the peer to the data ("a peer must be independent of target outcome").
// Report.Farm stores greenness per zone only, so the peer here is: the median of the
// farm's OTHER zones of the same zone type, on the same day (UTC), each with a qualified
// reading that day, needing at least MIN_PEERS of them. The zone itself is never part
// of its own peer. With fewer peers there is no reference and nothing is judged.
//
// A qualified reading is one checkSeries trusts (status 'ok') with a value in -1..1.
// Several qualified readings of one zone on one day are taken as their median.
//
// All five numbers are the kit's PROVISIONAL TRIAGE SETTINGS ("Thresholds are
// exploratory"), except MIN_PEERS which is ours. None is field-tested. A flag says a
// zone read lower than its neighbours again and again. It does not say why.
// =============================================================================

export const DEFICIT = -0.10;     // kit: a deficit counts when it is this or lower (provisional)
export const WINDOW_DAYS = 45;    // kit: deficits this many days back from the day judged (provisional)
export const WINDOW_N = 5;        // kit: the last five of them (provisional)
export const NEED = 4;            // kit: four of the five (provisional)
export const STALE_DAYS = 14;     // kit: older than this is stale (provisional)
export const MIN_PEERS = 2;       // ours: one neighbour alone could itself be the odd one out (provisional)
export const MAX_SERIES = 200;    // deficits returned per zone at most (newest kept)

const DAY = 86_400_000;
const dayNo = (ymd) => Date.parse(`${ymd}T00:00:00Z`) / DAY;
const r3 = (v) => Math.round(v * 1000) / 1000;
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const qualified = (r) => r?.status === 'ok' && typeof r.value === 'number' && Number.isFinite(r.value) && r.value >= -1 && r.value <= 1;

export function median(values) {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// One zone's checked readings → Map(day 'YYYY-MM-DD' → median qualified value). Days after `until` are left out.
export function byDay(checked, until = null) {
  const days = new Map();
  for (const r of checked ?? []) {
    if (!qualified(r)) continue;
    const d = new Date(r.date).toISOString().slice(0, 10);
    if (until && d > until) continue;
    days.set(d, [...(days.get(d) ?? []), r.value]);
  }
  return new Map([...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([d, v]) => [d, median(v)]));
}

// zones: [{ id, type, days: Map from byDay }] for one farm.
// → Map(zoneId → [{ day, value, peer, peers, deficit }]) oldest first; peer and deficit are
//   null on a day with fewer than MIN_PEERS comparable neighbours.
export function deficits(zones) {
  const out = new Map();
  const kind = (z) => String(z.type ?? '').trim().toLowerCase();
  for (const z of zones) {
    const others = zones.filter((o) => o.id !== z.id && kind(o) === kind(z));
    out.set(z.id, [...z.days].map(([day, value]) => {
      const vals = others.map((o) => o.days.get(day)).filter((v) => v !== undefined && v !== null);
      const peer = vals.length >= MIN_PEERS ? median(vals) : null;
      const row = { day, value: r3(value), peer: peer === null ? null : r3(peer), peers: vals.length, deficit: peer === null ? null : r3(value - peer) };
      // The unrounded gap, kept out of what is shown or sent: judge() decides on it.
      return Object.defineProperty(row, 'raw', { value: peer === null ? null : value - peer, enumerable: false });
    }));
  }
  return out;
}

// One zone's series from deficits(), judged as of `today` ('YYYY-MM-DD').
// → { state: 'no_data' | 'no_reference' | 'stale' | 'too_few' | 'judged', flag, judgedOn, window, counts }
export function judge(series, today) {
  const valid = series.filter((s) => s.deficit !== null && s.day <= today);
  const counts = { readings: series.filter((s) => s.day <= today).length, comparable: valid.length };
  if (!counts.readings) return { state: 'no_data', flag: null, judgedOn: null, window: [], counts };
  if (!valid.length) return { state: 'no_reference', flag: null, judgedOn: null, window: [], counts };
  const last = valid.at(-1).day;
  const window = valid.filter((s) => dayNo(last) - dayNo(s.day) <= WINDOW_DAYS).slice(-WINDOW_N)
    // Judged on the unrounded gap, exactly as the kit does (x <= -0.10), so the two always agree;
    // the rounded gap is only for showing. In floating point 0.60 - 0.70 is just above -0.10.
    .map((s) => ({ ...s, below: (s.raw ?? s.deficit) <= DEFICIT }));
  const below = window.filter((s) => s.below).length;
  const full = { ...counts, window: window.length, below };
  if (dayNo(today) - dayNo(last) > STALE_DAYS) return { state: 'stale', flag: null, judgedOn: last, window, counts: full };
  if (window.length < WINDOW_N) return { state: 'too_few', flag: null, judgedOn: last, window, counts: full };
  return { state: 'judged', flag: below >= NEED, judgedOn: last, window, counts: full };
}

const say = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export const ALTERNATIVES = Object.freeze([
  'A different crop, variety or planting date from the neighbouring zones.',
  'A long-standing difference in soil, drainage or slope that is normal for this zone.',
  'Different management: irrigation, fertiliser, cutting or grazing on other days.',
  'The zone outline taking in roads, buildings, water or bare ground.',
  'Haze or shadow over this zone that the satellite mask missed.',
]);

// The words for one zone. frame: { finding, unavailable } from _rf2/shared.mjs.
export function answer(name, j, { finding, unavailable }) {
  const support = { ...j.counts, min_peers: MIN_PEERS };
  if (j.state === 'no_data') return unavailable('no_data');
  if (j.state === 'no_reference') {
    return unavailable('no_reference', { note: `No day had at least ${MIN_PEERS} other zones of the same kind with a clear reading, so there is nothing to compare ${name} with.`, support });
  }
  if (j.state === 'stale') {
    return unavailable('stale', { note: `The last comparable reading was on ${say(j.judgedOn)}, more than ${STALE_DAYS} days ago.`, judged_on: j.judgedOn, support });
  }
  if (j.state === 'too_few') {
    return unavailable('no_data', { note: `Only ${j.window.length} comparable ${j.window.length === 1 ? 'reading' : 'readings'} in the ${WINDOW_DAYS} days up to ${say(j.judgedOn)}; ${WINDOW_N} are needed.`, judged_on: j.judgedOn, support });
  }
  const from = say(j.window[0].day); const to = say(j.judgedOn);
  const below = j.counts.below;
  return finding({
    observation: `In ${below} of the last ${WINDOW_N} comparable readings (${from} to ${to}), ${name} was ${Math.abs(DEFICIT).toFixed(2)} or more `
      + 'below the middle of your other zones of the same kind on the same day.',
    inference: j.flag ? `${name} has read lower than its neighbours again and again, not just once. That is worth a look on the ground. It does not say why.`
      : `${name} is not flagged: fewer than ${NEED} of the last ${WINDOW_N} readings were that far below its neighbours.`,
    alternatives: j.flag ? [...ALTERNATIVES] : [],
    observedAt: `${j.judgedOn}T00:00:00.000Z`,
    support,
    nextCheck: j.flag ? `Walk ${name} and a neighbouring zone on the same day and compare them. Check whether the difference is long-standing before acting on it.`
      : 'Nothing to do from this. It is checked again with each clear pass.',
    provisional: true,
    source: 'Sentinel-2 greenness readings stored by crop health; rule from the RF2 kit (provisional)',
  });
}
