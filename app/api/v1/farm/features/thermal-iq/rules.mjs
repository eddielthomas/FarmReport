// =============================================================================
// thermal-iq/rules.mjs: what may be said about one zone's heat contrast. Pure, no database.
// -----------------------------------------------------------------------------
// The number is the AGEO experimenter's: a zone's surface temperature minus that of
// matched neighbours on the same satellite pass, in kelvin. This app fits nothing and
// processes no image (decision D1). It shows a number only when the experimenter has
// marked it QUALIFIED and given its uncertainty; anything else is "not available", with
// the reason.
//
// REVIEW_K is the RF2 kit's review mark (farm.py: heat >= 2 → "Inspect warm area"; board
// table: "review at +2 K"). It is a PROVISIONAL TRIAGE SETTING, not a validated threshold:
// it says "worth a look", never what is wrong. No leak, stress, yield or cause is claimed.
// =============================================================================

import { unavailable, finding } from '../_rf2/shared.mjs';

export const KIND = 'thermal_contrast_k';
export const REVIEW_K = 2;   // provisional triage setting (RF2 kit), not validated

// The experimenter's reason codes → the platform's stable reasons. Unknown codes are no_data.
const FROM_CODE = {
  NO_VALIDATED_SATELLITE_THERMAL_AT_ZONE_SCALE: 'not_qualified',
  NOT_QUALIFIED: 'not_qualified',
  NO_COMPARISON_GROUP: 'no_reference',
  NO_MATCHED_PEER: 'no_reference',
  NO_VALID_OBSERVATIONS: 'no_data',
  STALE: 'stale',
};
export const reasonFor = (code) => (Object.hasOwn(FROM_CODE, code ?? '') ? FROM_CODE[code] : 'no_data');

export const kToF = (k) => k * 1.8;   // a temperature difference: 1 K = 1.8 °F
const r1 = (x) => Math.round(x * 10) / 10;
const signed = (x) => (x > 0 ? `+${x.toFixed(1)}` : x.toFixed(1));

export const ALTERNATIVES = Object.freeze([
  'Bare or drier soil showing through the crop',
  'A thinner canopy or a different crop stage',
  'Wind, sun angle or the time of the satellite pass',
  'Roads, buildings or water at the zone edge',
]);

export const CAVEAT = 'Heat contrast is worked out and checked by our science team from satellite thermal images, '
  + 'not by this page. A warmer zone is a reason to walk it, not a diagnosis: it does not say there is a leak, '
  + 'stress or any loss. The +2 K (3.6 °F) review mark is a provisional starting point, not a tested threshold.';

// row: { value, uncertainty, null_reason, maturity, origin, contract_version, observed_at, local_day } or undefined
// → what the zone shows: a finding or unavailable, plus the numbers behind it (null when missing).
export function zoneView(row) {
  if (!row) return { ...unavailable('no_data'), origin: null };
  const meta = { origin: row.origin, maturity: row.maturity, contract_version: row.contract_version };
  if (row.value === null || row.value === undefined) return { ...unavailable(reasonFor(row.null_reason), { code: row.null_reason ?? null }), ...meta };
  if (row.maturity !== 'QUALIFIED') return { ...unavailable('not_qualified'), ...meta };
  if (!(row.uncertainty > 0)) return { ...unavailable('not_qualified', { missing: 'uncertainty' }), ...meta };

  const k = row.value; const u = row.uncertainty;
  const review = k >= REVIEW_K;
  const f = kToF(k); const uf = kToF(u);
  const warmer = k > 0 ? 'warmer' : k < 0 ? 'cooler' : 'no warmer';
  return {
    ...finding({
      observation: `This zone read ${signed(f)} °F (${signed(k)} K) ${k === 0 ? 'against' : `${warmer} than`} matched neighbours on the same satellite pass, give or take ${uf.toFixed(1)} °F.`,
      inference: review
        ? `At or above the provisional +2 K (3.6 °F) review mark${k - u < REVIEW_K ? ', though within its uncertainty of it' : ''}: worth a walk to look.`
        : 'Below the provisional review mark.',
      alternatives: ALTERNATIVES,
      observedAt: row.observed_at ?? row.local_day ?? null,
      support: 'Checked and qualified by our science team.',
      nextCheck: review ? 'Walk the zone and compare it with its neighbours: canopy, soil surface and any wet or dry patches.' : null,
      provisional: true,
      source: `Science estimates, contract ${row.contract_version}`,
    }),
    ...meta,
    review,
    contrast_k: k, uncertainty_k: u, contrast_f: r1(f), uncertainty_f: r1(uf),
  };
}
