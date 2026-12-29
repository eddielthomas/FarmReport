// =============================================================================
// _sat/contract.mjs: the DRAFT data contract for the gateway-fed satellite screens
// (scan.thermal, scan.hyperspectral), and the honesty rules every screen and report of
// them keeps. Pure: no database, no network. The folder starts with "_" so the feature
// loader skips it.
//
// DRAFT: to be confirmed with the gateway owner. Nothing here has been seen from a real
// gateway. docs/features/scan-thermal.md and scan-hyperspectral.md describe it in words.
//
// The rules (each has a test in tests/unit/sat-contract.test.mjs):
//   1. Nothing below qualification tier T1 is shown as a number. It shows only with the
//      "Not yet qualified" wording, and its value is null.
//   2. A chemistry value is never a measurement: a hyperspectral answer is a hint, a
//      prompt to test, and its number never leaves the server.
//   3. Nothing starts, stops or changes irrigation. Only whitelisted fields are kept from
//      a gateway answer, so an action, command or schedule the gateway sends is dropped.
//   4. Missing is not zero: a reading without a value, a unit or an uncertainty is
//      withheld, never stored as 0. Simulated readings are never stored at all.
// =============================================================================

import { REASONS } from '../_rf2/shared.mjs';

// --- the products -------------------------------------------------------------------
// One entry per measurement: the unit the gateway must send (anything else is withheld),
// and the range a real reading can take (outside it is a fault, never a reading).
export const PRODUCTS = Object.freeze({
  'scan.thermal': Object.freeze({
    product: 'thermal',
    contract: 'farm.sat-thermal.v0-draft',
    measurements: Object.freeze({
      // Actual evapotranspiration: the water the crop and soil gave off that day.
      et_actual: { unit: 'mm/d', min: 0, max: 20 },
      // 1 - actual/potential ET: 0 = using all the water it could, 1 = none.
      water_stress_index: { unit: 'index', min: 0, max: 1 },
      // Zone surface temperature minus matched reference land on the same pass.
      heat_contrast: { unit: 'K', min: -30, max: 30 },
    }),
  }),
  'scan.hyperspectral': Object.freeze({
    product: 'hyperspectral',
    contract: 'farm.sat-chemistry.v0-draft',
    measurements: Object.freeze({
      // How far the zone stands from the farm's other land, in standard deviations of
      // the gateway's own index. Relative only: never a concentration.
      leaf_nitrogen_hint: { unit: 'relative_z', min: -6, max: 6, test: 'leaf' },
      soil_clay_hint: { unit: 'relative_z', min: -6, max: 6, test: 'soil' },
      soil_carbonate_hint: { unit: 'relative_z', min: -6, max: 6, test: 'soil' },
      soil_iron_oxide_hint: { unit: 'relative_z', min: -6, max: 6, test: 'soil' },
    }),
  }),
});

// Units that would make a chemistry number read as a lab result. Refused outright.
export const ABSOLUTE_CHEMISTRY_UNITS = Object.freeze(['%', 'percent', 'ppm', 'mg/kg', 'g/kg', 'cmol/kg', 'meq/100g', 'kg/ha', 'lb/ac']);

// --- qualification tiers -------------------------------------------------------------
// The AlphaGeo qualification ladder. Not the signal's old `tier` (T1 regulatory / T2
// evidence / T3 screening): the draft asks the gateway for a separate `qualification`.
export const TIERS = Object.freeze({ UNQUALIFIED: 0, T1_L: 1, T1_F: 2, T2_COMPONENT: 3, T2_SCIENCE_CORE: 4, T2_PRODUCT: 5 });
export const tierRank = (t) => (typeof t === 'string' && Object.hasOwn(TIERS, t) ? TIERS[t] : 0);
export const atLeastT1 = (t) => tierRank(t) >= TIERS.T1_L;

// The words a reading below T1 carries, and nothing else: the certainty wording the RF2
// views already use (_rf2/shared.mjs REASONS.not_qualified).
export const NOT_QUALIFIED = Object.freeze({ label: 'Not yet qualified', note: REASONS.not_qualified });

const TIER_WORDS = {
  T1_L: 'Checked by our science team on a first set of fields.',
  T1_F: 'Checked by our science team against field measurements.',
  T2_COMPONENT: 'Checked by our science team; one part of the method has passed a full review.',
  T2_SCIENCE_CORE: 'Checked by our science team; the method has passed a full review.',
  T2_PRODUCT: 'Checked by our science team; this product has passed a full review.',
};
export const tierWords = (t) => (atLeastT1(t) ? TIER_WORDS[t] : NOT_QUALIFIED.note);

