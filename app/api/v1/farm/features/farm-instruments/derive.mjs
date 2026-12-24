// =============================================================================
// farm-instruments/derive.mjs: irrigation windows from meter, probe and rain readings.
// -----------------------------------------------------------------------------
// The rules are the RF2 kit's (README "Data lineage and scope", QFE-201):
//   - a watering ("event") starts at the start of its first metered interval with water;
//   - a probe's baseline is the mean of its good readings from 4 to 2 hours before the start;
//   - its rise is the highest good reading in the next 12 hours (shallow) or 24 hours (deep)
//     minus the baseline; onset is the first of those readings 0.003 or more above it;
//   - its pre/post difference (the kit's general panel rule) is the good reading nearest the
//     end of that period, within an hour, minus the baseline;
//   - rain covers the antecedent and response periods: 4 hours before to 24 hours after;
//   - a "control" is a rain-free period with no metered water, measured the same way, so a
//     rise that happens without watering can be seen beside the waterings.
// PROVISIONAL triage settings, not fitted to any farm (RF2 board: "Thresholds are provisional
// triage settings"): the 45 cm line between shallow and deep, the 2-hour limit on how long
// the first metered interval may be before the start time is too uncertain to time probes
// against (the kit notes clock uncertainty up to two hours), controls at 08:00 farm time,
// at least 28 hours apart, with no metered water for 24 hours either side.
// Nothing is filled in: a value that cannot be worked out is null.
// Pure: readings in, windows out.
// =============================================================================

import { localDay, localTime, addDays } from './time.mjs';

const H = 3_600_000;
export const RISE = 0.003;                 // the kit's response threshold, volumetric fraction (farm.py `hit`)
export const DEEP_FROM_CM = 45;            // provisional: Gallipoli's 30 cm is shallow, 60 cm deep
export const BASELINE = [-4 * H, -2 * H];  // kit README
export const HORIZON = { shallow: 12 * H, deep: 24 * H };   // kit README
export const RAIN_SPAN = [-4 * H, 24 * H]; // kit README: antecedent and response periods
export const MAX_START_UNCERTAINTY_H = 2;  // provisional, from the kit's two-hour clock uncertainty
export const CONTROL_HOUR = 8;             // provisional, as the Gallipoli controls (08:00)
export const CONTROL_GAP = 28 * H;         // provisional: response + baseline, so controls do not overlap
export const DRY_AROUND = 24 * H;          // provisional: no metered water this long either side of a control
export const MAX_CONTROLS_PER_ZONE = 400;
export const MAX_EVENTS = 5000;

export const band = (depthCm) => (depthCm >= DEEP_FROM_CM ? 'deep' : 'shallow');
const round = (v, k = 6) => (v === null || v === undefined ? null : Math.round(v * 10 ** k) / 10 ** k + 0);   // + 0: never -0
const good = (r) => r.ok && r.v !== null;

// A meter's readings → its intervals [{ from, to, litres }], litres null when unknown.
// Register meters: between consecutive good readings (a failed one in between is bridged,
// since the register still counts); a register that went down (reset, rollover) is unknown.
// Interval meters: each reading is what came through since the reading before it.
export function intervals(meter, readings) {
  const out = [];
  if (meter.mode === 'total') {
    let prev = null;
    for (const r of readings) {
      if (!good(r)) continue;
      if (prev) {
        const d = r.v - prev.v;
        out.push({ from: prev.t, to: r.t, litres: d < 0 ? null : round(d, 6), reset: d < 0 });
      }
      prev = r;
    }
  } else {
    let prev = null;
    for (const r of readings) {
      out.push({ from: prev ? prev.t : null, to: r.t, litres: good(r) ? r.v : null });
      prev = r;
    }
  }
  return out;
}

