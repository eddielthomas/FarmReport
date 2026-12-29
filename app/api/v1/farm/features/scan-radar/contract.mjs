// =============================================================================
// features/scan-radar/contract.mjs: the DRAFT radar data contract, and the door every
// radar reading passes before it is stored.
// -----------------------------------------------------------------------------
// DRAFT: to be confirmed with the gateway owner. docs/features/scan-radar.md and
// docs/features/scan-lband.md say what each field means and what is still open.
//
// The gateway answers `GET /api/farm/signals-by-bbox` with a farm.signal.v1
// FeatureCollection. A radar feature carries, beside the usual farm.signal.v1
// properties (measurement, value, confidence, acquiredAt, sceneId, tier, source), one
// object `radar` with what this contract adds. toRow() turns one feature into a scan
// adapter row (scans/adapters.mjs), or says why it is held back.
//
// Pure: no I/O, no imports. Unit tests: tests/unit/scan-radar.test.mjs.
// =============================================================================

export const SIGNAL_SCHEMA = 'farm.signal.v1';
export const CONTRACTS = Object.freeze({ 'scan.radar': 'farm.radar.v0-draft', 'scan.lband': 'farm.lband.v0-draft' });

// What a gateway measurement becomes here. `absolute`: a value on its own scale (it needs
// a calibrated sensor); otherwise a change between this pass and a reference period.
// `range`: what the number can physically be; outside it is a fault, never a reading.
export const MEASUREMENTS = Object.freeze({
  'radar.water_fraction': Object.freeze({ scan: 'scan.radar', stored: 'radar_water_fraction', unit: 'fraction', range: [0, 1], absolute: true }),
  'radar.change_fraction': Object.freeze({ scan: 'scan.radar', stored: 'radar_change_fraction', unit: 'fraction', range: [0, 1], absolute: false }),
  'radar.backscatter_change_db': Object.freeze({ scan: 'scan.radar', stored: 'radar_backscatter_change', unit: 'dB', range: [-30, 30], absolute: false }),
  'lband.soil_moisture': Object.freeze({ scan: 'scan.lband', stored: 'lband_soil_moisture', unit: 'm3/m3', range: [0, 0.6], absolute: true, moisture: true }),
});
export const STORED = Object.freeze(Object.fromEntries(Object.values(MEASUREMENTS).map((m) => [m.stored, m])));
export const measurementsFor = (scanId) => Object.keys(MEASUREMENTS).filter((k) => MEASUREMENTS[k].scan === scanId);

// Qualification tiers, lowest first. Below T1 a reading is never shown without the
// "Not yet qualified" label (rules.mjs). Anything the gateway sends that is not one of
// these is taken as 'none'.
export const TIERS = Object.freeze(['none', 'DEV', 'T1', 'T2']);
export const tierOf = (t) => (TIERS.includes(t) ? t : 'none');
export const qualifiedTier = (t) => t === 'T1' || t === 'T2';

// NISAR's absolute values before this day are invalid (a calibration fix, science
// coordinator 2026-12-29). A change measured against a reference period that starts
// before it is built on those values, so it is held back too.
export const NISAR_VALID_FROM = '2026-12-29';
export const isNisar = (mission) => /nisar/i.test(String(mission ?? ''));

// Soil moisture from one radar date is NOT supported at 40 m or finer (science
// coordinator). 100 m is the draft minimum unless the reading states its own minimum
// (`minScaleM`); a stated minimum of 40 m or less is not believed and 100 m is used.
export const SINGLE_DATE_FLOOR_M = 40;
export const DEFAULT_MOISTURE_SCALE_M = 100;
export const minMoistureScale = (stated) =>
  (Number.isFinite(stated) && stated > SINGLE_DATE_FLOOR_M ? stated : DEFAULT_MOISTURE_SCALE_M);

// Less than this share of the zone seen on a pass is not a reading of the zone.
// A starting point, not measured.
export const MIN_COVERAGE = 0.5;

export const ORIGINS = Object.freeze(['observed', 'public_reference', 'simulated']);

// Why a feature was held back. Stable codes; the log and the run summary count them.
export const WITHHELD = Object.freeze({
  malformed: 'The answer did not have the shape the contract describes.',
  unknown_contract: 'The reading names a contract version we do not read.',
  not_observed: 'Simulated or reference values are never stored for a customer farm.',
  no_value: 'No value. Missing is not zero, so nothing is stored.',
  impossible_value: 'The value is outside what this measurement can be.',
  no_uncertainty: 'No uncertainty was given, so the reading cannot be shown honestly.',
  no_date: 'No usable acquisition time.',
  nisar_before_fix: 'NISAR values from before its calibration fix are invalid.',
  finer_than_supported: 'Soil moisture at this scale is not supported.',
  partial_cover: 'Too little of the zone was seen on this pass.',
});

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 120) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const ymd = (iso) => new Date(iso).toISOString().slice(0, 10);
const validTime = (v) => typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v));

