// =============================================================================
// science-estimates/contract.mjs: the AGEO experimenter's "zone_science" document,
// version 1, checked field by field, and turned into farm.science_estimate rows.
// -----------------------------------------------------------------------------
// The rules follow the experimenter's schema (zone_science_v1.schema.json, read-only,
// urn:reportfarm:contract:zone_science:v1). No library: no new packages are allowed,
// and the schema is small enough to check by hand, exactly.
//
// Decision D1: the experimenter works out and qualifies these numbers. This file only
// checks the shape and copies values across. It computes nothing, fills no gap and
// never turns a missing value into zero.
//
// What v1 can carry, and what it cannot:
//   thermal_contrast_k  → kind 'thermal_contrast_k' (kelvin, same-pass contrast)
//   moisture_indicator  → kind 'moisture_theta'. v1 does not state its unit; it is stored
//                         as given and is only ever shown as a volumetric fraction once
//                         the experimenter marks it QUALIFIED (never in v1, see below).
//   ground movement     → v1 has no field for it. Kind 'los_mm' rows cannot come from v1.
// v1's validation_status can only be DEVELOPMENT_UNVALIDATED (or null), so every row from
// v1 is stored as maturity 'DEVELOPMENT_UNVALIDATED' and is shown as "not yet checked
// well enough". v1's measurement_uncertainty is the vegetation index's spread over the
// season (TEMPORAL_SPREAD_NOT_SENSOR_ERROR), not the error of these values, so the
// uncertainty column stays null.
// =============================================================================

import { createHash } from 'node:crypto';

export const CONTRACT = 'zone_science';
export const MAX_ZONES = 1000;
const MAX_TEXT = 4000;
const MAX_LIST = 100;
const MAX_CODES = 200;

const DAY_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const VERSION_RE = /^1\.[0-9]+\.[0-9]+$/;
const LABEL_RE = /^Zone [0-9]{2}$/;
const CODE_RE = /^[A-Z0-9_]+$/;

const TOP_REQUIRED = ['contract', 'version', 'generated', 'development_only', 'reason_codes', 'zones'];
export const ZONE_FIELDS = [
  'zone_id', 'area_ha', 'observation_period', 'sensor_sources', 'valid_observations', 'surface_class',
  'thermal_contrast_k', 'moisture_indicator', 'drydown_days', 'persistence_score', 'spatial_support_m',
  'measurement_uncertainty', 'observability_status', 'validation_status', 'alternative_explanations',
  'recommended_inspection', 'evidence_references', 'null_reasons', 'notes',
];
// Which document field fills which kind of estimate. Nothing else is imported.
export const KINDS = Object.freeze([
  ['thermal_contrast_k', 'thermal_contrast_k'],
  ['moisture_indicator', 'moisture_theta'],
]);

class Refused extends Error {
  constructor(error, at) { super(error); this.error = error; this.at = at; }
}
const refuse = (error, at) => { throw new Refused(error, at); };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => Number.isInteger(v);
const isText = (v) => typeof v === 'string' && v.length <= MAX_TEXT;
// A real calendar day, written YYYY-MM-DD.
export const isDay = (v) => typeof v === 'string' && DAY_RE.test(v)
  && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

function exactKeys(o, keys, at) {
  for (const k of Object.keys(o)) if (!keys.includes(k)) refuse('unexpected_field', `${at}.${k}`);
  for (const k of keys) if (!Object.hasOwn(o, k)) refuse('missing_field', `${at}.${k}`);
}
const textList = (v, at) => {
  if (!Array.isArray(v) || v.length > MAX_LIST) refuse('invalid_value', at);
  v.forEach((s, i) => { if (!isText(s)) refuse('invalid_value', `${at}[${i}]`); });
};
const numOrNull = (v, at, min = -Infinity) => { if (v !== null && !(isNum(v) && v >= min)) refuse('invalid_value', at); };