// Watering events of one meter: runs of intervals with water. A run next to an interval that
// could not be read has an unknown total (it may have gone on longer).
export function events(meter, ivs) {
  const out = [];
  let run = null;
  const close = (next) => {
    if (!run) return;
    if (next && next.litres === null) run.unknown = true;
    out.push(run); run = null;
  };
  for (const [i, iv] of ivs.entries()) {
    if (iv.litres !== null && iv.litres > 0) {
      if (!run) {
        const before = ivs[i - 1];
        const from = iv.from ?? iv.to;
        run = { meterId: meter.id, zoneId: meter.zoneId, start: from, end: iv.to, litres: 0, unknown: !!(before && before.litres === null),
          firstSpanH: iv.from === null ? null : (iv.to - iv.from) / H };
      }
      run.litres += iv.litres; run.end = iv.to;
    } else close(iv);
  }
  close(null);
  return out.map((e) => ({ ...e, litres: e.unknown ? null : round(e.litres, 3) }));
}

// Is the meter known to have delivered nothing over [a, b]? Needs readings on both sides.
function knownDry(ivs, a, b) {
  if (!ivs.length) return false;
  const first = ivs.find((iv) => iv.from !== null);
  if (!first || first.from > a || ivs.at(-1).to < b) return false;
  for (const iv of ivs) {
    if (iv.to <= a || (iv.from ?? iv.to) >= b) continue;
    if (iv.litres === null || iv.litres > 0) return false;
  }
  return true;
}

// Rain over [t0-4h, t0+24h] from the gauges that may speak for a zone: its own and the
// farm-wide ones. A gauge counts only when it has readings on both sides of the span and
// every reading inside it is good. The wettest such gauge is used (rain-free must mean
// rain-free on every gauge that covers it). → mm or null.
export function rainFor(gauges, t0) {
  const a = t0 + RAIN_SPAN[0]; const b = t0 + RAIN_SPAN[1];
  let best = null;
  for (const { readings } of gauges) {
    if (!readings.length) continue;
    const before = readings.filter((r) => r.t <= a && r.t >= a - 24 * H);
    const endAt = readings.find((r) => r.t >= b && r.t <= b + 24 * H);
    if (!before.length || !endAt) continue;
    const inside = readings.filter((r) => r.t > a && r.t <= endAt.t);
    if (inside.some((r) => !good(r))) continue;
    const mm = round(inside.reduce((s, r) => s + r.v, 0), 3);
    best = best === null ? mm : Math.max(best, mm);
  }
  return best;
}

// One probe around a start → { rise, onset_h, post_minus_pre }, each null when it cannot be said.
export function probeAround(probe, readings, t0) {
  const horizon = HORIZON[band(probe.depthCm)];
  const base = readings.filter((r) => good(r) && r.t >= t0 + BASELINE[0] && r.t <= t0 + BASELINE[1]);
  const post = readings.filter((r) => good(r) && r.t > t0 && r.t <= t0 + horizon);
  if (!base.length) return { rise: null, onset_h: null, post_minus_pre: null };
  const b = base.reduce((s, r) => s + r.v, 0) / base.length;
  const rise = post.length ? Math.max(...post.map((r) => r.v)) - b : null;
  const first = post.find((r) => r.v - b >= RISE - 1e-12);
  const end = t0 + horizon;
  const near = readings.filter((r) => good(r) && Math.abs(r.t - end) <= H).sort((x, y) => Math.abs(x.t - end) - Math.abs(y.t - end))[0];
  return { rise: round(rise), onset_h: first ? round((first.t - t0) / H, 3) : null, post_minus_pre: near ? round(near.v - b) : null };
}

const iso = (ms) => new Date(ms).toISOString();

