// =============================================================================
// water-arrival/rules.mjs: how long water takes to reach each probe after the meter
// starts, learned per block (zone), depth and probe from past waterings (RF2 combination 5,
// "Water arrival clock": "Meter start + port response + depth, learned separately for each
// block. Notify only after expected arrival window and valid sensor coverage. Show early,
// delayed and unknown.").
// -----------------------------------------------------------------------------
// The arrival lag of one probe in one watering is the window's onset_h (farm-instruments,
// derive.mjs): hours from the start of the first metered interval with water to the first
// good reading 0.003 or more above the probe's baseline, inside the response period (12 h
// shallow, 24 h deep). The kit's 0.003 and the periods are the same as response-iq's.
//
// A watering teaches the clock only when it is rain-free (a gauge covers it and read 0),
// has no other watering inside its period, has a timed meter start (first metered interval
// two hours or shorter) and, for the probe, readings with no gap longer than MAX_GAP_H
// up to the rise, or to the end of the period when there was no rise.
//
// The clock for a probe: the median lag of its recent arrivals (the middle) and 1.4826 x
// the median absolute deviation (the spread, a robust standard deviation). Expected window:
// the middle +/- 3 spreads, never narrower than +/- half an hour or the record's own time
// step, never before the meter start, never past the end of the period.
//
// Each watering is judged only against waterings BEFORE it, so the history shown is a
// replay of what would have been said at the time. Nothing here says why water was early,
// late or missing.
// Every setting is a PROVISIONAL triage setting chosen here (RF2 board), not fitted to any
// farm: see docs/features/water-arrival.md for where each comes from.
// Pure.
// =============================================================================

import { finding, unavailable } from '../_rf2/shared.mjs';

export const RISE = 0.003;                       // the kit's (farm.py `hit`), as response-iq
export const DEEP_FROM_CM = 45;                  // as farm-instruments/derive.mjs
export const HORIZON_H = Object.freeze({ shallow: 12, deep: 24 });   // derive.mjs response periods
export const MAX_START_UNCERTAINTY_H = 2;        // derive.mjs: longer first intervals are not timed
export const MAX_GAP_H = 2;                      // a longer gap between good probe readings is a sensor gap
export const MIN_ARRIVALS = 8;                   // arrivals a probe needs before it gets a clock
export const SPREAD_K = 3;                       // "very conservative" in Leys et al. (2013)
export const MAD_TO_SD = 1.4826;                 // MAD x 1.4826 = SD for normally spread values
export const MIN_HALF_H = 0.5;                   // the window is never narrower than +/- 30 minutes
export const ARRIVAL_SHARE = 0.8;                // a missing rise is "delayed" only for a probe that rose after 4 of 5 waterings
export const HISTORY = 30;                       // the newest qualifying waterings a clock learns from
export const HISTORY_DAYS = 365;
export const NOTICE_DAYS = 14;                   // the kit's notify.py freshness: older waterings raise no notice
export const KIND = 'water-late';
export const STATUSES = Object.freeze(['on_time', 'early', 'delayed', 'waiting', 'unknown']);

const H = 3_600_000;
export const band = (depthCm) => (depthCm >= DEEP_FROM_CM ? 'deep' : 'shallow');
const round = (v, k = 3) => (v === null || v === undefined ? null : Math.round(v * 10 ** k) / 10 ** k + 0);
export const inches = (cm) => `${Math.round((cm / 2.54) * 10) / 10} in`;

// Hours as people say them: "35 min", "2 h", "1 h 40 min".
export function duration(h) {
  if (h === null || h === undefined || !Number.isFinite(h)) return null;
  const m = Math.round(h * 60);
  if (m < 60) return `${m} min`;
  const hh = Math.floor(m / 60); const mm = m % 60;
  return mm ? `${hh} h ${mm} min` : `${hh} h`;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};

