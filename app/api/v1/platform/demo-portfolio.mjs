// =============================================================================
// platform/demo-portfolio.mjs: the sales demonstration portfolio, as pure rules.
// -----------------------------------------------------------------------------
// Public reference farms (real, well-known properties) loaded into seven demo accounts,
// one per plan, so every plan can be shown on recognisable land. None of them is a
// customer, and every screen, report and shared link of one says so.
//
//   demoPortfolioOn(env)    the switch: DEMO_PORTFOLIO=1 on a development server only.
//                           The start-up guard (lib/hardening.mjs) refuses it elsewhere.
//   SCENARIOS               the seven demo accounts and the plan each one gets
//   checkManifest(m, file)  a property file (demo/portfolio/<ID>.json) → { value, errors }
//   publicReference(raw)    a farm.public_reference row → what screens show, or null
//   referenceLine(...)      the one sentence every banner and email carries
//
// Nothing here connects or sends anything. Notes: docs/core/demo-portfolio.md.
// =============================================================================

import { createHash } from 'node:crypto';
import { isDevelopment } from '../lib/hardening.mjs';

// On only when asked for, and only on a development server. Outside development the
// server refuses to start with it set at all (DEV_ONLY in lib/hardening.mjs).
export const demoPortfolioOn = (env = process.env) => isDevelopment(env) && String(env.DEMO_PORTFOLIO ?? '').trim() === '1';

// plan: platform.plan_version.plan_key, stored in iam.tenant.plan (no Stripe).
// The three Pro accounts share the Pro plan; the acres say which price band they show.
export const SCENARIOS = Object.freeze({
  trial:    Object.freeze({ plan: 'trial',      name: 'Trial' }),
  basic:    Object.freeze({ plan: 'starter',    name: 'Basic' }),
  pro_160:  Object.freeze({ plan: 'growth',     name: 'Pro 160',  acres: 160 }),
  pro_640:  Object.freeze({ plan: 'growth',     name: 'Pro 640',  acres: 640 }),
  pro_2000: Object.freeze({ plan: 'growth',     name: 'Pro 2000', acres: 2000 }),
  business: Object.freeze({ plan: 'enterprise', name: 'Business' }),
  buyer:    Object.freeze({ plan: 'buyer',      name: 'Buyer' }),
});
export const SCENARIO_ORDER = Object.freeze(Object.keys(SCENARIOS));

// 'demo-buyer' is already the development seed's customer, hence the "plan" in the middle.
export const accountSlug = (scenario) => `demo-plan-${scenario.replace(/_/g, '-')}`;
export const accountName = (scenario) => `Demo: ${SCENARIOS[scenario].name}`;
// Addresses under .invalid (RFC 2606) can never be delivered, so nothing is ever sent to them.
export const demoPerson = (scenario, role) => ({
  email: `${role}@${accountSlug(scenario)}.demo-portfolio.invalid`,
  name: role === 'owner' ? 'Demo owner' : 'Demo viewer',
});

export const LABEL = 'Public reference property, not a customer';
export const ZONE_KINDS = Object.freeze(['production', 'pasture', 'woodland', 'vineyard', 'orchard', 'buildings', 'water', 'roads', 'other']);
const CONFIDENCE = new Set(['verified', 'estimated']);

// Outlines are "verified" only when every parcel is; one estimated parcel makes the
// whole outline estimated, so the banner never claims more than the weakest part.
export function outlineConfidence(parcels) {
  return parcels.length > 0 && parcels.every((p) => p.confidence === 'verified') ? 'verified' : 'estimated';
}

// Source names in the order first met, without repeats.
export const sourceNames = (items) => [...new Set(items.map((x) => String(x.source ?? '').trim()).filter(Boolean))];

const listed = (names) => {
  const shown = names.slice(0, 4);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? 'sources not recorded');
};

/** The banner sentence. Wording lives here only: screens and emails show what this gives. */
export function referenceLine({ outline_confidence, outline_sources }) {
  const conf = outline_confidence === 'verified' ? 'verified' : 'estimated';
  const names = (outline_sources ?? []).map((s) => (typeof s === 'string' ? s : s?.source)).filter(Boolean);
  return `${LABEL}. Outlines: ${conf} from ${listed([...new Set(names)])}.`;
}

