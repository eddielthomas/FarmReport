// =============================================================================
// electrical-iq/rules.mjs: what may be said about one zone's soil moisture estimate
// from electrical readings. Pure, no database.
// -----------------------------------------------------------------------------
// The estimate is the AGEO experimenter's: volumetric water content (m³/m³) from
// temperature-normalised soil resistivity and an approved local calibration (RF2 kit:
// theta = intercept + slope × ln(rho25), only inside the calibration's range). This app
// fits no model (decision D1): it shows the delivered estimate and its calibration range,
// nothing more, and only once the experimenter has marked it QUALIFIED with an uncertainty.
//
// There is no review mark: the kit sets none for this view. Comparing it with a probe is
// the sensor-disagreement view's work, not this one's.
// The calibration range: contract v1 carries none, so it is null and the screen says so.
// =============================================================================

import { unavailable, finding } from '../_rf2/shared.mjs';

export const KIND = 'moisture_theta';

const FROM_CODE = {
  MOISTURE_BANDS_NOT_EXPORTED: 'no_data',
  NO_MOISTURE_SERIES_FOR_DRYDOWN: 'no_data',
  NO_VALID_OBSERVATIONS: 'no_data',
  NOT_QUALIFIED: 'not_qualified',
  OUTSIDE_CALIBRATION_DOMAIN: 'not_qualified',
  NO_CALIBRATION: 'not_qualified',
  STALE: 'stale',
};
export const reasonFor = (code) => (Object.hasOwn(FROM_CODE, code ?? '') ? FROM_CODE[code] : 'no_data');

// Volumetric fraction → inches of water in a foot of soil (12 inches × the fraction).
export const inchesPerFoot = (theta) => theta * 12;
const pct = (x) => `${(x * 100).toFixed(1)}%`;

export const CAVEAT = 'Soil moisture here is an estimate from electrical soil readings and a local calibration, '
  + 'worked out and checked by our science team, not a probe reading. It holds only inside the range the calibration '
  + 'was made over. Check it against a soil probe at the same depth before changing irrigation.';

// row: { value, uncertainty, null_reason, maturity, origin, contract_version, observed_at, local_day } or undefined
// calibration: { min, max } (m³/m³) or null when the source gave none
export function zoneView(row, calibration = null) {
  if (!row) return { ...unavailable('no_data'), origin: null, calibration: null };
  const meta = { origin: row.origin, maturity: row.maturity, contract_version: row.contract_version, calibration };
  if (row.value === null || row.value === undefined) return { ...unavailable(reasonFor(row.null_reason), { code: row.null_reason ?? null }), ...meta };
  if (row.maturity !== 'QUALIFIED') return { ...unavailable('not_qualified'), ...meta };
  if (!(row.uncertainty > 0)) return { ...unavailable('not_qualified', { missing: 'uncertainty' }), ...meta };
  const t = row.value; const u = row.uncertainty;
  // A volumetric fraction outside 0 to 1 is not a moisture; outside the calibration it is not this model's.
  if (t < 0 || t > 1) return { ...unavailable('not_qualified', { outside: 'physical_range' }), ...meta };
  if (calibration && (t < calibration.min || t > calibration.max)) return { ...unavailable('not_qualified', { outside: 'calibration' }), ...meta };

  return {
    ...finding({
      observation: `Soil moisture estimated at ${pct(t)} water by volume (about ${inchesPerFoot(t).toFixed(1)} inches of water per foot of soil), give or take ${pct(u)}.`,
      inference: 'An estimate from electrical readings and a local calibration, not a direct measurement.',
      alternatives: ['Salty or fertilised soil reading as wetter', 'Soil temperature or texture the calibration did not cover', 'Electrode spacing or drift'],
      observedAt: row.observed_at ?? row.local_day ?? null,
      support: calibration
        ? `Checked and qualified by our science team; calibrated from ${pct(calibration.min)} to ${pct(calibration.max)} water by volume.`
        : 'Checked and qualified by our science team. The calibration range was not supplied with this estimate.',
      nextCheck: 'Compare with a soil probe at the same depth before changing irrigation.',
      provisional: true,
      source: `Science estimates, contract ${row.contract_version}`,
    }),
    ...meta,
    theta: t, uncertainty_theta: u,
    inches_per_foot: Math.round(inchesPerFoot(t) * 100) / 100,
  };
}