function zone(z, at) {
  if (!isObj(z)) refuse('invalid_value', at);
  exactKeys(z, ZONE_FIELDS, at);
  if (typeof z.zone_id !== 'string' || !LABEL_RE.test(z.zone_id)) refuse('invalid_value', `${at}.zone_id`);
  numOrNull(z.area_ha, `${at}.area_ha`, 0);
  if (z.observation_period !== null) {
    const p = z.observation_period;
    if (!isObj(p)) refuse('invalid_value', `${at}.observation_period`);
    exactKeys(p, ['from', 'to'], `${at}.observation_period`);
    if (!isDay(p.from)) refuse('invalid_value', `${at}.observation_period.from`);
    if (!isDay(p.to)) refuse('invalid_value', `${at}.observation_period.to`);
  }
  if (z.sensor_sources !== null) textList(z.sensor_sources, `${at}.sensor_sources`);
  if (z.valid_observations !== null && !(isInt(z.valid_observations) && z.valid_observations >= 0)) refuse('invalid_value', `${at}.valid_observations`);
  if (z.surface_class !== null && !isText(z.surface_class)) refuse('invalid_value', `${at}.surface_class`);
  numOrNull(z.thermal_contrast_k, `${at}.thermal_contrast_k`);
  numOrNull(z.moisture_indicator, `${at}.moisture_indicator`);
  numOrNull(z.drydown_days, `${at}.drydown_days`, 0);
  if (z.persistence_score !== null) {
    const p = z.persistence_score; const a = `${at}.persistence_score`;
    if (!isObj(p)) refuse('invalid_value', a);
    exactKeys(p, ['hits', 'dates', 'fraction', 'kit_flag', 'maturity'], a);
    if (!(isInt(p.hits) && p.hits >= 0)) refuse('invalid_value', `${a}.hits`);
    if (!(isInt(p.dates) && p.dates >= 1)) refuse('invalid_value', `${a}.dates`);
    if (!(isNum(p.fraction) && p.fraction >= 0 && p.fraction <= 1)) refuse('invalid_value', `${a}.fraction`);
    if (!['flag', 'below'].includes(p.kit_flag)) refuse('invalid_value', `${a}.kit_flag`);
    if (p.maturity !== 'RESEARCH_PREVIEW') refuse('invalid_value', `${a}.maturity`);
  }
  if (z.spatial_support_m !== null) {
    const s = z.spatial_support_m; const a = `${at}.spatial_support_m`;
    if (!isObj(s)) refuse('invalid_value', a);
    exactKeys(s, ['native_pixel_m', 'aggregation', 'equivalent_square_side_m'], a);
    if (!isNum(s.native_pixel_m)) refuse('invalid_value', `${a}.native_pixel_m`);
    if (!isText(s.aggregation)) refuse('invalid_value', `${a}.aggregation`);
    if (!(isNum(s.equivalent_square_side_m) && s.equivalent_square_side_m >= 0)) refuse('invalid_value', `${a}.equivalent_square_side_m`);
  }
  if (z.measurement_uncertainty !== null) {
    const u = z.measurement_uncertainty; const a = `${at}.measurement_uncertainty`;
    if (!isObj(u)) refuse('invalid_value', a);
    exactKeys(u, ['kind', 'quantity', 'sd', 'iqr', 'n'], a);
    if (u.kind !== 'TEMPORAL_SPREAD_NOT_SENSOR_ERROR') refuse('invalid_value', `${a}.kind`);
    if (!isText(u.quantity)) refuse('invalid_value', `${a}.quantity`);
    numOrNull(u.sd, `${a}.sd`);
    numOrNull(u.iqr, `${a}.iqr`);
    if (!(isInt(u.n) && u.n >= 1)) refuse('invalid_value', `${a}.n`);
  }
  if (![null, 'SUPPORTED_MEASUREMENT', 'RESEARCH_PREVIEW', 'INSUFFICIENT_DATA', 'NOT_AVAILABLE'].includes(z.observability_status)) refuse('invalid_value', `${at}.observability_status`);
  if (![null, 'DEVELOPMENT_UNVALIDATED'].includes(z.validation_status)) refuse('invalid_value', `${at}.validation_status`);
  if (z.alternative_explanations !== null) textList(z.alternative_explanations, `${at}.alternative_explanations`);
  if (z.recommended_inspection !== null && !isText(z.recommended_inspection)) refuse('invalid_value', `${at}.recommended_inspection`);
  if (z.evidence_references !== null) textList(z.evidence_references, `${at}.evidence_references`);
  if (!isObj(z.null_reasons)) refuse('invalid_value', `${at}.null_reasons`);
  for (const [k, code] of Object.entries(z.null_reasons)) {
    if (!ZONE_FIELDS.includes(k) || k === 'zone_id' || k === 'null_reasons') refuse('unexpected_field', `${at}.null_reasons.${k}`);
    if (typeof code !== 'string' || code.length > 100 || !CODE_RE.test(code)) refuse('invalid_value', `${at}.null_reasons.${k}`);
  }
  if (z.notes !== null && !isText(z.notes)) refuse('invalid_value', `${at}.notes`);
  // The schema's own rule: every null field carries a reason code.
  for (const k of ZONE_FIELDS) {
    if (k === 'zone_id' || k === 'null_reasons') continue;
    if (z[k] === null && !Object.hasOwn(z.null_reasons, k)) refuse('missing_null_reason', `${at}.null_reasons.${k}`);
  }
}