/**
 * What a farm page, report or shared link shows about a public reference farm.
 * raw: { outline_confidence, outline_sources: [{source, ...}] } from farm.public_reference,
 * or null for every other farm. Holds no ids, so it is safe on a shared link.
 */
export function publicReference(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const outline_sources = [...new Set((Array.isArray(raw.outline_sources) ? raw.outline_sources : [])
    .map((s) => (typeof s === 'string' ? s : s?.source)).filter((s) => typeof s === 'string' && s.trim()))];
  const outline_confidence = raw.outline_confidence === 'verified' ? 'verified' : 'estimated';
  return { label: LABEL, line: referenceLine({ outline_confidence, outline_sources }), outline_confidence, outline_sources };
}

/**
 * SQL for a report's banner source, as jsonb {outline_confidence, outline_sources} or NULL.
 * farm: a SQL expression for the report's farm id (NULL for a report about the whole account);
 * tenant: one for its account. A farm's report uses that farm's row. A whole-account report
 * (command, attention, land, executive…) names every farm in the account, so it carries the
 * banner when the account holds any public reference farm: the sources of all of them, and
 * "verified" only when every one is. Feed the result to publicReference().
 */
export const referenceSql = (farm, tenant) => `COALESCE(
  (SELECT jsonb_build_object('outline_confidence', pr.outline_confidence, 'outline_sources', pr.outline_sources)
     FROM farm.public_reference pr WHERE pr.farm_id = ${farm} AND pr.tenant_id = ${tenant}),
  (SELECT jsonb_build_object(
            'outline_confidence', CASE WHEN bool_and(pr.outline_confidence = 'verified') THEN 'verified' ELSE 'estimated' END,
            'outline_sources', COALESCE(jsonb_agg(s.src ORDER BY pr.property_id, s.n) FILTER (WHERE s.src IS NOT NULL), '[]'::jsonb))
     FROM farm.public_reference pr
     LEFT JOIN LATERAL jsonb_array_elements(pr.outline_sources) WITH ORDINALITY AS s(src, n) ON true
    WHERE ${farm} IS NULL AND pr.tenant_id = ${tenant}
   HAVING count(*) > 0))`;

// ---- the property files ---------------------------------------------------------------
// One JSON file per property, named <ID>.json. Everything is checked; anything not
// understood is refused, so the loader never guesses.

const isStr = (v, max = 500) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_POINTS = 200_000;   // every vertex of one property, parcels and zones together

function ringProblem(ring) {
  if (!Array.isArray(ring) || ring.length < 4) return 'a ring needs at least 4 points';
  for (const pt of ring) {
    if (!Array.isArray(pt) || pt.length < 2 || !pt.slice(0, 2).every((n) => typeof n === 'number' && Number.isFinite(n))) return 'a point is not [lon, lat]';
    if (Math.abs(pt[0]) > 180 || Math.abs(pt[1]) > 90) return 'a point is outside longitude/latitude (WGS84 lon/lat expected)';
  }
  const [a, b] = [ring[0], ring.at(-1)];
  if (a[0] !== b[0] || a[1] !== b[1]) return 'a ring is not closed';
  return null;
}

// → { points, problem }
function geometryProblem(g, allowMulti) {
  if (!g || typeof g !== 'object') return { points: 0, problem: 'no geometry' };
  const polys = g.type === 'Polygon' ? [g.coordinates] : (allowMulti && g.type === 'MultiPolygon' ? g.coordinates : null);
  if (!polys) return { points: 0, problem: `geometry must be ${allowMulti ? 'a Polygon or MultiPolygon' : 'a Polygon'}` };
  if (!Array.isArray(polys) || !polys.length) return { points: 0, problem: 'geometry has no coordinates' };
  let points = 0;
  for (const poly of polys) {
    if (!Array.isArray(poly) || !poly.length) return { points, problem: 'a polygon has no rings' };
    for (const ring of poly) {
      const p = ringProblem(ring);
      if (p) return { points, problem: p };
      points += ring.length;
    }
  }
  return { points, problem: null };
}

