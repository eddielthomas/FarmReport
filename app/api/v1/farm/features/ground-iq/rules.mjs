// =============================================================================
// ground-iq/rules.mjs: what may be said about one zone's ground movement. Pure, no database.
// -----------------------------------------------------------------------------
// The number is the AGEO experimenter's adjudicated estimate: signed line-of-sight (LOS)
// displacement in millimetres relative to an approved stable reference, over a recorded
// interval, with its uncertainty (sigma, mm). This app processes no radar image and fits
// nothing (decision D1). It shows a number only when the experimenter has marked it
// QUALIFIED and given sigma.
//
// REVIEW_SIGMA is the RF2 kit's exploratory review mark (farm.py: |los| >= 3 × sigma →
// "Review displacement reference"; board table: "exploratory review at three sigma").
// It is a PROVISIONAL TRIAGE SETTING. It never says the ground is unsafe, why it moved,
// or that a structure, canal or pipe is failing.
// The sign follows the source's convention; this app does not turn LOS into up or down.
// =============================================================================

import { unavailable, finding } from '../_rf2/shared.mjs';

export const KIND = 'los_mm';
export const REVIEW_SIGMA = 3;   // provisional triage setting (RF2 kit), not validated

const FROM_CODE = {
  NO_STABLE_REFERENCE: 'no_reference',
  REFERENCE_NOT_PASSED: 'no_reference',
  NO_COMPARISON_GROUP: 'no_reference',
  NO_VALID_OBSERVATIONS: 'no_data',
  NOT_QUALIFIED: 'not_qualified',
  STALE: 'stale',
};
export const reasonFor = (code) => (Object.hasOwn(FROM_CODE, code ?? '') ? FROM_CODE[code] : 'no_data');

export const mmToIn = (mm) => mm / 25.4;
const signed = (x, d) => (x > 0 ? `+${x.toFixed(d)}` : x.toFixed(d));

export const ALTERNATIVES = Object.freeze([
  'A change at the reference point rather than here',
  'A step from equipment or processing, not the ground',
  'Seasonal swelling and shrinking of the soil',
  'Changing soil moisture or crop cover affecting the radar signal',
]);

export const CAVEAT = 'Ground movement is worked out and checked by our science team from satellite radar, measured along the '
  + 'satellite\'s line of sight against a stable reference point, not straight up or down. It is a screening aid: it is not a '
  + 'safety assessment and does not say why the ground moved. The three-times-uncertainty review mark is a provisional '
  + 'starting point, not a tested threshold.';

// row: { value, uncertainty, null_reason, maturity, origin, contract_version, observed_at, local_day } or undefined
export function zoneView(row) {
  if (!row) return { ...unavailable('no_data'), origin: null };
  const meta = { origin: row.origin, maturity: row.maturity, contract_version: row.contract_version };
  if (row.value === null || row.value === undefined) return { ...unavailable(reasonFor(row.null_reason), { code: row.null_reason ?? null }), ...meta };
  if (row.maturity !== 'QUALIFIED') return { ...unavailable('not_qualified'), ...meta };
  if (!(row.uncertainty > 0)) return { ...unavailable('not_qualified', { missing: 'uncertainty' }), ...meta };

  const mm = row.value; const sigma = row.uncertainty;
  const review = Math.abs(mm) >= REVIEW_SIGMA * sigma;
  return {
    ...finding({
      observation: `The ground here moved ${signed(mmToIn(mm), 2)} inches (${signed(mm, 1)} mm) along the satellite's line of sight, relative to a stable reference point, give or take ${mmToIn(sigma).toFixed(2)} inches.`,
      inference: review
        ? 'At or beyond the provisional mark of three times its uncertainty: worth an exploratory look at the reference and the site. Not a safety finding.'
        : 'Within three times its uncertainty: no review mark.',
      alternatives: ALTERNATIVES,
      observedAt: row.observed_at ?? row.local_day ?? null,
      support: 'Checked and qualified by our science team.',
      nextCheck: review ? 'Ask whoever surveys the land to compare it with a ground survey and the reference point\'s history.' : null,
      provisional: true,
      source: `Science estimates, contract ${row.contract_version}`,
    }),
    ...meta,
    review,
    los_mm: mm, sigma_mm: sigma,
    los_in: Math.round(mmToIn(mm) * 1000) / 1000, sigma_in: Math.round(mmToIn(sigma) * 1000) / 1000,
  };
}
