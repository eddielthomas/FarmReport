// =============================================================================
// pivot-coverage/contract.mjs: what may come in. Pure, no database.
// -----------------------------------------------------------------------------
// 1. cleanLayout(body): a pivot as a manager describes it on the farm page.
// 2. checkPass(doc):    one satellite pass of per-pixel heat residuals from the AGEO
//                       experimenter, document "pivot_thermal_residuals" version 1.
//
// The second is OUR PROPOSAL. The experimenter's agreed contract (zone_science v1, see
// science-estimates/contract.mjs) holds one heat figure per zone and no pixels or passes,
// so it cannot place anything under a pivot. Until the experimenter agrees to this shape,
// and the owner says yes, ACCEPTS_QUALIFIED stays false: a document that calls itself
// QUALIFIED is refused, so nothing imported here can reach a customer's screen. Development
// documents (DEVELOPMENT_UNVALIDATED, RESEARCH_PREVIEW) are kept for staff to look at.
// This file computes nothing, fills no gap and never turns a missing value into zero.
// =============================================================================

import { createHash } from 'node:crypto';

export const CONTRACT = 'pivot_thermal_residuals';
export const ACCEPTS_QUALIFIED = false;   // needs the experimenter's agreement and the owner's yes
export const MAX_PIXELS = 10_000;          // per pass
export const MAX_PIVOTS = 50;              // per farm
export const MATURITIES = Object.freeze(['DEVELOPMENT_UNVALIDATED', 'RESEARCH_PREVIEW', 'QUALIFIED']);
export const MASKS = Object.freeze(['track', 'row', 'shadow', 'cloud', 'edge', 'other']);

const DAY_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const VERSION_RE = /^1\.[0-9]+\.[0-9]+$/;
const CODE_RE = /^[A-Z0-9_]{1,100}$/;
const TWIN_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
// A real calendar day, written YYYY-MM-DD. (An impossible month makes an invalid date: no throw.)
export const isDay = (v) => typeof v === 'string' && DAY_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
  && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const isInstant = (v) => typeof v === 'string' && v.length <= 40 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v));
const lng = (v) => num(v) && v >= -180 && v <= 180;
const lat = (v) => num(v) && v >= -90 && v <= 90;

// ---- the pivot ------------------------------------------------------------------------
const LAYOUT_KEYS = ['name', 'twin_id', 'zone_id', 'center', 'radius_m', 'arc_from_deg', 'arc_to_deg', 'sector_deg', 'towers_m', 'rings_m', 'track_buffer_m'];
export const LIMITS = Object.freeze({
  name: 80, radius_m: [20, 1500], sector_deg: [10, 90], towers: 20, rings: 10, track_buffer_m: [0, 50],
});
const inRange = (v, [lo, hi]) => num(v) && v >= lo && v <= hi;
const rising = (a, lo, hi) => Array.isArray(a) && a.every((x, i) => num(x) && x > lo && x < hi && (i === 0 || x > a[i - 1]));

// body → { value } or { error } (snake_case reason). The radius is checked against the towers
// here only when it is given; a linked studio pivot's radius is checked by the caller.
export function cleanLayout(body) {
  if (!isObj(body)) return { error: 'invalid_body' };
  for (const k of Object.keys(body)) if (!LAYOUT_KEYS.includes(k)) return { error: 'unknown_field' };
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > LIMITS.name) return { error: 'invalid_name' };
  const twin = body.twin_id ?? null;
  if (twin !== null && (typeof twin !== 'string' || !TWIN_RE.test(twin))) return { error: 'invalid_twin_id' };
  const zone = body.zone_id ?? null;
  if (zone !== null && (typeof zone !== 'string' || !UUID_RE.test(zone))) return { error: 'invalid_zone_id' };
  let center = null; let radius = null;
  if (twin === null) {
    const c = body.center;
    if (!isObj(c) || Object.keys(c).some((k) => k !== 'lng' && k !== 'lat') || !lng(c.lng) || !lat(c.lat)) return { error: 'invalid_center' };
    if (!inRange(body.radius_m, LIMITS.radius_m)) return { error: 'invalid_radius' };
    center = [c.lng, c.lat]; radius = body.radius_m;
  } else if ((body.center ?? null) !== null || (body.radius_m ?? null) !== null) {
    return { error: 'twin_or_center' };   // one source for the shape, never two
  }
  const from = body.arc_from_deg ?? null; const to = body.arc_to_deg ?? null;
  if ((from === null) !== (to === null)) return { error: 'invalid_arc' };
  if (from !== null && (!inRange(from, [0, 360]) || !inRange(to, [0, 360]) || ((to - from + 360) % 360) < 10)) return { error: 'invalid_arc' };
  const sector = body.sector_deg ?? 30;
  if (!inRange(sector, LIMITS.sector_deg)) return { error: 'invalid_sector' };
  const top = radius ?? Infinity;
  const towers = body.towers_m;
  if (!Array.isArray(towers) || towers.length < 1 || towers.length > LIMITS.towers || !rising(towers, 0, top)) return { error: 'invalid_towers' };
  const rings = body.rings_m ?? null;
  if (rings !== null && (!Array.isArray(rings) || rings.length > LIMITS.rings || !rising(rings, 0, top))) return { error: 'invalid_rings' };
  const buffer = body.track_buffer_m ?? 10;
  if (!inRange(buffer, LIMITS.track_buffer_m)) return { error: 'invalid_track_buffer' };
  return {
    value: {
      name, twin_id: twin, zone_id: zone ? zone.toLowerCase() : null, center, radius_m: radius,
      arc_from_deg: from, arc_to_deg: to, sector_deg: sector, towers_m: towers, rings_m: rings, track_buffer_m: buffer,
    },
  };
}