// Required text: missing (absent or blank) and too long are told apart, so a long licence
// note is never reported as missing. The format sets no lengths; these caps only stop a
// runaway file (MAX_POINTS guards the outlines).
const TEXT_MAX = 10_000;
function needText(v, label, errors, max = TEXT_MAX) {
  if (typeof v !== 'string' || !v.trim()) { errors.push(`${label} is missing`); return; }
  if (v.length > max) errors.push(`${label} is too long (${v.length} characters; at most ${max})`);
}

function source(x, where, errors) {
  needText(x.source, `${where}: source (dataset name)`, errors);
  needText(x.source_url, `${where}: source_url`, errors);
  needText(x.licence, `${where}: licence`, errors);
  if (!CONFIDENCE.has(x.confidence)) errors.push(`${where}: confidence must be "verified" or "estimated"`);
  needText(x.why, `${where}: why (how it was identified)`, errors);
}

/**
 * @param {unknown} m   the parsed file
 * @param {string} [file]  its name, which must be <id>.json
 * @returns {{ value: object|null, errors: string[] }}
 */
export function checkManifest(m, file) {
  const errors = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { value: null, errors: ['the file is not a JSON object'] };
  const id = m.id;
  if (typeof id !== 'string' || !/^RF-\d{2,3}$/.test(id)) errors.push('id must look like RF-07');
  else if (file && file.replace(/^.*[\\/]/, '') !== `${id}.json`) errors.push(`the file must be named ${id}.json`);
  needText(m.name, 'name', errors, 200);
  if (typeof m.plan !== 'string' || !Object.hasOwn(SCENARIOS, m.plan)) errors.push(`plan must be one of ${SCENARIO_ORDER.join(', ')}`);
  if (typeof m.country !== 'string' || !/^[A-Z]{2}$/.test(m.country)) errors.push('country must be a two-letter code such as US');
  if (m.region != null && !isStr(m.region, 100)) errors.push('region must be text or null');
  if (m.published_acres != null && !isNum(m.published_acres)) errors.push('published_acres must be a number or null');
  if (m.published_source != null && !isStr(m.published_source, 1000)) errors.push('published_source must be text or null');
  if (m.public_reference !== true) errors.push('public_reference must be true');
  if (m.label !== LABEL) errors.push(`label must be exactly "${LABEL}"`);
  let points = 0;
  if (!Array.isArray(m.parcels) || m.parcels.length < 1 || m.parcels.length > 500) errors.push('parcels must list 1 to 500 parcels');
  else m.parcels.forEach((p, i) => {
    const where = `parcel ${i + 1}`;
    if (!p || typeof p !== 'object') { errors.push(`${where} is not an object`); return; }
    needText(p.name, `${where}: name`, errors, 200);
    const g = geometryProblem(p.geometry, true);
    if (g.problem) errors.push(`${where}: ${g.problem}`);
    points += g.points;
    source(p, where, errors);
    if (typeof p.retrieved !== 'string' || !DAY.test(p.retrieved)) errors.push(`${where}: retrieved must be YYYY-MM-DD`);
  });
  const zones = m.zones ?? [];
  if (!Array.isArray(zones) || zones.length > 1000) errors.push('zones must be a list of at most 1000');
  else {
    zones.forEach((z, i) => {
      const where = `zone ${i + 1}`;
      if (!z || typeof z !== 'object') { errors.push(`${where} is not an object`); return; }
      needText(z.name, `${where}: name`, errors, 200);
      if (!ZONE_KINDS.includes(z.kind)) errors.push(`${where}: kind must be one of ${ZONE_KINDS.join(', ')}`);
      if (z.crop != null && !isStr(z.crop, 300)) errors.push(`${where}: crop must be text or null`);
      // A zone is one polygon. A MultiPolygon zone becomes one zone per part (zonesOf).
      const g = geometryProblem(z.geometry, true);
      if (g.problem) errors.push(`${where}: ${g.problem}`);
      points += g.points;
      source(z, where, errors);
    });
  }
  if (points > MAX_POINTS) errors.push(`the outlines have ${points} points; at most ${MAX_POINTS}`);
  for (const k of ['mapped_acres', 'zone_acres']) if (m[k] != null && !isNum(m[k])) errors.push(`${k} must be a number or null`);
  if (m.acreage_note != null && !isStr(m.acreage_note, TEXT_MAX)) errors.push(`acreage_note must be text or null (at most ${TEXT_MAX} characters)`);
  if (m.missing != null && (!Array.isArray(m.missing) || !m.missing.every((x) => isStr(x, TEXT_MAX)))) errors.push(`missing must be a list of text (each at most ${TEXT_MAX} characters)`);
  if (m.sources_tried != null) {
    if (!Array.isArray(m.sources_tried) || !m.sources_tried.every((x) => x && typeof x === 'object' && !Array.isArray(x))) errors.push('sources_tried must be a list of {name, url, result}');
    else m.sources_tried.forEach((x, i) => needText(x.name, `sources_tried ${i + 1}: name`, errors));
  }
  if (errors.length) return { value: null, errors };
  return { value: {
    id, name: m.name.trim(), plan: m.plan, country: m.country, region: m.region ?? null,
    published_acres: m.published_acres ?? null, published_source: m.published_source ?? null,
    parcels: m.parcels.map((p) => ({ name: p.name.trim(), geometry: lonLat(p.geometry), source: p.source.trim(), source_url: p.source_url, licence: p.licence, confidence: p.confidence, why: p.why, retrieved: p.retrieved })),
    zones: zonesOf(zones),
    mapped_acres: m.mapped_acres ?? null, zone_acres: m.zone_acres ?? null, acreage_note: m.acreage_note ?? null,
    missing: m.missing ?? [], sources_tried: m.sources_tried ?? [],
  }, errors };
}

