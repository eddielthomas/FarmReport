// =============================================================================
// response-iq/rules.mjs: did the soil probes rise after a watering, depth by depth?
// -----------------------------------------------------------------------------
// Two rules from the RF2 kit, shown side by side and never mixed:
//   majority  (farm.py `hit`, the orchard rule): a depth "responds" when at least 2 of its
//             3 probes rise by 0.003 (volumetric fraction) or more. Applied only where a depth
//             has exactly three probes, each with a rise; otherwise it is not applied.
//   pre/post  (farm.py `panel`, the general rule): the reading at the end of the response
//             period minus the baseline, averaged over the depth's probes. Below 0.003 the kit
//             says "Verify flow and probe contact".
// Both thresholds are PROVISIONAL triage settings (RF2 board), not fitted to any farm.
// Controls (rain-free periods with no metered water) are judged the same way and shown
// beside the waterings: a control that "responds" shows how often probes rise anyway.
// Only rain-free waterings, without another watering inside their response period, count
// in the tallies. Nothing here says why a depth did or did not respond.
// Pure.
// =============================================================================

import { finding, unavailable } from '../_rf2/shared.mjs';

export const RISE = 0.003;
export const DEEP_FROM_CM = 45;   // provisional, as farm-instruments/derive.mjs
export const NEAREST_CONTROL_DAYS = 14;
export const band = (depthCm) => (depthCm >= DEEP_FROM_CM ? 'deep' : 'shallow');
const round = (v, k = 4) => (v === null || v === undefined ? null : Math.round(v * 10 ** k) / 10 ** k + 0);
const points = (theta) => round(theta * 100, 2);   // volumetric fraction → percentage points

export const rainState = (mm) => (mm === null || mm === undefined ? 'unknown' : mm === 0 ? 'dry' : 'rain');

// The kit judges a watering only when it was rain-free (farm.py `panel`: rain == 0; the
// board: "General rain-free panel"). When rain fell in the window, or no gauge covers it,
// a rise (or none) cannot be put down to the watering, so the next check says that instead
// of asking to check the flow and the probes. Only the recorded rain_mm is known here; the
// window holds no forecast.
export const RAIN_CHECK = Object.freeze({
  rain: 'Rain fell in this period, so a rise or its absence cannot be put down to the watering. Look again after the next rain-free watering before checking the flow or the probes.',
  unknown: 'No rain gauge covers this period, so rain cannot be ruled out. Look again after a watering on a day known to be dry before checking the flow or the probes.',
});
const RAIN_ALTERNATIVE = Object.freeze({
  rain: 'Rain fell in the same period and wets the soil as well.',
  unknown: 'Rain may have fallen in the same period; no gauge covers it.',
});

const ALTERNATIVES = Object.freeze([
  'The probes may sit outside the patch the water wetted.',
  'Water may have reached this depth after the period closed.',
  'A probe may not be in good contact with the soil.',
]);

// The kit's majority rule for one depth → finding | unavailable
export function majority(probes, { depthCm, kind, observedAt = null, rain = 'dry' }) {
  if (probes.length !== 3) return unavailable('no_data', { detail: 'needs_three_probes', probes: probes.length });
  if (probes.some((p) => p.rise === null)) return unavailable('no_data', { detail: 'probe_reading_missing' });
  const hits = probes.filter((p) => p.rise >= RISE - 1e-12).length;
  const responds = hits >= 2;
  const what = kind === 'control' ? 'this dry period' : 'the watering';
  const wet = kind === 'event' && rain !== 'dry' ? rain : null;   // rain or unknown in a watering's window
  const alts = kind === 'control' ? ['Dew, a sensor drifting or water moving sideways can raise a probe.'] : (responds ? ['Water from somewhere else can also raise a probe.'] : [...ALTERNATIVES]);
  return {
    ...finding({
      observation: `${hits} of 3 probes at ${depthCm} cm rose by at least ${points(RISE)} percentage points after ${what}.`,
      inference: responds
        ? (kind === 'control' ? 'The probes rose without metered water. Treat rises at this depth with care.' : 'The soil at this depth got wetter after the watering.')
        : (kind === 'control' ? 'No rise without water, as expected.' : 'No majority rise at this depth.'),
      alternatives: wet ? [RAIN_ALTERNATIVE[wet], ...alts] : alts,
      observedAt,
      support: { probes: 3, rose: hits, rule: 'at least 2 of 3 probes rise by 0.003 or more', rain },
      nextCheck: wet ? RAIN_CHECK[wet]
        : kind === 'event' && !responds ? 'Compare where the probes sit with where the water goes, and the flow log with the meter.' : null,
      provisional: true,
      source: 'probe and meter records',
    }),
    responds, hits,
  };
}

