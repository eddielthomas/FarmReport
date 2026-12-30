// =============================================================================
// sensor-disagreement/rules.mjs: one checked electrical soil-moisture estimate beside one
// soil probe reading of the same soil. Pure, no database.
// -----------------------------------------------------------------------------
// The RF2 board, combination 2: "Matched calibrated electrical estimate versus probe
// difference above 0.05 m³/m³. Check drift, depth, salinity and installation ... Preserve
// both raw readings." The kit (farm.py `panel`) flags abs(estimate - probe) > 0.05 only when
// the two are matched for depth, support and time.
//
// DIFF (0.05 m³/m³, i.e. 5 percentage points of water by volume) is a PROVISIONAL triage
// setting from the RF2 kit. Nobody has fitted it to a farm. It says the two sensors
// disagree, never which is right, and never what to do with the irrigation.
//
// What "matched" means here:
//   depth    the probe's depth equals the depth the person pairing them says the estimate
//            stands for (farm.sensor_pair.estimate_depth_cm). The estimate carries no depth.
//   support  stated in words by that person (farm.sensor_pair.support_note), shown as given.
//   day      the probe reading is on the estimate's own farm-local day, the one nearest in
//            time to the estimate's observation time. No time, no comparison.
//   origin   both rows come from the same origin: a simulated estimate is never set against
//            a real probe, nor the other way round.
// Only estimates the AGEO experimenter has marked QUALIFIED are compared (decision D1: the
// app fits no model). Both raw values are returned exactly as stored.
// =============================================================================

import { unavailable, finding } from '../_rf2/shared.mjs';

export const KIND = 'moisture_theta';
export const DIFF = 0.05;            // provisional (RF2 kit); m³/m³
export const HISTORY = 30;           // comparisons per zone, newest first

const pct = (x) => `${(x * 100).toFixed(1)}%`;
// Percentage points to one decimal, from the difference already rounded to 4 places.
const points = (d) => Math.round(round(d, 4) * 1000 + Math.sign(d) * 1e-9) / 10 + 0;
const pts = (x) => Math.abs(points(x)).toFixed(1);
const round = (x, k) => Math.round(x * 10 ** k) / 10 ** k + 0;
// Volumetric fraction → inches of water in a foot of soil.
export const inchesPerFoot = (theta) => round(theta * 12, 2);
const fraction = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1;
const dayWords = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export const ALTERNATIVES = Object.freeze([
  'The probe may have drifted since it was last checked.',
  'The probe may not sit at the depth the estimate stands for.',
  'Salty or fertilised soil can make electrical readings look wetter.',
  'A probe with an air gap or loose soil around it reads wrong.',
  'The soil the probe sees may differ from the larger area the estimate covers.',
]);
export const NEXT_CHECK = 'Check the probe for drift, confirm it sits at the paired depth, check the soil for salt, and check how the probe was installed.';

export const CAVEAT = 'This sets a soil-moisture estimate made from electrical soil readings beside a soil probe in the same place. '
  + 'Both readings are shown as recorded. A difference of more than 5 percentage points is a provisional mark that says the two sensors disagree. '
  + 'It does not say which one is right or why, and it is not a reason by itself to change irrigation.';

/**
 * Whether one pairing can be compared at all.
 * pair:  { probe_depth_cm, estimate_depth_cm } | null
 * → null when it can, else an unavailable answer.
 */
export function pairProblem(pair) {
  if (!pair) return unavailable('no_reference', { detail: 'no_pair' });
  if (pair.probe_depth_cm == null || pair.probe_depth_cm !== pair.estimate_depth_cm) {
    return unavailable('no_reference', { detail: 'depth_not_matched' });
  }
  return null;
}

/**
 * One comparison.
 * estimate: { value, uncertainty, null_reason, maturity, origin, observed_at, local_day, contract_version }
 * reading:  { value, observed_at, origin } | null   (the probe reading chosen for that day)
 * pair:     { probe_label, probe_depth_cm, estimate_depth_cm, support_note }
 */
