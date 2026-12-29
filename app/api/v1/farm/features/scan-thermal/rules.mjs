// =============================================================================
// scan-thermal/rules.mjs: what may be said about one zone's water use and heat, from the
// gateway-fed scan.thermal readings. Pure, no database.
// -----------------------------------------------------------------------------
// The numbers are AlphaGeo's (decision D1). A number is shown only when its qualification
// is T1 or above; below that the zone shows "Not yet qualified" and no number
// (_sat/contract.mjs enforceTier). Heat wording, the review mark and what else could
// explain a warm zone are thermal-iq's own (features/thermal-iq/rules.mjs), not repeated.
// Nothing here starts, stops or advises irrigation: water use is what the crop used, not
// what it should get.
// =============================================================================

import { REVIEW_K, ALTERNATIVES, kToF } from '../thermal-iq/rules.mjs';
import { unavailable } from '../_rf2/shared.mjs';
import { NOT_QUALIFIED, enforceTier, tierWords, ageDays, sensorName } from '../_sat/contract.mjs';

export const SCAN = 'scan.thermal';
export const MEASUREMENTS = ['et_actual', 'water_stress_index', 'heat_contrast'];
export const STALE_DAYS = 30;          // our choice: two missed Landsat cycles
export const MM_PER_INCH = 25.4;

export const CAVEAT = 'Water use and heat come from satellite thermal images worked out by our science team, not by this page. '
  + 'Water use is what the crop and soil gave off on the day of the pass, not what the field needs, and this page never starts, stops or changes watering. '
  + 'A warmer zone is a reason to walk it, not a diagnosis. The +2 K (3.6 °F) review mark is a provisional starting point, not a tested threshold.';

const r2 = (x) => Math.round(x * 100) / 100;
const r1 = (x) => Math.round(x * 10) / 10;
const signed = (x, d = 1) => (x > 0 ? `+${x.toFixed(d)}` : x.toFixed(d));

const META = (row, now) => {
  const d = row.props ?? {};
  return {
    measurement: row.measurement, qualification: d.qualification ?? 'UNQUALIFIED', support: tierWords(d.qualification),
    observedAt: row.acquired_at ? new Date(row.acquired_at).toISOString() : null, ageDays: ageDays(row.acquired_at, now),
    sensor: sensorName(d.sensor), resolution_m: d.native_resolution_m ?? null, origin: d.origin ?? null,
  };
};

// One stored reading → what may be shown of it. Below T1 → words only (enforceTier).
export function itemView(row, now = Date.now()) {
  const meta = META(row, now);
  const u = row.props?.uncertainty;
  let item;
  if (row.measurement === 'et_actual') {
    const inches = row.value / MM_PER_INCH; const ui = u / MM_PER_INCH;
    item = { ...meta, title: 'Water used', value_in_per_day: r2(inches), uncertainty_in_per_day: r2(ui), value_mm_per_day: row.value, uncertainty_mm_per_day: u,
      words: `About ${r2(inches).toFixed(2)} inches a day, give or take ${r2(ui).toFixed(2)}.` };
  } else if (row.measurement === 'water_stress_index') {
    item = { ...meta, title: 'Water shortfall', value_index: r2(row.value), uncertainty_index: r2(u),
      words: `${Math.round(row.value * 100)} out of 100, give or take ${Math.round(u * 100)}: how far the crop fell short of the water it could have used (0 means no shortfall).` };
  } else if (row.measurement === 'heat_contrast') {
    const f = kToF(row.value); const uf = kToF(u);
    const review = row.value >= REVIEW_K;
    item = { ...meta, title: 'Heat against matched land', value_k: row.value, uncertainty_k: u, value_f: r1(f), uncertainty_f: r1(uf), review,
      words: `${signed(f)} °F (${signed(row.value)} K) against matched land on the same pass, give or take ${uf.toFixed(1)} °F.`
        + (review ? ` At or above the provisional +2 K (3.6 °F) review mark${row.value - u < REVIEW_K ? ', though within its uncertainty of it' : ''}: worth a walk to look.` : '') };
  } else return null;
  if (item.ageDays !== null && item.ageDays > STALE_DAYS) item.stale = `This pass is ${item.ageDays} days old.`;
  return enforceTier(item);
}

// byMeasurement: Map measurement → newest stored row of the zone (among visible origins).
export function zoneView(zone, byMeasurement, now = Date.now()) {
  if (!byMeasurement || byMeasurement.size === 0) return { zone_id: zone.id, zone_name: zone.name, ...unavailable('no_data'), items: [] };
  const items = MEASUREMENTS.map((m) => byMeasurement.get(m)).filter(Boolean).map((r) => itemView(r, now)).filter(Boolean);
  const shown = items.filter((i) => i.state !== 'not_qualified');
  const review = shown.some((i) => i.review);
  return {
    zone_id: zone.id, zone_name: zone.name,
    state: shown.length ? 'shown' : 'not_qualified',
    ...(shown.length ? {} : { label: NOT_QUALIFIED.label, note: NOT_QUALIFIED.note }),
    review, items,
    alternatives: review ? ALTERNATIVES : [],
    nextCheck: review ? 'Walk the zone and compare it with its neighbours: canopy, soil surface and any wet or dry patches.' : null,
  };
}
