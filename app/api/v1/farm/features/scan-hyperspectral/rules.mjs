// =============================================================================
// scan-hyperspectral/rules.mjs: what may be said about one zone's leaf and soil chemistry
// hints, from the gateway-fed scan.hyperspectral readings. Pure, no database.
// -----------------------------------------------------------------------------
// Every answer is a PROMPT TO TEST. It is never a soil or tissue result: no number, no
// unit and no amount leaves the server, only "may be higher / lower than the rest of your
// farm, or no clear difference", and every one says to confirm with a lab test. Below
// qualification tier T1 even the hint is withheld and the zone says "Not yet qualified"
// (_sat/contract.mjs enforceTier).
// =============================================================================

import { unavailable } from '../_rf2/shared.mjs';
import { PRODUCTS, NOT_QUALIFIED, enforceTier, tierWords, ageDays, sensorName } from '../_sat/contract.mjs';

export const SCAN = 'scan.hyperspectral';
export const MEASUREMENTS = Object.keys(PRODUCTS[SCAN].measurements);

// Provisional, our choice: one standard deviation of the gateway's own index from the
// rest of the farm, and the difference must be larger than its uncertainty. Not tested.
export const HINT_Z = 1;

export const NAMES = Object.freeze({
  leaf_nitrogen_hint: 'Leaf nitrogen',
  soil_clay_hint: 'Clay minerals in the soil surface',
  soil_carbonate_hint: 'Lime (carbonate) in the soil surface',
  soil_iron_oxide_hint: 'Iron oxides in the soil surface',
});
export const TESTS = Object.freeze({
  leaf: 'Confirm with a leaf-tissue test from a lab before acting on it.',
  soil: 'Confirm with a lab soil test before acting on it.',
});

export const CAVEAT = 'These are hints from satellite images that split light into many colours, worked out by our science team. '
  + 'They are a prompt to test, not a soil or tissue result: they give no amount, and they compare each zone only with the rest of your farm. '
  + 'Bare soil, crop residue, moisture and the crop itself all change what the satellite sees. Always confirm with a lab test before acting.';

// → 'higher' | 'lower' | 'no_clear_difference'
export function hintOf(z, u) {
  if (z >= HINT_Z && z - u > 0) return 'higher';
  if (z <= -HINT_Z && z + u < 0) return 'lower';
  return 'no_clear_difference';
}
const HINT_WORDS = {
  higher: 'may be higher than the rest of your farm',
  lower: 'may be lower than the rest of your farm',
  no_clear_difference: 'shows no clear difference from the rest of your farm. That is not an all-clear: only a lab test can say',
};

// One stored reading → a hint and its words, never the number.
export function itemView(row, now = Date.now()) {
  const spec = PRODUCTS[SCAN].measurements[row.measurement];
  if (!spec) return null;
  const d = row.props ?? {};
  const hint = hintOf(row.value, d.uncertainty);
  const item = {
    measurement: row.measurement, title: NAMES[row.measurement], qualification: d.qualification ?? 'UNQUALIFIED',
    support: tierWords(d.qualification), kind: 'prompt_to_test', test: TESTS[spec.test],
    observedAt: row.acquired_at ? new Date(row.acquired_at).toISOString() : null, ageDays: ageDays(row.acquired_at, now),
    sensor: sensorName(d.sensor), resolution_m: d.native_resolution_m ?? null, origin: d.origin ?? null,
    hint, words: `${NAMES[row.measurement]} ${HINT_WORDS[hint]}.`,
  };
  return enforceTier(item);
}

export function zoneView(zone, byMeasurement, now = Date.now()) {
  if (!byMeasurement || byMeasurement.size === 0) return { zone_id: zone.id, zone_name: zone.name, ...unavailable('no_data'), items: [] };
  const items = MEASUREMENTS.map((m) => byMeasurement.get(m)).filter(Boolean).map((r) => itemView(r, now)).filter(Boolean);
  const shown = items.filter((i) => i.state !== 'not_qualified');
  return {
    zone_id: zone.id, zone_name: zone.name,
    state: shown.length ? 'shown' : 'not_qualified',
    ...(shown.length ? {} : { label: NOT_QUALIFIED.label, note: NOT_QUALIFIED.note }),
    items,
  };
}