// As response-iq: no reading is 'unknown'; a reading that cannot be used is 'unusable'.
export function rainState(mm) {
  if (mm === null || mm === undefined || (typeof mm === 'string' && mm.trim() === '')) return 'unknown';
  if (typeof mm !== 'number' && typeof mm !== 'string') return 'unusable';
  const n = Number(mm);
  if (!Number.isFinite(n) || n < 0) return 'unusable';
  return n === 0 ? 'dry' : 'rain';
}

// Why a watering cannot be used for arrival times, or null when it can.
//   rain | no_rain_gauge | rain_unusable | other_watering | no_meter_start
export function excluded(w) {
  const rain = rainState(w.rain_mm);
  if (rain === 'rain') return 'rain';
  if (rain === 'unknown') return 'no_rain_gauge';
  if (rain === 'unusable') return 'rain_unusable';
  if (w.overlapped === true) return 'other_watering';
  if (w.derived_from === 'readings') {
    const u = w.start_uncertainty_h;
    if (u === null || u === undefined || !Number.isFinite(u) || u > MAX_START_UNCERTAINTY_H) return 'no_meter_start';
  }
  return null;
}

// One probe in one watering → what its readings can say about arrival.
//   { state: 'arrived', lag_h, resolution_h }    rose; resolution_h null when not known
//   { state: 'no_rise', covered_to_h }           no rise seen; readings continuous up to covered_to_h
//   { state: 'gap', detail }                     the readings cannot time it
// Windows worked out from the farm's readings bring `coverage` from farm.instrument_reading:
//   { n, last_h, gap_from_h, onset_gap_h } (hours after the meter start, good readings inside
//   the response period only; gap_from_h is where the first gap longer than MAX_GAP_H begins,
//   counting from the start itself; onset_gap_h is the gap just before the onset reading).
// Readings are continuous up to the first long gap. With none, up to the last reading, or to
// the end of the period when the last reading is within MAX_GAP_H of it: the same tolerance
// as inside the period.
// Imported windows carry no readings: their rise and onset are taken as the source gave them.
export function coveredTo(cov, horizon) {
  if (cov.gap_from_h !== null && cov.gap_from_h !== undefined) return Math.min(cov.gap_from_h, horizon);
  return horizon - cov.last_h <= MAX_GAP_H + 1e-9 ? horizon : Math.min(cov.last_h, horizon);
}

export function timing(probe, w) {
  const horizon = HORIZON_H[band(probe.depth_cm)];
  if (probe.rise === null || probe.rise === undefined) return { state: 'gap', detail: 'not_timed' };
  const onset = probe.onset_h ?? null;
  if (onset !== null && (!Number.isFinite(onset) || onset < 0 || onset > horizon + 1e-9)) return { state: 'gap', detail: 'not_timed' };
  if (w.derived_from === 'readings') {
    const cov = probe.coverage ?? null;
    if (!cov || !cov.n) return { state: 'gap', detail: 'no_readings' };
    const covered = coveredTo(cov, horizon);
    if (onset !== null) {
      if (covered < onset - 1e-9) return { state: 'gap', detail: 'gap_before_rise' };
      const step = cov.onset_gap_h ?? null;
      const start = w.start_uncertainty_h ?? null;
      return { state: 'arrived', lag_h: round(onset), resolution_h: step === null || start === null ? null : round(step + start) };
    }
    return { state: 'no_rise', covered_to_h: round(covered), gap: cov.gap_from_h !== null && cov.gap_from_h !== undefined };
  }
  if (onset !== null) return { state: 'arrived', lag_h: round(onset), resolution_h: null };
  return { state: 'no_rise', covered_to_h: horizon };
}

// The smallest step between different lags: how finely the record itself is timed.
function recordStep(lags) {
  const s = [...new Set(lags.map((x) => round(x, 4)))].sort((a, b) => a - b);
  let best = null;
  for (let i = 1; i < s.length; i++) { const d = s[i] - s[i - 1]; if (d > 1e-6 && (best === null || d < best)) best = d; }
  return best;
}