// Outlines are flat: a height given as a third number is dropped (nothing here uses it,
// and the database columns hold longitude and latitude only).
const ring2d = (ring) => ring.map((pt) => [pt[0], pt[1]]);
function lonLat(g) {
  return g.type === 'MultiPolygon'
    ? { type: 'MultiPolygon', coordinates: g.coordinates.map((poly) => poly.map(ring2d)) }
    : { type: 'Polygon', coordinates: g.coordinates.map(ring2d) };
}

// One zone per polygon, each with a name of its own, because names find a zone again when
// the file changes. A MultiPolygon zone becomes "<name> (part 1)", "(part 2)"…; a name used
// again becomes "<name> (2)", "(3)"… in the order of the file. Nothing else is changed.
function zonesOf(zones) {
  const flat = zones.flatMap((z) => {
    const one = { kind: z.kind, crop: z.crop?.trim() || null, source: z.source.trim(), source_url: z.source_url, licence: z.licence, confidence: z.confidence, why: z.why };
    const parts = z.geometry.type === 'MultiPolygon' ? z.geometry.coordinates : [z.geometry.coordinates];
    return parts.map((coordinates, k) => ({ name: parts.length > 1 ? `${z.name.trim()} (part ${k + 1})` : z.name.trim(), ...one, geometry: lonLat({ type: 'Polygon', coordinates }) }));
  });
  // Names written in the file are kept first, so a later "Building (2)" keeps its own name.
  const used = new Set(flat.map((z) => z.name)); const first = new Set(); const seen = new Map();
  for (const z of flat) {
    let name = z.name;
    if (!first.has(name)) first.add(name);
    else {
      let n = seen.get(z.name) ?? 1;
      do { n += 1; name = `${z.name} (${n})`; } while (used.has(name));
      seen.set(z.name, n);
    }
    used.add(name);
    z.name = name;
  }
  return flat.map(({ name, kind, crop, geometry, source, source_url, licence, confidence, why }) => ({ name, kind, crop, geometry, source, source_url, licence, confidence, why }));
}

// A stable fingerprint: keys sorted, so the same content always gives the same hash.
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
  : JSON.stringify(v));
export const fingerprint = (v) => createHash('sha256').update(stable(v)).digest('hex');
/** Only what draws land: a change here makes a new geometry version. */
export const geometryOf = (m) => ({ parcels: m.parcels.map((p) => ({ name: p.name, geometry: p.geometry })), zones: m.zones.map((z) => ({ name: z.name, geometry: z.geometry })) });
/** The parcels' sources, as kept with the farm and shown by publicReference(). */
export const outlineSources = (m) => m.parcels.map((p) => ({ parcel: p.name, source: p.source, source_url: p.source_url, licence: p.licence, confidence: p.confidence, why: p.why, retrieved: p.retrieved }));