// Rule 1, applied last to everything a screen or report is about to send: an item below
// T1 keeps only its title, date and source: every number, the sentence that carries the
// number and any judgment drawn from it are replaced. Returns a new item; never throws.
export function enforceTier(item) {
  if (atLeastT1(item.qualification)) return { ...item, state: 'shown' };
  const out = { ...item, state: 'not_qualified', label: NOT_QUALIFIED.label, note: NOT_QUALIFIED.note, words: NOT_QUALIFIED.note };
  for (const k of Object.keys(out)) {
    if (typeof out[k] === 'number' && k !== 'ageDays' && k !== 'resolution_m') out[k] = null;
    if (typeof out[k] === 'boolean') out[k] = false;
  }
  delete out.hint;
  return out;
}

// --- availability -------------------------------------------------------------------
// The gateway is "connected" for these scans only when its address and token are set AND
// the server has been told which contract version the gateway really serves. Until the
// gateway owner confirms the draft, nobody sets that, so nothing is ever asked for.
export const CONTRACT_SETTING = 'ALPHAGEO_SAT_CONTRACTS';
export function gatewayStatus(scanId, env = process.env) {
  const spec = PRODUCTS[scanId];
  if (!spec) return { available: false, reason: 'unknown_scan' };
  const origin = env.ALPHAGEO_GATEWAY_ORIGIN ?? String(env.ALPHAGEO_HARVEST_BASE ?? '').replace(/\/api\/harvest\/?$/, '');
  if (!origin || !env.ALPHAGEO_HARVEST_TOKEN) return { available: false, reason: 'gateway_unconfigured' };
  const confirmed = String(env[CONTRACT_SETTING] ?? '').split(',').map((s) => s.trim());
  if (!confirmed.includes(spec.contract)) return { available: false, reason: 'contract_unconfirmed' };
  return { available: true, reason: null };
}
export const NOT_AVAILABLE_NOTE = 'Not available yet: the satellite service for this scan is not connected. Nothing has been measured, so this is not an all-clear.';

// --- the gateway's answer → scan rows ------------------------------------------------
// The draft answer (farm.signal.v1 with the fields the draft adds):
//   { schema: 'farm.signal.v1', contract, complete: true, type: 'FeatureCollection',
//     features: [{ type: 'Feature', geometry: null, properties: {
//       zoneRef, day, acquiredAt, measurement, value, unit, uncertainty, uncertaintyKind: '1sigma',
//       nativeResolutionM, pixels, minPixels, sensor, sceneId, cloudPct, qualification,
//       origin, contract } }] }
// → rows for the scan engine (scans/adapters.mjs): one 'reading' per zone and day with
// every value that passed, a 'withheld' row for each zone and day where none did.
// Throws when the answer as a whole cannot be trusted; the run then fails and costs nothing.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const finite = (x) => typeof x === 'number' && Number.isFinite(x);

export function answerProblem(answer, scanId) {
  const spec = PRODUCTS[scanId];
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return 'malformed';
  if (answer.schema !== 'farm.signal.v1') return 'wrong_schema';
  if (answer.contract !== spec.contract) return 'wrong_contract';
  if (answer.complete !== true) return 'incomplete';
  if (!Array.isArray(answer.features)) return 'malformed';
  return null;
}

// One value, checked. → { value } or { withheld: reason }.
export function checkValue(p, scanId, zone) {
  const spec = PRODUCTS[scanId];
  const m = typeof p.measurement === 'string' && Object.hasOwn(spec.measurements, p.measurement) ? spec.measurements[p.measurement] : null;
  if (!m) return { withheld: 'unknown_measurement' };
  if (p.origin === 'simulated') return { withheld: 'simulated' };
  if (p.origin !== 'observed' && p.origin !== 'public_reference') return { withheld: 'no_origin' };
  if (p.value === null || p.value === undefined) return { withheld: 'missing' };
  if (!finite(p.value)) return { withheld: 'missing' };
  const unit = String(p.unit ?? '').trim().toLowerCase();
  if (ABSOLUTE_CHEMISTRY_UNITS.includes(unit)) return { withheld: 'absolute_chemistry_refused' };
  if (p.unit !== m.unit) return { withheld: 'wrong_unit' };
  if (!(finite(p.uncertainty) && p.uncertainty > 0)) return { withheld: 'no_uncertainty' };
  if (p.value < m.min || p.value > m.max) return { withheld: 'impossible' };
  if (!(Number.isInteger(p.pixels) && Number.isInteger(p.minPixels) && p.minPixels > 0)) return { withheld: 'no_support' };
  if (p.pixels < p.minPixels) return { withheld: 'below_min_scale' };
  if (!(typeof p.sensor === 'string' && p.sensor.length > 0 && p.sensor.length <= 64)) return { withheld: 'no_sensor' };
  if (!finite(p.nativeResolutionM) || p.nativeResolutionM <= 0) return { withheld: 'no_resolution' };
  if (p.contract !== undefined && p.contract !== spec.contract) return { withheld: 'wrong_contract' };
  return {
    value: {
      measurement: p.measurement, value: p.value, unit: m.unit,
      // Whitelisted, nothing else: an action, command or schedule never gets in (rule 3).
      detail: {
        uncertainty: p.uncertainty, uncertainty_kind: '1sigma',
        qualification: Object.hasOwn(TIERS, p.qualification ?? '') ? p.qualification : 'UNQUALIFIED',
        sensor: p.sensor, native_resolution_m: p.nativeResolutionM, pixels: p.pixels, min_pixels: p.minPixels,
        origin: p.origin, contract: spec.contract, zone: zone ?? null,
      },
    },
  };
}

