// =============================================================================
// drainage-watch/rules.mjs: zones whose soil stays wet longer than similar soil (RF2 row 8).
// -----------------------------------------------------------------------------
// Pure: no database, no network, no clock. feature.mjs reads the records and calls analyse().
//
//   wetting    a rain of at least RAIN_EVENT_MM on the farm's own gauge, or a watering
//              (farm.irrigation_window, kind 'event'). Wettings closer than MERGE_H are one.
//   recession  for one probe after one wetting: the baseline is the mean of its good readings
//              4 to 2 hours before the start (the kit's), the peak its highest reading up to
//              12 h (shallow) or 24 h (deep) after the end (the kit's horizons). Measured only
//              when the rise is at least MIN_RISE. The answer is the hours from the peak until
//              the reading falls half-way back to the baseline ("dried half-way back").
//              Stopped, and given as "at least" so many hours, when the soil is wetted again
//              (the next wetting, or a rise of the kit's 0.003 seen by the probe itself), after
//              FOLLOW_H, or where the records end. A gap of more than MAX_GAP_H in the probe's
//              readings breaks it: no answer, never a guess.
//   zone value the median of the zone's probes at that depth band, "at least" when a lower
//              bound decides it.
//   peers      the farm's other zones with probes in the same band, on the same soil (the
//              soil survey unit covering at least half of each zone), or failing that on
//              similar soil (the same survey drainage class covering at least half of each).
//              At least MIN_PEERS of them. One zone alone cannot show which of two is unusual.
//   compared   a wetting of the zone, against the peers' wettings within PAIR_H of it (rain is
//              farm-wide, so usually the same one). Slower when the zone took at least
//              SLOWER_RATIO times as long as the peers' median and at least SLOWER_MIN_H more.
//   flagged    of the newest WINDOW_N comparisons that could be decided, at least NEED and at
//              least NEED_SHARE of them slower. Fewer than MIN_EVENTS decided: no answer.
//
// Low ground (the orchard's rule, LOW_FT) and greenness after the slow-drying wettings are
// shown beside a flag as separate facts. They never change it or its rank's evidence count.
// Nothing here says why soil stays wet. Every number is a PROVISIONAL triage setting; where
// each came from is in docs/features/drainage-watch.md.
// =============================================================================

import { finding, unavailable } from '../_rf2/shared.mjs';

const H = 3_600_000;
const DAY = 86_400_000;

export const RISE = 0.003;                    // the kit's smallest change counted (farm.py `hit`)
export const MIN_RISE = 2 * RISE;             // so the half-way fall is itself at least the kit's 0.003
export const DEEP_FROM_CM = 45;               // as farm-instruments and response-iq
export const BASELINE = Object.freeze([-4 * H, -2 * H]);                    // the kit's
export const PEAK_AFTER = Object.freeze({ shallow: 12 * H, deep: 24 * H });  // the kit's horizons
export const FOLLOW_H = 168;                  // a recession is followed for a week at most
export const MAX_GAP_H = 6;                   // longer without a good reading breaks a recession
export const MERGE_H = 24;                    // wettings closer than this are one
export const RAIN_EVENT_MM = 6.35;            // 0.25 in, season-weather's "real rain"
export const RAIN_RUN_GAP_H = 6;              // this long dry ends a rain
export const RAIN_INTERVAL_MAX_H = 24;        // a gauge reading's rain fell since its last reading, at most this far back
export const PAIR_H = 36;                     // peers' wettings this close are compared
export const SLOWER_RATIO = 1.5;
export const SLOWER_MIN_H = 12;
export const MIN_PEERS = 2;
export const MIN_EVENTS = 3;
export const WINDOW_N = 6;
export const NEED = 3;
export const NEED_SHARE = 2 / 3;
export const DOMINANT = 0.5;                  // a soil (or drainage class) on at least half the zone names it
export const LOW_FT = 10;                     // orchard MIN_SPREAD_FT: about 3.5 times the elevation map's stated error
export const GREEN_DAYS = Object.freeze([5, 30]);   // greenness looked at this many days after the wetting
export const GREEN_DEFICIT = -0.10;           // PersistenceIQ's (the kit's) deficit
export const LOOKBACK_DAYS = 400;
export const MAX_EVENTS_SHOWN = 12;

export const SETTINGS = Object.freeze({
  min_rise: MIN_RISE, rewet_rise: RISE, follow_h: FOLLOW_H, max_gap_h: MAX_GAP_H, merge_h: MERGE_H,
  rain_event_mm: RAIN_EVENT_MM, pair_h: PAIR_H, slower_ratio: SLOWER_RATIO, slower_min_h: SLOWER_MIN_H,
  min_peers: MIN_PEERS, min_events: MIN_EVENTS, window: WINDOW_N, need: NEED, need_share: NEED_SHARE,
  dominant_share: DOMINANT, low_ft: LOW_FT, green_days: GREEN_DAYS, green_deficit: GREEN_DEFICIT,
  lookback_days: LOOKBACK_DAYS, provisional: true,
});