// → { ok: true } or { ok: false, error, at }. `at` names the field that was refused.
export function check(doc) {
  try {
    if (!isObj(doc)) refuse('invalid_document', '$');
    exactKeys(doc, TOP_REQUIRED, '$');
    if (doc.contract !== CONTRACT) refuse('wrong_contract', '$.contract');
    if (typeof doc.version !== 'string' || !VERSION_RE.test(doc.version)) refuse('unsupported_version', '$.version');
    if (!isDay(doc.generated)) refuse('invalid_value', '$.generated');
    if (doc.development_only !== true) refuse('invalid_value', '$.development_only');
    if (!isObj(doc.reason_codes) || Object.keys(doc.reason_codes).length > MAX_CODES) refuse('invalid_value', '$.reason_codes');
    for (const [k, v] of Object.entries(doc.reason_codes)) if (!isText(v) || k.length > 100) refuse('invalid_value', `$.reason_codes.${k}`);
    if (!Array.isArray(doc.zones)) refuse('invalid_value', '$.zones');
    if (doc.zones.length > MAX_ZONES) refuse('too_many_zones', '$.zones');
    const seen = new Set();
    doc.zones.forEach((z, i) => {
      zone(z, `$.zones[${i}]`);
      if (seen.has(z.zone_id)) refuse('duplicate_zone', `$.zones[${i}].zone_id`);
      seen.add(z.zone_id);
    });
    return { ok: true };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.error, at: e.at };
    throw e;
  }
}

// The operator's mapping, label → this farm's zone id. Every label in the document must
// be mapped, nothing else may be, and no zone may take two labels.
// → { ok: true, map: Map } or { ok: false, error, at }
export function checkMap(doc, zoneMap, uuidRe) {
  if (!isObj(zoneMap)) return { ok: false, error: 'invalid_zone_map', at: 'zone_map' };
  const labels = new Set(doc.zones.map((z) => z.zone_id));
  const map = new Map(); const used = new Set();
  for (const [label, id] of Object.entries(zoneMap)) {
    if (!labels.has(label)) return { ok: false, error: 'unknown_label', at: `zone_map.${label}` };
    if (typeof id !== 'string' || !uuidRe.test(id)) return { ok: false, error: 'invalid_zone_id', at: `zone_map.${label}` };
    const zid = id.toLowerCase();
    if (used.has(zid)) return { ok: false, error: 'zone_mapped_twice', at: `zone_map.${label}` };
    used.add(zid); map.set(label, zid);
  }
  for (const label of labels) if (!map.has(label)) return { ok: false, error: 'unmapped_zone', at: `zone_map.${label}` };
  return { ok: true, map };
}

// The same JSON, keys in a fixed order, so the digest does not depend on spacing or key order.
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const digestOf = (doc) => createHash('sha256').update(canonical(doc), 'utf8').digest('hex');

// v1 can only say DEVELOPMENT_UNVALIDATED (or nothing, which is no better). A later
// contract version that can say QUALIFIED needs this importer changed and the owner's yes.
export const maturityOf = () => 'DEVELOPMENT_UNVALIDATED';

// → the rows to store, one per zone and kind. Missing values stay null with their reason code.
export function rowsOf(doc, map, { digest, origin }) {
  const out = [];
  for (const z of doc.zones) {
    for (const [field, kind] of KINDS) {
      const value = z[field];
      out.push({
        zone_id: map.get(z.zone_id), kind, value,
        uncertainty: null,   // v1 carries no uncertainty for these values (see the top of this file)
        null_reason: value === null ? z.null_reasons[field] : null,
        observed_at: null,   // v1 gives no time of observation
        local_day: z.observation_period?.to ?? null,   // the end of the period the zone was observed over
        maturity: maturityOf(z), contract_version: doc.version, source_digest: digest, origin,
      });
    }
  }
  return out;
}