// A probe's clock from earlier qualifying waterings: [{ at (ms), timing }], oldest first.
// Only arrivals and no-rises watched to the end of the period count.
//   → { state: 'learned', middle_h, spread_h, half_h, early_h, late_h, arrivals, judged, share, resolution_h, from, to }
//   | { state: 'learning', arrivals, judged, needed }
export function clockFrom(history, depthCm) {
  const horizon = HORIZON_H[band(depthCm)];
  const used = history.filter((x) => x.timing.state === 'arrived' || (x.timing.state === 'no_rise' && x.timing.covered_to_h >= horizon - 1e-9));
  const lags = used.filter((x) => x.timing.state === 'arrived').map((x) => x.timing.lag_h);
  const judged = used.length;
  if (lags.length < MIN_ARRIVALS) return { state: 'learning', arrivals: lags.length, judged, needed: MIN_ARRIVALS };
  const middle = median(lags);
  const spread = MAD_TO_SD * median(lags.map((x) => Math.abs(x - middle)));
  const known = used.map((x) => x.timing.resolution_h).filter((v) => v !== null && v !== undefined);
  const resolution = known.length ? median(known) : recordStep(lags);
  const half = Math.max(SPREAD_K * spread, MIN_HALF_H, resolution ?? 0);
  return {
    state: 'learned',
    middle_h: round(middle), spread_h: round(spread), half_h: round(half),
    early_h: round(Math.max(0, middle - half)), late_h: round(Math.min(horizon, middle + half)),
    arrivals: lags.length, judged, share: round(lags.length / judged, 3), resolution_h: round(resolution),
    from: new Date(used[0].at).toISOString(), to: new Date(used.at(-1).at).toISOString(),
  };
}

// Words for each reason a status cannot be given.
export const WHY = Object.freeze({
  rain: 'Rain fell around this watering, so a rise cannot be timed from the meter.',
  no_rain_gauge: 'No rain gauge covers this watering, so rain cannot be ruled out.',
  rain_unusable: 'The rain reading for this watering can\'t be used; check the gauge record.',
  other_watering: 'Another watering came inside its period, so the rise cannot be put down to this one.',
  no_meter_start: 'The meter\'s first reading with water is too far from the one before it, so the start time is not known closely enough.',
  // Said once under a line that may hold several probes, so no word for "this probe".
  not_timed: 'No readings just before the watering to measure a rise from.',
  no_readings: 'No good readings after the watering.',
  gap_before_rise: 'Readings stop for more than two hours before the rise, so when the water arrived is not known.',
  readings_end: 'Readings stop before the usual arrival time, so whether water arrived is not known yet. Bring in newer probe readings.',
  sensor_gap: 'Readings stop for more than two hours before the usual arrival time, so whether water arrived is not known.',
  not_enough_history: 'Not enough past waterings yet to know the usual time.',
  often_no_rise: 'A missing rise is common here: it often does not happen after a watering, so it is not called late.',
});

const ALTERNATIVES_LATE = Object.freeze([
  'Lower flow or pressure than usual, or a blocked emitter near the probe.',
  'The valve may have opened later than the meter shows, or the watering was small.',
  'The probe may sit outside the patch the water wets, or have lost contact with the soil.',
]);

const who = (p, depthCm) => `${p} at ${inches(depthCm)}`;
const windowWords = (c) => `${c.early_h > 0 ? `${duration(c.early_h)} to ` : 'within '}${duration(c.late_h)}`;