// The kit's general pre/post difference for one depth → finding | unavailable
export function prePost(probes, { depthCm, kind, observedAt = null, rain = 'dry' }) {
  const vals = probes.map((p) => p.post_minus_pre).filter((v) => v !== null && v !== undefined);
  if (!vals.length) return unavailable('no_data', { detail: 'no_pre_post' });
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const below = mean < RISE - 1e-12;
  const wet = kind === 'event' && rain !== 'dry' ? rain : null;
  return {
    ...finding({
      observation: `At the end of the period, the ${vals.length === 1 ? 'probe' : `${vals.length} probes`} at ${depthCm} cm read ${points(mean) >= 0 ? '+' : ''}${points(mean)} percentage points against before${vals.length === 1 ? '' : ', on average'}.`,
      // The kit asks for a check only after a rain-free watering.
      inference: kind === 'event' && below && !wet ? 'Less than the provisional 0.3 points the kit uses to ask for a check.' : null,
      alternatives: wet ? [RAIN_ALTERNATIVE[wet], ...(below ? ALTERNATIVES : [])] : kind === 'event' && below ? [...ALTERNATIVES] : [],
      observedAt,
      support: { probes: vals.length, of: probes.length, rain },
      nextCheck: wet ? RAIN_CHECK[wet]
        : kind === 'event' && below ? 'Check the flow and that the probes are in good contact with the soil.' : null,
      provisional: true,
      source: 'probe records',
    }),
    mean: round(mean, 6), below,
  };
}

// One window's depths → [{ depth_cm, band, probes, majority, pre_post }]
export function depths(window, probes) {
  const at = new Map();
  for (const p of probes) { if (!at.has(p.depth_cm)) at.set(p.depth_cm, []); at.get(p.depth_cm).push(p); }
  const observedAt = window.starts_at ? new Date(window.starts_at).toISOString() : null;
  const rain = rainState(window.rain_mm);
  return [...at.entries()].sort((a, b) => a[0] - b[0]).map(([depthCm, ps]) => {
    const list = ps.sort((a, b) => a.probe_label.localeCompare(b.probe_label, 'en', { numeric: true }));
    return {
      depth_cm: depthCm, band: band(depthCm),
      probes: list.map((p) => ({ label: p.probe_label, rise: p.rise, onset_h: p.onset_h, post_minus_pre: p.post_minus_pre ?? null })),
      majority: majority(list, { depthCm, kind: window.kind, observedAt, rain }),
      pre_post: prePost(list, { depthCm, kind: window.kind, observedAt, rain }),
    };
  });
}

// Counts in the tallies: rain-free, not overlapped, start timed.
export const counts = (w) => rainState(w.rain_mm) === 'dry' && !w.overlapped;

// Per zone and depth: how many rain-free waterings responded, and how many controls rose.
export function tallies(windows) {
  const out = new Map();
  for (const w of windows) {
    if (!counts(w)) continue;
    for (const d of w.depths) {
      if (d.majority.state !== 'shown') continue;
      const key = `${w.zone_id}|${d.depth_cm}`;
      const t = out.get(key) ?? { zone_id: w.zone_id, depth_cm: d.depth_cm, band: d.band, events: { responded: 0, judged: 0 }, controls: { rose: 0, judged: 0 } };
      if (w.kind === 'event') { t.events.judged++; if (d.majority.responds) t.events.responded++; } else { t.controls.judged++; if (d.majority.responds) t.controls.rose++; }
      out.set(key, t);
    }
  }
  return [...out.values()].sort((a, b) => String(a.zone_id).localeCompare(String(b.zone_id)) || a.depth_cm - b.depth_cm);
}

// The control nearest in time to each watering, in the same zone, within two weeks.
export function nearestControl(event, controls) {
  let best = null;
  for (const c of controls) {
    if (c.zone_id !== event.zone_id) continue;
    const gap = Math.abs(new Date(c.starts_at) - new Date(event.starts_at));
    if (gap > NEAREST_CONTROL_DAYS * 86_400_000) continue;
    if (!best || gap < best.gap) best = { gap, id: c.id, day: c.day };
  }
  return best ? { id: best.id, day: best.day } : null;
}