export const band = (depthCm) => (depthCm >= DEEP_FROM_CM ? 'deep' : 'shallow');
const r1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10 + 0);
const r2 = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100 + 0);
const r3 = (v) => (v === null || v === undefined ? null : Math.round(v * 1000) / 1000 + 0);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// First index with t >= at (series sorted by t).
function from(series, at) {
  let lo = 0; let hi = series.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (series[m].t < at) lo = m + 1; else hi = m; }
  return lo;
}

// The farm's own day for a moment: 'YYYY-MM-DD'. An unknown zone falls back to UTC.
export function localDay(ms, tz = 'UTC') {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

// --- wettings ---------------------------------------------------------------------------

// One gauge's readings [{ t, v, ok }] (sorted) → its rains [{ kind:'rain', start, end, mm, at_least }].
// A reading's rain fell since the reading before it, at most RAIN_INTERVAL_MAX_H back. A failed
// reading inside a rain makes its total "at least"; a rain only counts once it reaches RAIN_EVENT_MM.
export function rainWettings(readings) {
  const out = [];
  let run = null; let prevT = null;
  const close = () => {
    if (run && run.mm >= RAIN_EVENT_MM - 1e-9) out.push({ kind: 'rain', start: run.start, end: run.end, mm: r1(run.mm), at_least: run.partial });
    run = null;
  };
  for (const r of readings) {
    const since = prevT === null ? r.t - H : Math.max(prevT, r.t - RAIN_INTERVAL_MAX_H * H);
    prevT = r.t;
    const good = r.ok === true && isNum(r.v) && r.v >= 0;
    if (!good) { if (run) run.partial = true; continue; }
    if (run && since - run.end > RAIN_RUN_GAP_H * H) close();
    if (r.v === 0) continue;
    if (!run) run = { start: since, end: r.t, mm: 0, partial: false };
    run.mm += r.v; run.end = r.t;
  }
  close();
  return out;
}

// Rains and waterings → one list, oldest first, those closer than MERGE_H joined.
// Each: { start, end, kinds: ['rain'|'watering'], rain_mm, rain_at_least }
export function mergeWettings(list) {
  const sorted = [...list].filter((w) => isNum(w.start) && isNum(w.end)).sort((a, b) => a.start - b.start || a.end - b.end);
  const out = [];
  for (const w of sorted) {
    const cur = out.at(-1);
    const rain = w.kind === 'rain' ? w.mm : null;
    if (cur && w.start <= cur.end + MERGE_H * H) {
      cur.end = Math.max(cur.end, w.end);
      if (!cur.kinds.includes(w.kind)) cur.kinds = [...cur.kinds, w.kind].sort();
      if (rain !== null) { cur.rain_mm = r1((cur.rain_mm ?? 0) + rain); cur.rain_at_least ||= !!w.at_least; }
    } else {
      out.push({ start: w.start, end: Math.max(w.start, w.end), kinds: [w.kind], rain_mm: rain, rain_at_least: w.kind === 'rain' ? !!w.at_least : false });
    }
  }
  return out;
}

// --- one probe, one wetting ---------------------------------------------------------------

const censored = (hours, why) => ({ state: 'at_least', hours: r1(hours), why });
const none = (why, extra = {}) => ({ state: 'unavailable', why, ...extra });

// series: one probe's hourly good readings [{ t, v }] sorted; w: a wetting; nextStart: the start
// of the zone's next wetting or null. → { state: 'measured'|'at_least', hours, rise, why? } | { state: 'unavailable', why }
export function recession(series, w, nextStart, bandName) {
  const i0 = from(series, w.start + BASELINE[0]);
  let sum = 0; let n = 0; let i = i0;
  for (; i < series.length && series[i].t <= w.start + BASELINE[1]; i++) { sum += series[i].v; n++; }
  if (!n) return none('no_baseline');
  const base = sum / n;
  const until = w.end + PEAK_AFTER[bandName];
  // From the baseline through the peak window, readings may not stop for long either.
  let peakAt = -1;
  for (let k = i0; k < series.length && series[k].t <= until; k++) {
    if (k > i0 && series[k].t - series[k - 1].t > MAX_GAP_H * H) return none('gap');
    if (series[k].t >= w.start && (peakAt < 0 || series[k].v > series[peakAt].v)) peakAt = k;
  }
  // Nothing in the window: a gap when the probe reads again later, otherwise its records end here.
  if (peakAt < 0) return none(from(series, until + 1) < series.length ? 'gap' : 'no_reading');
  // A slow deep probe may still be climbing when the window closes: follow it to the top.
  while (peakAt + 1 < series.length && series[peakAt + 1].v > series[peakAt].v
    && series[peakAt + 1].t - series[peakAt].t <= MAX_GAP_H * H
    && (nextStart === null || series[peakAt + 1].t < nextStart)) peakAt++;
  const peak = series[peakAt];
  const rise = peak.v - base;
  if (rise < MIN_RISE - 1e-12) return none('small_rise', { rise: r3(rise) });
  const target = peak.v - rise / 2;
  let prev = peak; let low = peak.v;
  for (let k = peakAt + 1; k < series.length; k++) {
    const p = series[k];
    if (p.t - prev.t > MAX_GAP_H * H) return none('gap', { rise: r3(rise) });
    if (nextStart !== null && p.t >= nextStart) return { ...censored((prev.t - peak.t) / H, 'next_wetting'), rise: r3(rise) };
    if (p.t - peak.t > FOLLOW_H * H) return { ...censored((prev.t - peak.t) / H, 'week'), rise: r3(rise) };
    if (p.v <= target + 1e-12) {
      const f = (prev.v - target) / (prev.v - p.v);
      return { state: 'measured', hours: r1((prev.t + f * (p.t - prev.t) - peak.t) / H), rise: r3(rise) };
    }
    if (p.v >= low + RISE - 1e-12) return { ...censored((prev.t - peak.t) / H, 'rewetted'), rise: r3(rise) };
    low = Math.min(low, p.v); prev = p;
  }
  if (prev === peak) return none('no_reading_after', { rise: r3(rise) });
  return { ...censored((prev.t - peak.t) / H, 'records_end'), rise: r3(rise) };
}

// Values [{ h, atLeast }] → their median { h, atLeast } or null. It is "at least" when a lower
// bound sits at or below the middle: then the true middle can only be higher.
export function medianBounded(values) {
  const v = [...values].filter((x) => isNum(x.h)).sort((a, b) => a.h - b.h);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  const odd = v.length % 2 === 1;
  const h = odd ? v[m].h : (v[m - 1].h + v[m].h) / 2;
  const atLeast = v.slice(0, m + 1).some((x) => x.atLeast);
  return { h: r1(h), atLeast };
}

// The probes of one zone and band after one wetting → the zone's value.
export function combine(results) {
  const vals = results.filter((r) => r.state === 'measured' || r.state === 'at_least').map((r) => ({ h: r.hours, atLeast: r.state === 'at_least' }));
  const tally = { measured: 0, at_least: 0, unavailable: 0 };
  for (const r of results) tally[r.state]++;
  if (!vals.length) {
    const whys = results.map((r) => r.why);
    const why = whys.includes('gap') ? 'gap' : whys.length && whys.every((x) => x === 'small_rise') ? 'small_rise' : (whys[0] ?? 'no_reading');
    return { state: 'unavailable', why, probes: tally };
  }
  const m = medianBounded(vals);
  return { state: m.atLeast ? 'at_least' : 'measured', hours: m.h, probes: tally };
}

// --- soil, height, greenness ------------------------------------------------------------

// The land profile's soil part for one zone → { state: 'known', unit, unit_share, drainage, drainage_share }
// or { state: 'none', why } with why 'no_access' | 'not_looked_up' | 'no_map' | 'failed'.
export function soilOf(part, { access = true } = {}) {
  if (!access) return { state: 'none', why: 'no_access' };
  if (!part) return { state: 'none', why: 'not_looked_up' };
  const d = part.data;
  if (!d) return { state: 'none', why: part.failed ? 'failed' : 'no_map' };
  const top = Array.isArray(d.soils) ? [...d.soils].filter((s) => isNum(s?.share)).sort((a, b) => b.share - a.share)[0] : null;
  const dr = Array.isArray(d.drainage) ? [...d.drainage].filter((s) => isNum(s?.share) && s.name && s.name !== 'Not rated').sort((a, b) => b.share - a.share)[0] : null;
  const unit = top && top.share >= DOMINANT && typeof top.name === 'string' ? top.name : null;
  const drainage = dr && dr.share >= DOMINANT ? dr.name : null;
  if (!unit && !drainage) return { state: 'none', why: 'mixed', top: top?.name ?? null, top_share: r3(top?.share ?? null) };
  return { state: 'known', unit, unit_share: unit ? r3(top.share) : null, drainage, drainage_share: drainage ? r3(dr.share) : null };
}

// Every zone's terrain → per zone { low_ground: 'low'|'not_low'|'level'|'unknown', above_lowest_ft, level_share }.
// As the orchard's frost hint: each zone by the middle of its height range; within LOW_FT of the
// lowest zone counts as low; all zones within LOW_FT of each other are too level to tell.
export function heights(zoneIds, terrainById, { access = true } = {}) {
  const mids = new Map();
  for (const id of zoneIds) {
    const t = access ? terrainById.get(id) : null;
    if (t && isNum(t.low_ft)) mids.set(id, (t.low_ft + Math.max(t.low_ft, isNum(t.high_ft) ? t.high_ft : t.low_ft)) / 2);
  }
  const vals = [...mids.values()];
  const lowest = vals.length ? Math.min(...vals) : null;
  const spread = vals.length > 1 ? Math.round(Math.max(...vals) - lowest) : null;
  const out = new Map();
  for (const id of zoneIds) {
    const t = access ? terrainById.get(id) : null;
    const share = Array.isArray(t?.slope_shares) && isNum(t.slope_shares[0]) ? r2(t.slope_shares[0]) : null;
    if (!mids.has(id) || spread === null) { out.set(id, { low_ground: 'unknown', above_lowest_ft: null, level_share: share }); continue; }
    const above = Math.round(mids.get(id) - lowest);
    const low_ground = spread < LOW_FT ? 'level' : above < LOW_FT ? 'low' : 'not_low';
    out.set(id, { low_ground, above_lowest_ft: above, level_share: share });
  }
  return out;
}

// Checked greenness readings (cropHealthByZone's) → Map(day → median of the trusted values that day).
export function greenByDay(readings) {
  const days = new Map();
  for (const r of readings ?? []) {
    if (r?.status !== 'ok' || !isNum(r.value) || r.value < -1 || r.value > 1) continue;
    const d = new Date(r.date).toISOString().slice(0, 10);
    days.set(d, [...(days.get(d) ?? []), r.value]);
  }
  return new Map([...days].map(([d, v]) => [d, medianBounded(v.map((h) => ({ h, atLeast: false }))).h]));
}

const plainMedian = (v) => medianBounded(v.map((h) => ({ h, atLeast: false })))?.h ?? null;

// After each slow-drying wetting: the first day GREEN_DAYS after it on which the zone and at least
// MIN_PEERS of its peers have a trusted reading. Behind when the zone is GREEN_DEFICIT or more lower.
export function greenAfter(slowStarts, zoneDays, peerDays) {
  let compared = 0; let behind = 0; const dates = [];
  for (const start of slowStarts) {
    for (let d = GREEN_DAYS[0]; d <= GREEN_DAYS[1]; d++) {
      const day = new Date(start + d * DAY).toISOString().slice(0, 10);
      if (!zoneDays.has(day)) continue;
      const peers = peerDays.map((m) => m.get(day)).filter(isNum);
      if (peers.length < MIN_PEERS) continue;
      compared++; dates.push(day);
      if (zoneDays.get(day) - plainMedian(peers) <= GREEN_DEFICIT + 1e-12) behind++;
      break;
    }
  }
  return { spells: slowStarts.length, compared, behind, dates };
}

// --- comparing and judging ---------------------------------------------------------------

// zone value v against the peers' median ref → 'slower' | 'not_slower' | 'undecided'
export function verdict(v, ref) {
  const slower = (z, r) => z >= SLOWER_RATIO * Math.max(r, 1) - 1e-9 && z - r >= SLOWER_MIN_H - 1e-9;
  if (!v.atLeast && !ref.atLeast) return slower(v.h, ref.h) ? 'slower' : 'not_slower';
  if (v.atLeast && !ref.atLeast) return slower(v.h, ref.h) ? 'slower' : 'undecided';
  if (!v.atLeast && ref.atLeast) return slower(v.h, ref.h) ? 'undecided' : 'not_slower';
  return 'undecided';
}

// The peers of a unit (one zone, one band) among all units, or null with why.
export function peersOf(unit, units) {
  const near = units.filter((u) => u.band === unit.band && u.zone_id !== unit.zone_id && u.origin === unit.origin);
  const others = near.filter((u) => u.soil.state === 'known');
  if (unit.soil.state !== 'known') return { basis: null, peers: [], why: unit.soil.why === 'mixed' ? 'mixed_soil' : 'no_soil_map' };
  const same = unit.soil.unit ? others.filter((u) => u.soil.unit === unit.soil.unit) : [];
  if (same.length >= MIN_PEERS) return { basis: 'same_soil', peers: same };
  const similar = unit.soil.drainage ? others.filter((u) => u.soil.drainage === unit.soil.drainage) : [];
  if (similar.length >= MIN_PEERS) return { basis: 'similar_soil', peers: similar };
  // Other zones with probes here whose soil is not known (yet): said, so "none" is not read as "different".
  return { basis: null, peers: [], why: 'no_similar_soil', unknown: near.length - others.length };
}

// One unit against its peers → its comparisons, newest first.
export function comparisons(unit, peers) {
  const out = [];
  for (const e of unit.events) {
    if (e.value.state === 'unavailable') continue;
    const refs = [];
    for (const p of peers) {
      let best = null;
      for (const pe of p.events) {
        if (pe.value.state === 'unavailable') continue;
        const gap = Math.abs(pe.start - e.start);
        if (gap <= PAIR_H * H && (!best || gap < best.gap)) best = { gap, value: pe.value };
      }
      if (best) refs.push({ h: best.value.hours, atLeast: best.value.state === 'at_least' });
    }
    if (refs.length < MIN_PEERS) continue;
    const v = { h: e.value.hours, atLeast: e.value.state === 'at_least' };
    const ref = medianBounded(refs);
    const call = verdict(v, ref);
    out.push({
      start: e.start, day: e.day, kinds: e.kinds, rain_mm: e.rain_mm, rain_at_least: e.rain_at_least,
      zone_h: v.h, zone_at_least: v.atLeast, peer_h: ref.h, peer_at_least: ref.atLeast, peers: refs.length,
      ratio: ref.h > 0 ? r1(v.h / ref.h) : null, verdict: call,
    });
  }
  return out.sort((a, b) => b.start - a.start);
}

// Decided comparisons → { judged, slower, flagged, window }
export function judge(list) {
  const window = list.filter((c) => c.verdict !== 'undecided').slice(0, WINDOW_N);
  const slower = window.filter((c) => c.verdict === 'slower').length;
  const judged = window.length;
  if (judged < MIN_EVENTS) return { judged, slower, flagged: null, window };
  return { judged, slower, flagged: slower >= NEED && slower / judged >= NEED_SHARE - 1e-9, window };
}

// --- words ------------------------------------------------------------------------------

const inches = (cm) => `${Math.max(1, Math.round(cm / 2.54))} in`;
const depthWords = (cms) => cms.map(inches).join(' and ');
export function hoursWords(h, atLeast = false) {
  const lead = atLeast ? 'more than ' : 'about ';
  if (h < 36) { const n = Math.max(1, Math.round(h)); return `${lead}${n} hour${n === 1 ? '' : 's'}`; }
  const d = Math.round((h / 24) * 10) / 10;
  return `${lead}${d} days`;
}
const times = (n) => `${n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`}`;
// "rains", "waterings" or "rains or waterings", by what the comparisons were after.
const kindWords = (list) => {
  const kinds = new Set(list.flatMap((c) => c.kinds ?? []));
  return kinds.size === 1 && kinds.has('rain') ? 'rains' : kinds.size === 1 && kinds.has('watering') ? 'waterings' : 'rains or waterings';
};
const basisWords = (basis, soil) => (basis === 'same_soil' ? `the same soil (${soil.unit})` : `similar soil (${String(soil.drainage).toLowerCase()})`);

const ALTERNATIVES = Object.freeze([
  'The probes may sit in a wetter spot than the rest of the zone, or read differently from the other zones\' probes.',
  'More water may have reached this zone: a heavier local shower, or a longer watering than its neighbours had.',
  'A different crop, crop stage or cover can use water more slowly.',
  'The soil map describes areas, not single spots: the soil around these probes may differ from the map.',
]);

export const NOT_SHOWN = Object.freeze({
  no_wetting: 'No rain of 0.25 in or more on your gauge, and no watering, in the probe records of the last 400 days.',
  no_rise: 'The probes at this depth did not rise by 0.6 percentage points or more after any rain or watering, so there was no wetting to follow.',
  no_access: 'Finding similar soil needs the soil and land profile, which isn\'t available on this account.',
  not_looked_up: 'The soil map for this zone has not been looked up yet, so similar soil can\'t be found. Open the Land tab to start it.',
  no_map: 'The soil survey has no map for this zone, so similar soil can\'t be found.',
  failed: 'The soil survey could not be reached for this zone, so similar soil can\'t be found yet.',
  mixed_soil: 'No one soil, and no one drainage class, covers half of this zone, so it can\'t be matched with similar soil.',
  no_similar_soil: `Fewer than ${MIN_PEERS} other zones with probes at this depth are on the same or similar soil, so there is nothing fair to compare with.`,
});

// One unit's answer: a finding or a plain abstention.
export function answer(unit, j, peerInfo, counts, ctx = {}) {
  const at = depthWords(unit.depths);
  const gaps = () => unavailable('no_data', {
    detail: 'probe_gaps', gaps: counts.gaps, covered: counts.covered,
    say: `At ${at}, the probe records stop for more than ${MAX_GAP_H} hours around ${counts.gaps} of the ${counts.covered} rains or waterings they cover, so drying could not be followed. Missing readings are not counted as dry.`,
  });
  if (!counts.wettings) return unavailable('no_data', { detail: 'no_wetting', say: NOT_SHOWN.no_wetting });
  if (!counts.covered) return unavailable('no_data', { detail: 'not_covered', say: `The probe records at ${at} don't cover any of the ${counts.wettings} rains or waterings on record.` });
  if (!counts.rose) return counts.gaps ? gaps() : unavailable('no_data', { detail: 'no_rise', say: `At ${at}: ${NOT_SHOWN.no_rise}` });
  if (!peerInfo.basis) {
    const why = peerInfo.why === 'no_soil_map' ? unit.soil.why : peerInfo.why;
    const unknown = peerInfo.unknown ? ` The soil of ${peerInfo.unknown === 1 ? 'one other zone' : `${peerInfo.unknown} other zones`} with probes here is not known yet.` : '';
    return unavailable('no_reference', { detail: why, say: `${NOT_SHOWN[why] ?? NOT_SHOWN.no_similar_soil}${unknown}` });
  }
  if (j.flagged === null) {
    if (counts.gaps > 0 && counts.gaps >= counts.followed) return gaps();
    return unavailable('no_data', {
      detail: 'too_few_events', judged: j.judged,
      say: `At ${at}, ${j.judged === 0 ? 'no' : `only ${j.judged}`} rain${j.judged === 1 ? '' : 's'} or watering${j.judged === 1 ? '' : 's'} could be compared with similar soil so far; at least ${MIN_EVENTS} are needed.`,
    });
  }
  const basis = basisWords(peerInfo.basis, unit.soil);
  const newest = j.window[0];
  const support = {
    judged: j.judged, slower: j.slower, peers: peerInfo.peers.length, basis: peerInfo.basis,
    soil_unit: unit.soil.unit, drainage_class: unit.soil.drainage, depths_cm: unit.depths,
    rule: `slower in at least ${NEED} of the last ${WINDOW_N} comparisons, and at least two thirds of them`,
  };
  const what = kindWords(j.window);
  if (!j.flagged) {
    return finding({
      observation: `After ${j.judged} ${what} we could compare, the soil at ${at} dried about as fast as in ${peerInfo.peers.length} zones on ${basis}${j.slower ? ` (slower ${times(j.slower)})` : ''}.`,
      observedAt: new Date(newest.start).toISOString(), support, provisional: true, source: 'probe and rain records, USDA soil survey',
    });
  }
  const slow = j.window.filter((c) => c.verdict === 'slower');
  const zoneMid = medianBounded(slow.map((c) => ({ h: c.zone_h, atLeast: c.zone_at_least })));
  const peerMid = medianBounded(slow.map((c) => ({ h: c.peer_h, atLeast: c.peer_at_least })));
  const ratio = medianBounded(slow.map((c) => ({ h: c.ratio, atLeast: c.zone_at_least })));
  const ratioWords = `${ratio.atLeast ? 'at least ' : ''}${ratio.h.toFixed(1)} times as long, ${hoursWords(zoneMid.h, zoneMid.atLeast)} against ${hoursWords(peerMid.h, peerMid.atLeast)}`;
  const probes = unit.probes?.length ?? 0;
  const uncertainty = `Based on ${j.judged} comparisons, each against ${peerInfo.peers.length} zones, from ${probes === 1 ? 'one probe' : `${probes} probes`} in this zone at this depth. A probe reads a small patch of soil. The settings are provisional and have not been checked on a farm.`;
  const nextCheck = ctx.lowGround === 'low'
    ? 'Walk the lowest part of this zone within two days after the next soaking rain. Look for standing water, soft ground or yellowing plants, and check the probes are seated well.'
    : 'Walk this zone within two days after the next soaking rain. Look for standing water, soft ground or yellowing plants, and check the probes are seated well.';
  const lead = `the soil at ${at} took longer to dry half-way back than in ${peerInfo.peers.length} zones on ${basis}`;
  return {
    uncertainty,
    ...finding({
      observation: j.slower === j.judged
        ? `After each of the last ${j.judged} ${what} we could compare, ${lead}: typically ${ratioWords}.`
        : `After ${j.slower} of the last ${j.judged} ${what} we could compare, ${lead}. Those ${j.slower} times it typically took ${ratioWords}.`,
      inference: 'Water may be leaving the soil here more slowly than from similar soil on this farm. This does not say why.',
      alternatives: [...ALTERNATIVES],
      observedAt: new Date(newest.start).toISOString(),
      support: { ...support, typical_hours: zoneMid.h, typical_at_least: zoneMid.atLeast, peer_hours: peerMid.h, ratio: ratio.h, ratio_at_least: ratio.atLeast },
      nextCheck, provisional: true, source: 'probe and rain records, USDA soil survey',
    }),
  };
}