// One probe in one watering → { status, detail, lag_h, expected, ...finding }
export function judge(w, probe, t, clock, now) {
  const at = w.starts_at;
  const startMs = new Date(at).getTime();
  const base = { lag_h: t.state === 'arrived' ? t.lag_h : null, expected: clock?.state === 'learned' ? { early_h: clock.early_h, late_h: clock.late_h, middle_h: clock.middle_h } : null };
  const support = {
    basis: 'past rain-free waterings of this probe, median and robust spread',
    arrivals: clock?.arrivals ?? 0, judged: clock?.judged ?? 0, share: clock?.state === 'learned' ? clock.share : null,
    start_uncertainty_h: w.start_uncertainty_h ?? null, resolution_h: t.resolution_h ?? null,
    coverage: w.derived_from === 'readings' ? 'checked against the probe readings' : 'as recorded by the source',
  };
  const name = who(probe.probe_label, probe.depth_cm);
  const unknown = (detail) => ({
    status: 'unknown', detail, why: WHY[detail], ...base,
    ...finding({
      observation: t.state === 'arrived' ? `${name} rose ${duration(t.lag_h)} after the meter started.` : `${name}: ${WHY[detail]}`,
      inference: t.state === 'arrived' ? WHY[detail] : null,
      observedAt: at, support, provisional: true, source: 'probe and meter records',
      nextCheck: detail === 'readings_end' ? 'Bring in newer probe readings for this block.'
        : detail === 'rain_unusable' ? 'Check the rain gauge record.'
        : ['not_timed', 'no_readings', 'gap_before_rise', 'sensor_gap'].includes(detail) ? 'Check the probe and its logger for missed readings.' : null,
    }),
  });
  const why = excluded(w);
  if (why) return unknown(why);
  if (t.state === 'gap') return unknown(t.detail);
  if (!clock || clock.state !== 'learned') return unknown('not_enough_history');
  const usual = `Usually ${windowWords(clock)} (middle ${duration(clock.middle_h)}), from ${clock.arrivals} past waterings.`;
  if (t.state === 'arrived') {
    const status = t.lag_h < clock.early_h - 1e-9 ? 'early' : t.lag_h > clock.late_h + 1e-9 ? 'delayed' : 'on_time';
    return {
      status, detail: status === 'delayed' ? 'arrived_late' : null, ...base,
      ...finding({
        observation: `${name} rose ${duration(t.lag_h)} after the meter started.`,
        inference: status === 'on_time' ? `On time. ${usual}`
          : status === 'early' ? `Earlier than usual. ${usual}` : `Later than usual. ${usual}`,
        alternatives: status === 'early' ? ['Water from somewhere else, or a watering before this one, can wet the probe sooner.', 'The probe may have been moved.']
          : status === 'delayed' ? [...ALTERNATIVES_LATE] : [],
        observedAt: at, support, provisional: true, source: 'probe and meter records',
        nextCheck: status === 'delayed' ? 'Check that the valve opened on time, the flow at the emitters near the probe, and the probe.' : null,
      }),
    };
  }
  // No rise seen.
  if (t.covered_to_h >= clock.late_h - 1e-9) {
    if (clock.share < ARRIVAL_SHARE - 1e-9) {
      return { ...unknown('often_no_rise'), observation: `${name} did not rise within ${duration(clock.late_h)} of the meter starting.`,
        inference: `${WHY.often_no_rise} It rose after ${clock.arrivals} of its last ${clock.judged} waterings.` };
    }
    return {
      status: 'delayed', detail: 'no_rise', ...base,
      ...finding({
        observation: `${name} did not rise within ${duration(clock.late_h)} of the meter starting, with readings throughout.`,
        inference: `Later than usual: not reached by the end of its usual time. ${usual} It rose after ${clock.arrivals} of its last ${clock.judged} waterings.`,
        alternatives: [...ALTERNATIVES_LATE, 'Water may still arrive after the usual time.'],
        observedAt: at, support, provisional: true, source: 'probe and meter records',
        nextCheck: 'Check that the valve opened on time, the flow at the emitters near the probe, and the probe.',
      }),
    };
  }
  const by = startMs + clock.late_h * H;
  if (now < by) {
    return {
      status: 'waiting', detail: null, ...base, expected_by: new Date(by).toISOString(),
      ...finding({ observation: `${name} has not risen yet.`, inference: `Expected by ${duration(clock.late_h)} after the meter started. ${usual}`, observedAt: at, support, provisional: true, source: 'probe and meter records' }),
    };
  }
  return unknown(t.gap ? 'sensor_gap' : 'readings_end');
}