export function compare(estimate, reading, pair) {
  const p = pairProblem(pair);
  if (p) return p;
  if (!estimate) return unavailable('no_data', { detail: 'no_estimate' });
  const meta = { local_day: estimate.local_day ?? null, origin: estimate.origin, maturity: estimate.maturity };
  if (estimate.value === null || estimate.value === undefined) return { ...unavailable('no_data', { detail: 'estimate_missing', code: estimate.null_reason ?? null }), ...meta };
  if (estimate.maturity !== 'QUALIFIED') return { ...unavailable('not_qualified'), ...meta };
  if (!fraction(estimate.value)) return { ...unavailable('not_qualified', { outside: 'physical_range' }), ...meta };
  if (!estimate.local_day) return { ...unavailable('no_data', { detail: 'no_estimate_day' }), ...meta };
  if (!estimate.observed_at) return { ...unavailable('no_data', { detail: 'no_estimate_time' }), ...meta };
  if (!reading) return { ...unavailable('no_data', { detail: 'no_probe_reading_that_day' }), ...meta };
  if (reading.origin !== estimate.origin) return { ...unavailable('no_reference', { detail: 'origins_differ' }), ...meta };
  if (!fraction(reading.value)) return { ...unavailable('no_data', { detail: 'probe_out_of_range' }), ...meta };

  if (!(typeof estimate.uncertainty === 'number' && estimate.uncertainty > 0)) return { ...unavailable('not_qualified', { detail: 'no_uncertainty' }), ...meta };
  const e = estimate.value; const r = reading.value;
  const diff = e - r;
  const flagged = Math.abs(diff) > DIFF + 1e-12;
  const gapH = round(Math.abs(new Date(reading.observed_at) - new Date(estimate.observed_at)) / 3_600_000, 2);
  const u = typeof estimate.uncertainty === 'number' && estimate.uncertainty > 0 ? estimate.uncertainty : null;
  return {
    ...finding({
      observation: `On ${dayWords(estimate.local_day)}, the electrical estimate read ${pct(e)} water by volume and the probe at ${pair.probe_depth_cm} cm read ${pct(r)}: `
        + `${pts(diff)} percentage points apart.`,
      inference: flagged
        ? 'More than the provisional 5-point mark: the two sensors disagree. This does not say which one is right.'
        : 'Within the provisional 5-point mark.',
      alternatives: flagged ? [...ALTERNATIVES] : [],
      observedAt: estimate.observed_at,
      support: {
        pairing: pair.support_note,
        depth_cm: pair.probe_depth_cm,
        hours_apart: gapH,
        estimate_uncertainty: u,
        note: u === null ? 'The estimate came with no uncertainty.' : `The estimate is give or take ${pct(u)}.`,
      },
      nextCheck: flagged ? NEXT_CHECK : null,
      provisional: true,
      source: `Science estimates, contract ${estimate.contract_version ?? 'unknown'}; probe records`,
    }),
    ...meta,
    flagged,
    // Both raw readings exactly as stored, and what was worked out from them.
    estimate_theta: e,
    probe_theta: r,
    probe_observed_at: new Date(reading.observed_at).toISOString(),
    difference_theta: round(diff, 4),
    difference_points: points(diff),
    estimate_inches_per_foot: inchesPerFoot(e),
    probe_inches_per_foot: inchesPerFoot(r),
  };
}

// Words for the codes in `detail`, for the screen.
export const DETAIL = Object.freeze({
  no_pair: 'No soil probe has been paired with this zone\'s electrical estimate.',
  depth_not_matched: 'The paired probe is not at the depth the estimate stands for.',
  no_estimate: 'No electrical soil-moisture estimate for this zone.',
  estimate_missing: 'The science team sent no moisture figure for this zone.',
  no_estimate_day: 'The estimate does not say which day it is for.',
  no_estimate_time: 'The estimate does not say what time it is for, so no probe reading can be matched to it.',
  no_probe_reading_that_day: 'The paired probe has no good reading on the estimate\'s day.',
  origins_differ: 'The estimate and the probe reading do not come from the same source, so they are not compared.',
  probe_out_of_range: 'The probe reading is outside what soil can hold.',
});