// --- the whole farm -----------------------------------------------------------------------

// input: {
//   tz, zones: [{ id, name }],
//   probes: [{ id, zone_id, depth_cm, origin, series: [{ t, v }] }],
//   gauges: [{ id, zone_id, origin, readings: [{ t, v, ok }] }],
//   waterings: [{ zone_id, start, end, origin }],
//   soil: Map(zone_id → soilOf()), height: Map(zone_id → heights() row),
//   green: Map(zone_id → greenByDay()) or null when greenness can't be used,
// }
// → { units, check, zones_without_probes, unzoned_probes }
export function analyse(input) {
  const { tz = 'UTC', zones, probes, gauges, waterings, soil, height, green = null } = input;
  const names = new Map(zones.map((z) => [z.id, z.name]));
  const rainsBy = new Map();   // origin|zone (or origin|farm) → rains
  for (const g of gauges) {
    const key = `${g.origin}|${g.zone_id ?? ''}`;
    rainsBy.set(key, [...(rainsBy.get(key) ?? []), ...rainWettings(g.readings)]);
  }
  const zoned = probes.filter((p) => p.zone_id && names.has(p.zone_id));
  const groups = new Map();
  for (const p of zoned) {
    const key = `${p.origin}|${p.zone_id}|${band(p.depth_cm)}`;
    if (!groups.has(key)) groups.set(key, { origin: p.origin, zone_id: p.zone_id, band: band(p.depth_cm), probes: [] });
    groups.get(key).probes.push(p);
  }
  const wettingsCache = new Map();
  const wettingsOf = (origin, zoneId) => {
    const key = `${origin}|${zoneId}`;
    if (!wettingsCache.has(key)) {
      const rains = [...(rainsBy.get(`${origin}|`) ?? []), ...(rainsBy.get(`${origin}|${zoneId}`) ?? [])];
      const water = waterings.filter((w) => w.origin === origin && w.zone_id === zoneId).map((w) => ({ kind: 'watering', start: w.start, end: w.end ?? w.start }));
      wettingsCache.set(key, mergeWettings([...rains, ...water]));
    }
    return wettingsCache.get(key);
  };

  const units = [...groups.values()].map((g) => {
    const list = wettingsOf(g.origin, g.zone_id);
    // wettings: on record; covered: with probe readings around them; rose: a probe rose MIN_RISE;
    // followed: the zone has a value; gaps: no value because the readings stopped.
    const counts = { wettings: list.length, covered: 0, rose: 0, followed: 0, gaps: 0 };
    const events = list.map((w, i) => {
      const next = list[i + 1]?.start ?? null;
      const results = g.probes.map((p) => recession(p.series, w, next, g.band));
      const value = combine(results);
      if (results.some((r) => r.why !== 'no_baseline' && r.why !== 'no_reading')) counts.covered++;
      if (results.some((r) => isNum(r.rise) && r.rise >= MIN_RISE - 1e-12)) counts.rose++;
      if (value.state !== 'unavailable') counts.followed++;
      else if (value.why === 'gap') counts.gaps++;
      return { start: w.start, day: localDay(w.start, tz), kinds: w.kinds, rain_mm: w.rain_mm, rain_at_least: w.rain_at_least, value };
    });
    const depths = [...new Set(g.probes.map((p) => p.depth_cm))].sort((a, b) => a - b);
    return { ...g, depths, events, counts, soil: soil.get(g.zone_id) ?? { state: 'none', why: 'not_looked_up' } };
  });

  for (const u of units) {
    const info = peersOf(u, units);
    const list = info.basis ? comparisons(u, info.peers) : [];
    const j = judge(list);
    const h = height.get(u.zone_id) ?? { low_ground: 'unknown', above_lowest_ft: null, level_share: null };
    u.peer_basis = info.basis; u.peer_zones = info.peers.map((p) => p.zone_id);
    u.judged = j.judged; u.slower = j.slower; u.flagged = j.flagged;
    u.result = answer(u, j, info, u.counts, { lowGround: h.low_ground });
    u.compared = list.slice(0, MAX_EVENTS_SHOWN).map(({ start, ...c }) => c);
    u.slow_starts = j.flagged ? j.window.filter((c) => c.verdict === 'slower').map((c) => c.start) : [];
    u.support = u.result.state === 'shown' ? u.result.support : null;
  }

  // One entry per zone (and origin) with at least one flagged band, strongest evidence first.
  const flagged = new Map();
  for (const u of units.filter((x) => x.flagged)) {
    const key = `${u.origin}|${u.zone_id}`;
    flagged.set(key, [...(flagged.get(key) ?? []), u]);
  }
  const check = [...flagged.values()].map((bands) => {
    const strongest = [...bands].sort((a, b) => b.slower - a.slower || b.slower / b.judged - a.slower / a.judged || (b.support.ratio ?? 0) - (a.support.ratio ?? 0))[0];
    const zoneId = strongest.zone_id;
    const h = height.get(zoneId) ?? { low_ground: 'unknown', above_lowest_ft: null, level_share: null };
    let greenness = null;
    if (green) {
      const peerIds = [...new Set(bands.flatMap((b) => b.peer_zones))];
      greenness = greenAfter([...new Set(bands.flatMap((b) => b.slow_starts))].sort((a, b) => a - b), green.get(zoneId) ?? new Map(), peerIds.map((id) => green.get(id) ?? new Map()));
    }
    return {
      zone_id: zoneId, zone_name: names.get(zoneId), origin: strongest.origin,
      soil: strongest.soil, ...h, greenness,
      bands: bands.sort((a, b) => (a.band === 'shallow' ? -1 : 1) - (b.band === 'shallow' ? -1 : 1)).map((b) => b.band),
      key: [strongest.slower, strongest.slower / strongest.judged, strongest.support.ratio ?? 0, h.low_ground === 'low' ? 1 : 0],
    };
  }).sort((a, b) => {
    for (let i = 0; i < a.key.length; i++) if (b.key[i] !== a.key[i]) return b.key[i] - a.key[i];
    return String(a.zone_name).localeCompare(String(b.zone_name));
  }).map(({ key, ...c }, i) => ({ rank: i + 1, ...c }));

  const withProbes = new Set(zoned.map((p) => p.zone_id));
  return {
    units: units.map(({ probes: ps, events, slow_starts, support, counts, ...u }) => ({ ...u, probes: ps.length, counts })),
    check,
    zones_without_probes: zones.filter((z) => !withProbes.has(z.id)).length,
    unzoned_probes: probes.length - zoned.length,
  };
}