// The waterings of a farm → each judged against only the waterings before it, and the
// clock each probe has now. windows: [{ id, zone_id, kind, starts_at, rain_mm, overlapped,
// start_uncertainty_h, derived_from, origin, source_id, probes: [{ probe_label, depth_cm,
// rise, onset_h, coverage? }] }]. Clocks never mix origins.
export function replay(windows, now) {
  const events = windows.filter((w) => w.kind === 'event').map((w) => ({ ...w, at: new Date(w.starts_at).getTime() }))
    .sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)));
  const histories = new Map();
  const key = (w, p) => `${w.origin}|${w.zone_id ?? ''}|${p.depth_cm}|${p.probe_label}`;
  const recent = (list, at) => list.filter((x) => x.at < at && x.at >= at - HISTORY_DAYS * 86_400_000).slice(-HISTORY);
  const judged = [];
  for (const w of events) {
    const probes = [...w.probes].sort((a, b) => a.depth_cm - b.depth_cm || a.probe_label.localeCompare(b.probe_label, 'en', { numeric: true }));
    const out = [];
    for (const p of probes) {
      const k = key(w, p);
      const list = histories.get(k) ?? [];
      const t = timing(p, w);
      const clock = clockFrom(recent(list, w.at), p.depth_cm);
      out.push({ probe_label: p.probe_label, depth_cm: p.depth_cm, band: band(p.depth_cm), ...judge(w, p, t, clock, now) });
      if (!excluded(w) && t.state !== 'gap') list.push({ at: w.at, timing: t });
      histories.set(k, list);   // every probe seen gets a row, also one still learning from nothing
    }
    judged.push({ ...w, probes: out });
  }
  // The clock each probe has after its newest watering (a record that ended long ago keeps
  // the clock it had then; `to` says when).
  const clocks = [...histories.entries()].map(([k, list]) => {
    const [origin, zone, depth, ...label] = k.split('|');
    const depthCm = Number(depth);
    const clock = list.length ? clockFrom(recent(list, list.at(-1).at + 1), depthCm) : clockFrom([], depthCm);
    return { origin, zone_id: zone || null, depth_cm: depthCm, band: band(depthCm), probe_label: label.join('|'), clock };
  });
  return { waterings: judged.reverse(), clocks };
}

// A watering's headline: the worst of its probes' statuses, unknown last.
const ORDER = ['delayed', 'early', 'waiting', 'on_time'];
export function headline(probes) {
  for (const s of ORDER) if (probes.some((p) => p.status === s)) return s;
  return 'unknown';
}

// Clocks grouped for the screen: blocks → depths → probes.
export function blocks(clocks, zoneNames) {
  const byZone = new Map();
  for (const c of clocks) {
    const z = `${c.origin}|${c.zone_id ?? ''}`;
    if (!byZone.has(z)) byZone.set(z, { zone_id: c.zone_id, zone_name: c.zone_id ? zoneNames.get(c.zone_id) ?? null : null, origin: c.origin, depths: new Map() });
    const b = byZone.get(z);
    if (!b.depths.has(c.depth_cm)) b.depths.set(c.depth_cm, { depth_cm: c.depth_cm, band: c.band, probes: [] });
    const { arrivals, judged, needed } = c.clock;
    b.depths.get(c.depth_cm).probes.push({ probe_label: c.probe_label, clock: c.clock.state === 'learned' ? c.clock : unavailable('no_data', { detail: 'not_enough_history', arrivals, judged, needed }) });
  }
  return [...byZone.values()].map((b) => ({
    ...b,
    depths: [...b.depths.values()].sort((x, y) => x.depth_cm - y.depth_cm).map((d) => ({ ...d, probes: d.probes.sort((x, y) => x.probe_label.localeCompare(y.probe_label, 'en', { numeric: true })) })),
  })).sort((a, b) => String(a.zone_name ?? '').localeCompare(String(b.zone_name ?? '')) || a.origin.localeCompare(b.origin));
}