// All windows of a farm.
// instruments: [{ id, label, kind, mode, zoneId, depthCm }]; readings: Map(id → [{ t, v, ok }] by time).
// → [{ sourceId, zoneId, kind, startsAt, endsAt, localDay, rainMm, litres, startUncertaintyH, overlapped, probes }]
export function deriveWindows({ instruments, readings, tz }) {
  const of = (id) => readings.get(id) ?? [];
  const meters = instruments.filter((i) => i.kind === 'meter_litres' && i.zoneId);
  const probes = instruments.filter((i) => i.kind === 'probe_theta' && i.zoneId);
  const gauges = instruments.filter((i) => i.kind === 'rain_mm');
  const gaugesFor = (zoneId) => gauges.filter((g) => g.zoneId === null || g.zoneId === zoneId).map((g) => ({ readings: of(g.id) }));
  const probeRows = (zoneId, t0, timed) => probes.filter((p) => p.zoneId === zoneId).map((p) => {
    const r = timed ? probeAround(p, of(p.id), t0) : { rise: null, onset_h: null, post_minus_pre: null };
    return { probeLabel: p.label, instrumentId: p.id, depthCm: p.depthCm, ...r };
  });

  const out = [];
  const ivsByMeter = new Map(meters.map((m) => [m.id, intervals(m, of(m.id))]));
  const starts = new Map();   // zone → event starts
  for (const m of meters) for (const e of events(m, ivsByMeter.get(m.id))) {
    if (!starts.has(m.zoneId)) starts.set(m.zoneId, []);
    starts.get(m.zoneId).push(e.start);
    out.push({ e, m });
  }
  const windows = out.slice(0, MAX_EVENTS).map(({ e, m }) => {
    const uncertainty = e.firstSpanH;
    const timed = uncertainty !== null && uncertainty <= MAX_START_UNCERTAINTY_H;
    const overlapped = (starts.get(m.zoneId) ?? []).some((s) => s !== e.start && s > e.start && s <= e.start + HORIZON.deep);
    return {
      sourceId: `readings:event:${m.id}:${iso(e.start)}`, zoneId: m.zoneId, kind: 'event',
      startsAt: e.start, endsAt: e.end, localDay: localDay(tz, e.start),
      rainMm: rainFor(gaugesFor(m.zoneId), e.start), litres: e.litres,
      startUncertaintyH: uncertainty === null ? null : round(uncertainty, 3), overlapped,
      probes: probeRows(m.zoneId, e.start, timed),
    };
  });

  // Controls: zones with a meter and a probe.
  for (const zoneId of new Set(probes.map((p) => p.zoneId))) {
    const zoneMeters = meters.filter((m) => m.zoneId === zoneId);
    if (!zoneMeters.length) continue;   // without a meter nobody can say no water was put on
    const times = probes.filter((p) => p.zoneId === zoneId).flatMap((p) => of(p.id).map((r) => r.t));
    if (!times.length) continue;
    let lo = Infinity; let hi = -Infinity;   // a loop, not Math.min(...): a spread of 125k+ values overflows the stack
    for (const t of times) { if (t < lo) lo = t; if (t > hi) hi = t; }
    let day = localDay(tz, lo);
    const last = localDay(tz, hi);
    let lastAt = -Infinity; let n = 0;
    for (let guard = 0; day <= last && guard < 3700 && n < MAX_CONTROLS_PER_ZONE; guard++, day = addDays(day, 1)) {
      const t0 = localTime(tz, day, CONTROL_HOUR);
      if (t0 === null || t0 - lastAt < CONTROL_GAP) continue;
      if (!zoneMeters.every((m) => knownDry(ivsByMeter.get(m.id), t0 - DRY_AROUND, t0 + DRY_AROUND))) continue;
      if (rainFor(gaugesFor(zoneId), t0) !== 0) continue;
      const rows = probeRows(zoneId, t0, true);
      if (!rows.some((r) => r.rise !== null)) continue;
      windows.push({
        sourceId: `readings:control:${zoneId}:${iso(t0)}`, zoneId, kind: 'control',
        startsAt: t0, endsAt: null, localDay: day, rainMm: 0, litres: 0,
        startUncertaintyH: null, overlapped: false, probes: rows,
      });
      lastAt = t0; n++;
    }
  }
  return windows;
}