// --- the drainage report's "Measured on your farm" section ----------------------------------
// report.drainage (water-map) prints this as it is. It is built from analyse()'s answer as the
// route gives it (feature.mjs measured()), only when the customer can use drainage-watch.
// It stands beside the map findings and is never merged with them: no score, no rank across
// the two, and nothing here changes what the maps say (docs/features/drainage-watch.md).
export const SECTION_TITLE = 'Measured on your farm';
export const SECTION_APART = 'This is kept apart from the map findings. The maps say where water is likely to collect; this says how long the soil at your own probes stayed wet after rain or watering, compared with zones on similar soil on this farm. Neither confirms the other, and they are never combined into a score.';
export const SECTION_SOURCE = 'Measured: your farm\'s soil probes, rain gauge and waterings, with the USDA soil survey to find similar soil (drainage watch). The settings are provisional and have not been checked on a farm.';
const SECTION_ORIGIN = Object.freeze({
  simulated: 'Simulated example: made-up records, never a real farm.',
  public_reference: 'Public research data, shown as an example.',
});
const LOW_WORDS = Object.freeze({
  low: () => 'Among the lowest zones on the farm, on the USGS elevation map.',
  not_low: (c) => `About ${c.above_lowest_ft} ft above the lowest zone, on the USGS elevation map.`,
  level: () => 'The zones are too close in height to tell which is lowest.',
  unknown: () => 'Height not known.',
});
const greenWords = (g, has) => {
  if (!has?.greenness) return null;
  if (!g || !g.spells) return 'Crop greenness after these spells: not known.';
  if (!g.compared) return 'Crop greenness after these spells: no clear satellite reading of this zone and its comparison zones in the 5 to 30 days after.';
  return `Crop greenness: behind the similar-soil zones by 0.10 or more after ${g.behind} of ${g.compared} slow-drying ${g.compared === 1 ? 'spell' : 'spells'}. A separate fact; it does not change the list.`;
};