// --- notices --------------------------------------------------------------------
// One per watering with a delayed probe, only for the farm's own (observed) records, only
// for waterings that started in the last NOTICE_DAYS, and only once its window has passed
// with readings to show it (that is what 'delayed' already needs).
export const noticeKey = (sourceId) => `${KIND}:${sourceId}`;

export function notices(waterings, { now, zoneNames, when }) {
  const out = [];
  for (const w of waterings) {
    if (w.origin !== 'observed' || now - new Date(w.starts_at).getTime() > NOTICE_DAYS * 86_400_000) continue;
    const late = w.probes.filter((p) => p.status === 'delayed');
    if (!late.length) continue;
    const zone = w.zone_id ? zoneNames.get(w.zone_id) ?? null : null;
    const place = zone ?? 'your farm';
    const list = late.map((p) => `${who(p.probe_label, p.depth_cm)} (usually ${windowWords({ early_h: p.expected.early_h, late_h: p.expected.late_h })} after the meter starts${p.detail === 'arrived_late' ? `; this time ${duration(p.lag_h)}` : '; no rise seen'})`);
    out.push({
      category: KIND, severity: 'medium', zoneId: w.zone_id ?? null, dedupKey: noticeKey(w.source_id),
      title: `Water was later than usual reaching the probes in ${place}`,
      summary: `After the watering that started ${when(w.starts_at)}, ${late.length === 1 ? 'one probe' : `${late.length} probes`} did not rise in the usual time: ${list.join('; ')}. `
        + 'Usual times are learned from this block\'s own past rain-free waterings, with provisional settings. This is a reason to check, not a diagnosis: '
        + 'check that the valve opened on time, the flow at the emitters near the probes, and the probes themselves.',
      evidence: {
        origin: 'observed', window_source_id: w.source_id, starts_at: new Date(w.starts_at).toISOString(), provisional: true,
        basis: 'median and robust spread of past rain-free waterings of each probe',
        probes: late.map((p) => ({ label: p.probe_label, depth_cm: p.depth_cm, detail: p.detail, lag_h: p.lag_h, early_h: p.expected.early_h, late_h: p.expected.late_h })),
      },
    });
  }
  return out;
}

// Open notices that should close: → [{ alertId, reason }]. reason 'data_changed' when the
// watering is gone or no longer late (newer or corrected records); 'passed' when a later
// qualifying watering in the same block reached every one of those probes on time or early.
// `existing`: the source ids of the notices' waterings that are still stored. One that is
// stored but older than the waterings read is left as it is.
export function toClose(open, waterings, existing = new Set()) {
  const bySource = new Map(waterings.map((w) => [w.source_id, w]));
  const out = [];
  for (const a of open) {
    const src = a.evidence?.window_source_id;
    const labels = Array.isArray(a.evidence?.probes) ? a.evidence.probes.map((p) => `${p.depth_cm}|${p.label}`) : [];
    const w = typeof src === 'string' ? bySource.get(src) : null;
    if (!w && typeof src === 'string' && existing.has(src)) continue;
    if (!w || !w.probes.some((p) => p.status === 'delayed' && labels.includes(`${p.depth_cm}|${p.probe_label}`))) { out.push({ alertId: a.id, reason: 'data_changed' }); continue; }
    const after = waterings.filter((x) => x.origin === w.origin && x.zone_id === w.zone_id && new Date(x.starts_at) > new Date(w.starts_at));
    const fine = after.some((x) => labels.every((l) => x.probes.some((p) => `${p.depth_cm}|${p.probe_label}` === l && (p.status === 'on_time' || p.status === 'early'))));
    if (fine) out.push({ alertId: a.id, reason: 'passed' });
  }
  return out;
}