// Do the towers and rings fit inside this radius? (for a linked studio pivot)
export const fitsRadius = (v, radius) => v.towers_m.every((t) => t < radius) && (v.rings_m ?? []).every((t) => t < radius);

// ---- one pass of heat residuals -------------------------------------------------------
class Refused extends Error {
  constructor(error, at) { super(error); this.error = error; this.at = at; }
}
const refuse = (error, at) => { throw new Refused(error, at); };
function exactKeys(o, keys, at) {
  for (const k of Object.keys(o)) if (!keys.includes(k)) refuse('unexpected_field', `${at}.${k}`);
  for (const k of keys) if (!Object.hasOwn(o, k)) refuse('missing_field', `${at}.${k}`);
}
const TOP = ['contract', 'version', 'generated', 'development_only', 'pass', 'maturity', 'quantity', 'pixels'];
const PASS = ['day', 'observed_at', 'sensor', 'pixel_m', 'pivot_bearing_deg'];
const PIXEL = ['lng', 'lat', 'residual_k', 'uncertainty_k', 'mask', 'null_reason'];

// → { ok: true } or { ok: false, error, at }
export function checkPass(doc) {
  try {
    if (!isObj(doc)) refuse('invalid_document', '$');
    exactKeys(doc, TOP, '$');
    if (doc.contract !== CONTRACT) refuse('wrong_contract', '$.contract');
    if (typeof doc.version !== 'string' || !VERSION_RE.test(doc.version)) refuse('unsupported_version', '$.version');
    if (!isDay(doc.generated)) refuse('invalid_value', '$.generated');
    if (typeof doc.development_only !== 'boolean') refuse('invalid_value', '$.development_only');
    if (!MATURITIES.includes(doc.maturity)) refuse('invalid_value', '$.maturity');
    if (doc.maturity === 'QUALIFIED' && !ACCEPTS_QUALIFIED) refuse('qualified_needs_agreement', '$.maturity');
    if (doc.maturity === 'QUALIFIED' && doc.development_only) refuse('invalid_value', '$.development_only');
    if (doc.quantity !== 'surface_temperature_residual_k') refuse('invalid_value', '$.quantity');
    const p = doc.pass;
    if (!isObj(p)) refuse('invalid_value', '$.pass');
    exactKeys(p, PASS, '$.pass');
    if (!isDay(p.day)) refuse('invalid_value', '$.pass.day');
    // The farm's day and the UTC day of the pass can differ by one, never more.
    if (p.observed_at !== null && !(isInstant(p.observed_at)
      && Math.abs(Date.parse(p.observed_at) - Date.parse(`${p.day}T12:00:00Z`)) <= 36 * 3_600_000)) refuse('invalid_value', '$.pass.observed_at');
    if (p.sensor !== null && !(typeof p.sensor === 'string' && p.sensor.length >= 1 && p.sensor.length <= 80)) refuse('invalid_value', '$.pass.sensor');
    if (!inRange(p.pixel_m, [1, 1000])) refuse('invalid_value', '$.pass.pixel_m');
    if (p.pivot_bearing_deg !== null && !(num(p.pivot_bearing_deg) && p.pivot_bearing_deg >= 0 && p.pivot_bearing_deg < 360)) refuse('invalid_value', '$.pass.pivot_bearing_deg');
    if (!Array.isArray(doc.pixels) || doc.pixels.length < 1) refuse('invalid_value', '$.pixels');
    if (doc.pixels.length > MAX_PIXELS) refuse('too_many_pixels', '$.pixels');
    doc.pixels.forEach((x, i) => {
      const at = `$.pixels[${i}]`;
      if (!isObj(x)) refuse('invalid_value', at);
      exactKeys(x, PIXEL, at);
      if (!lng(x.lng)) refuse('invalid_value', `${at}.lng`);
      if (!lat(x.lat)) refuse('invalid_value', `${at}.lat`);
      if (x.residual_k !== null && !(num(x.residual_k) && Math.abs(x.residual_k) <= 50)) refuse('invalid_value', `${at}.residual_k`);
      if (x.uncertainty_k !== null && !(num(x.uncertainty_k) && x.uncertainty_k > 0 && x.uncertainty_k <= 50)) refuse('invalid_value', `${at}.uncertainty_k`);
      if (x.mask !== null && !MASKS.includes(x.mask)) refuse('invalid_value', `${at}.mask`);
      if (x.null_reason !== null && !(typeof x.null_reason === 'string' && CODE_RE.test(x.null_reason))) refuse('invalid_value', `${at}.null_reason`);
      // Every missing value carries a reason, and only a missing value does.
      if ((x.residual_k === null) !== (x.null_reason !== null)) refuse('missing_null_reason', `${at}.null_reason`);
    });
    return { ok: true };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.error, at: e.at };
    throw e;
  }
}

// The same JSON, keys in a fixed order, so the digest does not depend on spacing or key order.
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export const digestOf = (doc) => createHash('sha256').update(canonical(doc), 'utf8').digest('hex');