// out: the route's answer, or null → null (nothing to say) or
// { title, apart, source, state: 'shown' | 'none', zones: [...], steady, not_judged, said }
export function reportSection(out) {
  if (!out) return null;
  const base = { title: SECTION_TITLE, apart: SECTION_APART, source: SECTION_SOURCE };
  if (out.state !== 'shown') {
    const said = out.reason === 'no_consent' ? 'Your farm has not agreed to its own probe records being used, so nothing was measured.'
      : out.reason === 'no_instrument' ? 'There are no soil probe records for this farm, so nothing was measured.'
      : 'None of the farm\'s probes is in a zone, so nothing could be compared.';
    return { ...base, state: 'none', zones: [], steady: 0, not_judged: 0, said };
  }
  const units = out.units ?? [];
  const mixed = new Set(units.map((u) => u.origin)).size > 1 || units.some((u) => u.origin !== 'observed');
  const zones = (out.check ?? []).map((c) => {
    const flagged = units.filter((u) => u.zone_id === c.zone_id && u.origin === c.origin && u.flagged && u.result?.state === 'shown');
    const first = flagged[0]?.result ?? null;
    return {
      rank: c.rank, zone: c.zone_name ?? 'A zone with no name',
      example: mixed && Object.hasOwn(SECTION_ORIGIN, c.origin) ? SECTION_ORIGIN[c.origin] : null,
      observations: flagged.map((u) => u.result.observation),
      inference: first?.inference ?? null,
      alternatives: first?.alternatives ?? [],
      uncertainty: flagged.map((u) => u.result.uncertainty).filter(Boolean),
      next_check: first?.nextCheck ?? null,
      low_ground: (LOW_WORDS[c.low_ground] ?? LOW_WORDS.unknown)(c),
      greenness: greenWords(c.greenness, out.has),
    };
  });
  const steady = units.filter((u) => u.flagged === false).length;
  const notJudged = units.filter((u) => u.flagged === null).length;
  const said = zones.length
    ? `${zones.length === 1 ? 'One zone' : `${zones.length} zones`} to check in person, most evidence first.`
    : 'No zone dried more slowly than zones on similar soil often enough to be listed.';
  return { ...base, state: 'shown', zones, steady, not_judged: notJudged, said };
}