export function toRows(answer, job, scanId) {
  const problem = answerProblem(answer, scanId);
  if (problem) throw new Error(`gateway_answer_${problem}`);
  const asked = new Set(job.zones.map((z) => z.id));
  const groups = new Map();   // zone|day → { zone_id, date, acquired_at, scene_id, cloud, values, withheld }
  for (const f of answer.features) {
    const p = f?.properties;
    if (!p || typeof p !== 'object') continue;
    if (!asked.has(p.zoneRef)) throw new Error('gateway_answer_unknown_zone');   // never stored against the wrong zone
    if (!(typeof p.day === 'string' && DAY.test(p.day))) continue;
    if (p.day < job.start || p.day > job.end) continue;
    const at = Date.parse(p.acquiredAt);
    const key = `${p.zoneRef}|${p.day}`;
    if (!groups.has(key)) groups.set(key, { zone_id: p.zoneRef, date: p.day, acquired_at: null, scene_id: null, cloud: null, values: new Map(), withheld: [] });
    const g = groups.get(key);
    const checked = Number.isFinite(at) ? checkValue(p, scanId, p.zoneRef) : { withheld: 'no_date' };
    if (checked.withheld) { g.withheld.push(checked.withheld); continue; }
    const v = checked.value;
    const before = g.values.get(v.measurement);
    // One value per measurement per zone and day: the one with the smaller uncertainty.
    if (before && before.detail.uncertainty <= v.detail.uncertainty) continue;
    g.values.set(v.measurement, v);
    if (!g.acquired_at || at > Date.parse(g.acquired_at)) {
      g.acquired_at = new Date(at).toISOString();
      g.scene_id = typeof p.sceneId === 'string' ? p.sceneId.slice(0, 128) : null;
      g.cloud = finite(p.cloudPct) && p.cloudPct >= 0 && p.cloudPct <= 100 ? p.cloudPct : null;
    }
  }
  const rows = [];
  for (const g of groups.values()) {
    if (!g.values.size) {
      rows.push({ type: 'withheld', zone_id: g.zone_id, date: g.date, reason: g.withheld[0] ?? 'missing' });
      continue;
    }
    rows.push({
      type: 'reading', zone_id: g.zone_id, date: g.date, acquired_at: g.acquired_at, scene_id: g.scene_id,
      clear_fraction: g.cloud === null ? null : 1 - g.cloud / 100,
      provider: 'AlphaGeo', collection: PRODUCTS[scanId].contract,
      values: [...g.values.values()],
    });
  }
  return rows;
}

// --- shared screen helpers -----------------------------------------------------------
// Stored rows (farm.observation joined to its props) for one scan → Map zone_id →
// Map measurement → newest row, among the origins this caller may see. Simulated is never
// stored; it is still refused here in case a row got in another way.
export function newestByZone(rows, origins) {
  const out = new Map();
  for (const r of rows) {
    const origin = r.props?.origin ?? null;
    if (origin === 'simulated' || !origins.includes(origin)) continue;
    if (!out.has(r.zone_id)) out.set(r.zone_id, new Map());
    const m = out.get(r.zone_id);
    const before = m.get(r.measurement);
    if (!before || Date.parse(r.acquired_at) > Date.parse(before.acquired_at)) m.set(r.measurement, r);
  }
  return out;
}

// Plain names for the sensors the draft expects. Anything else is shown as the gateway sent it.
const SENSOR_NAMES = Object.freeze({
  'landsat-8-tirs': 'Landsat 8 thermal', 'landsat-9-tirs2': 'Landsat 9 thermal', ecostress: 'ECOSTRESS',
  'enmap-hsi': 'EnMAP', prisma: 'PRISMA', emit: 'EMIT',
});
export const sensorName = (s) => (typeof s === 'string' && Object.hasOwn(SENSOR_NAMES, s) ? SENSOR_NAMES[s] : (s ?? null));

export const ageDays = (at, now = Date.now()) => (at ? Math.max(0, Math.floor((now - Date.parse(at)) / 86_400_000)) : null);