// One farm.signal.v1 feature → an adapter row for `zoneId`, or null when it is not a
// measurement of this scan (the gateway may send other signals for the same bbox).
//   { type: 'reading', … }            stored by the engine
//   { type: 'withheld', reason, … }   counted, never stored
export function toRow(feature, { scanId, zoneId }) {
  const p = isObj(feature) && isObj(feature.properties) ? feature.properties : null;
  if (!p) return { type: 'withheld', zone_id: zoneId, date: null, reason: 'malformed' };
  const name = typeof p.measurement === 'string' ? p.measurement : null;
  const m = name && Object.hasOwn(MEASUREMENTS, name) ? MEASUREMENTS[name] : null;
  if (!m || m.scan !== scanId) return null;
  const at = validTime(p.acquiredAt) ? new Date(p.acquiredAt).toISOString() : null;
  const date = at ? ymd(at) : null;
  const held = (reason) => ({ type: 'withheld', zone_id: zoneId, date, reason });
  const r = isObj(p.radar) ? p.radar : null;
  if (!r) return held('malformed');
  if (r.contract !== CONTRACTS[scanId]) return held('unknown_contract');
  if (r.origin !== 'observed') return held('not_observed');
  if (!at) return held('no_date');
  const value = num(p.value);
  if (value === null) return held('no_value');
  if (!(value >= m.range[0] && value <= m.range[1])) return held('impossible_value');
  if (r.unit != null && r.unit !== m.unit) return held('malformed');
  const sigma = num(r.sigma);
  if (sigma === null || !(sigma > 0)) return held('no_uncertainty');

  const mission = str(r.mission, 60);
  const ref = isObj(r.reference) ? r.reference : null;
  const refFrom = ref && validTime(ref.from) ? ymd(ref.from) : null;
  const refTo = ref && validTime(ref.to) ? ymd(ref.to) : null;
  if (!m.absolute && !refFrom) return held('malformed');   // a change needs what it is a change from
  if (isNisar(mission) && (date < NISAR_VALID_FROM || (refFrom && refFrom < NISAR_VALID_FROM))) return held('nisar_before_fix');

  const scale = num(r.scaleM);
  const minScale = m.moisture ? minMoistureScale(num(r.minScaleM)) : null;
  if (m.moisture && !(scale !== null && scale >= minScale)) return held('finer_than_supported');
  const coverage = num(r.coverage);
  if (coverage !== null && !(coverage >= 0 && coverage <= 1)) return held('malformed');
  if (coverage !== null && coverage < MIN_COVERAGE) return held('partial_cover');

  const pass = r.pass === 'ascending' || r.pass === 'descending' ? r.pass : null;
  const looks = num(r.looks);
  return {
    type: 'reading', zone_id: zoneId, date, acquired_at: at,
    scene_id: str(p.sceneId, 200), clear_fraction: null,   // radar sees through cloud: no cloud share
    provider: str(r.provider, 60), collection: str(r.collection, 60),
    values: [{
      measurement: m.stored, value, unit: m.unit,
      detail: {
        sigma, tier: tierOf(p.tier), contract: r.contract, origin: 'observed', absolute: m.absolute,
        mission, sensor: str(r.sensor, 60), band: str(r.band, 4), polarisation: str(r.polarisation, 20),
        pass, relative_orbit: Number.isSafeInteger(r.relativeOrbit) ? r.relativeOrbit : null,
        native_m: num(r.nativeResolutionM), scale_m: scale, min_scale_m: minScale,
        looks: looks !== null && looks > 0 ? looks : null, coverage,
        reference_from: refFrom, reference_to: refTo,
      },
    }],
  };
}

// Several readings of one zone, day and measurement: the one with the most looks is
// kept, then the smaller uncertainty, then the lower scene id. → true when `a` wins.
export function better(a, b) {
  const la = a.values[0].detail.looks ?? -1; const lb = b.values[0].detail.looks ?? -1;   // unknown looks lose
  const da = a.values[0].detail; const db = b.values[0].detail;
  if (la !== lb) return la > lb;
  if (da.sigma !== db.sigma) return da.sigma < db.sigma;
  return String(a.scene_id ?? '') < String(b.scene_id ?? '');
}
