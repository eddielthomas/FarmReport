// =============================================================================
// pivot-coverage: parts under a centre pivot that read warm pass after pass, for nozzle checks.
// -----------------------------------------------------------------------------
//   GET    /farm/farms/:farmId/pivot-coverage                         every pivot: its checks, or why there are none
//   POST   /farm/farms/:farmId/pivot-coverage/pivots                  describe a pivot      (owners and managers)
//   PUT    /farm/farms/:farmId/pivot-coverage/pivots/:pivotId         change it             (owners and managers)
//   DELETE /farm/farms/:farmId/pivot-coverage/pivots/:pivotId         remove it             (owners and managers)
//   POST   /farm/farms/:farmId/pivot-coverage/pivots/:pivotId/reviews review one check     (owners and managers)
//   PUT    /farm/farms/:farmId/pivot-coverage/reviews/:reviewId/outcome  what was found    (owners and managers)
//   GET    /farm/farms/:farmId/pivot-coverage/passes                  the passes brought in (Report.Farm staff)
//   POST   /farm/farms/:farmId/pivot-coverage/passes                  bring in one pass     (Report.Farm staff)
//
// The heat figures are the AGEO experimenter's (decision D1): per pixel and pass, checked by
// them. This app places them under the pivot and counts repeats (rules.mjs). It uses the farm's
// own estimates, so it needs the farm's agreement (farm.farm_consent). A customer sees observed
// passes only; a demo account also sees labelled simulated and public-reference ones, never
// mixed with another origin on one pivot. Nothing is alerted, emailed or sent, and nothing
// controls a pivot. Every answer carries "Needs checking before use", and every check waits
// for an owner's or manager's review. Off unless FARM_RF2=1 (no route at all: 404).
// Notes: docs/features/pivot-coverage.md
// =============================================================================

import { withTenantConn, readBody, ok, created, badReq, notFound, send, recordAudit, actor, farmOf, zonesOf } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, finding, visibleOrigins, ORIGINS } from '../_rf2/shared.mjs';
import { judgePivot, RULE, NEEDS_CHECKING } from './rules.mjs';
import { cleanLayout, fitsRadius, checkPass, digestOf, isDay, CONTRACT, MAX_PIVOTS } from './contract.mjs';

const CAP = 'pivot-coverage';
const PASSES_READ = 15;     // the newest checked passes read per farm: enough for 5 within 60 days through cloud
const LIST = 50;
const SMALL = { limit: 16 * 1024 };
const BIG = { limit: 4 * 1024 * 1024 };
const DECISIONS = ['inspect', 'set_aside'];
const OUTCOMES = ['found', 'normal', 'unknown'];
const CHECK_KEY = /^(ring:[0-9]{1,3}|sector:[0-9]{1,3}|part:[0-9]{1,3}:[0-9]{1,3})$/;
const today = () => new Date().toISOString().slice(0, 10);
const frame = { finding, unavailable };
const refused = (res, error, at = null) => send(res, 400, { success: false, error, ...(at ? { at } : {}) });
const lock = (c, id) => c.query(`SELECT pg_advisory_xact_lock(hashtextextended('pivot-coverage:' || $1, 0))`, [id]);

async function body(req, res, opts) {
  try {
    const b = await readBody(req, opts);
    if (!b || typeof b !== 'object' || Array.isArray(b) || Buffer.isBuffer(b)) { badReq(res, 'invalid_body'); return undefined; }
    return b;
  } catch (e) {
    if (e?.status === 413) send(res, 413, { success: false, error: 'payload_too_large' });
    else badReq(res, 'invalid_body');
    return undefined;
  }
}

// ---- reading ------------------------------------------------------------------------
const LAYOUT = `l.id, l.name, l.twin_id, l.zone_id, l.center_lng, l.center_lat, l.radius_m, l.arc_from_deg, l.arc_to_deg,
  l.sector_deg, l.towers_m, l.rings_m, l.track_buffer_m, l.updated_at`;
// The version a review belongs to: updated_at to the microsecond, as text, compared as text.
const version = (row) => row.version;

async function layoutsOf(c, tenantId, farmId, id = null) {
  const { rows } = await c.query(
    `SELECT ${LAYOUT}, to_char(l.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS version
       FROM farm.pivot_layout l WHERE l.tenant_id = $1 AND l.farm_id = $2 AND ($3::uuid IS NULL OR l.id = $3)
      ORDER BY l.created_at, l.id LIMIT ${MAX_PIVOTS}`, [tenantId, farmId, id]);
  return rows;
}

// The Twin Studio's pivots on this farm (farm.twin, kind 'pivot'), when twin-store is there.
async function twinsOf(c, tenantId, farmId) {
  const { rows: [t] } = await c.query(`SELECT to_regclass('farm.twin') IS NOT NULL AS present`);
  if (!t?.present) return new Map();
  const { rows } = await c.query(
    `SELECT id, name, geometry FROM farm.twin WHERE tenant_id = $1 AND farm_id = $2 AND kind = 'pivot' ORDER BY name, id LIMIT 200`, [tenantId, farmId]);
  return new Map(rows.map((r) => [r.id, r]));
}
const circleOf = (twin) => {
  const g = twin?.geometry;
  return g?.type === 'circle' && Array.isArray(g.center) && g.center.every((x) => typeof x === 'number' && Number.isFinite(x))
    && typeof g.radiusM === 'number' && g.radiusM > 0 ? { center: g.center, radius_m: g.radiusM } : null;
};

// The shape the rules need, from the linked studio pivot or the entered centre and radius.
function shapeFor(row, twins) {
  const base = { arc_from_deg: row.arc_from_deg, arc_to_deg: row.arc_to_deg, sector_deg: row.sector_deg, towers_m: row.towers_m, rings_m: row.rings_m, track_buffer_m: row.track_buffer_m };
  if (row.twin_id) {
    const circle = circleOf(twins.get(row.twin_id));
    return { ...base, center: circle?.center ?? null, radius_m: circle?.radius_m ?? null };
  }
  return { ...base, center: [row.center_lng, row.center_lat], radius_m: row.radius_m };
}

// Which origin this farm's checked passes are read from: observed when there are any, and in a
// demonstration account otherwise one labelled origin. Never two origins on one pivot.
async function passesOf(c, tenantId, farmId, origins) {
  const { rows: counts } = await c.query(
    `SELECT origin, count(*) FILTER (WHERE maturity = 'QUALIFIED')::int AS checked, count(*)::int AS all
       FROM farm.pivot_thermal_pass WHERE tenant_id = $1 AND farm_id = $2 AND origin = ANY($3::text[]) GROUP BY origin`,
    [tenantId, farmId, origins]);
  const by = new Map(counts.map((r) => [r.origin, r]));
  const origin = ORIGINS.find((o) => origins.includes(o) && (by.get(o)?.checked ?? 0) > 0) ?? null;
  const unchecked = counts.reduce((n, r) => n + r.all - r.checked, 0);
  if (!origin) return { origin: null, passes: [], unchecked };
  // One pass per day: the newest import of that day.
  const { rows: passes } = await c.query(
    `SELECT * FROM (
       SELECT DISTINCT ON (pass_day) id, pass_day::text AS day, pixel_m, pivot_bearing_deg AS bearing_deg
         FROM farm.pivot_thermal_pass WHERE tenant_id = $1 AND farm_id = $2 AND origin = $3 AND maturity = 'QUALIFIED'
        ORDER BY pass_day DESC, created_at DESC, id) p
      ORDER BY day DESC LIMIT ${PASSES_READ}`, [tenantId, farmId, origin]);
  const { rows: pixels } = await c.query(
    `SELECT pass_id, lng, lat, residual_k, uncertainty_k, mask FROM farm.pivot_thermal_pixel
      WHERE tenant_id = $1 AND farm_id = $2 AND pass_id = ANY($3::uuid[])`, [tenantId, farmId, passes.map((p) => p.id)]);
  const of = new Map(passes.map((p) => [p.id, []]));
  for (const px of pixels) of.get(px.pass_id)?.push(px);
  return { origin, unchecked, passes: passes.reverse().map((p) => ({ ...p, pixels: of.get(p.id) })) };
}

const REVIEW = `r.id, r.layout_id, r.check_key, r.through_day::text AS through_day, r.decision, r.decided_at, r.outcome, r.outcome_at,
  to_char(r.layout_version AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS layout_version`;
const reviewView = (r) => r && ({ id: r.id, decision: r.decision, decided_at: r.decided_at, through_day: r.through_day, outcome: r.outcome, outcome_at: r.outcome_at });

// The newest review of each check, for this version of each pivot.
async function reviewsOf(c, tenantId, farmId) {
  const { rows } = await c.query(
    `SELECT ${REVIEW} FROM farm.pivot_coverage_review r
      WHERE r.tenant_id = $1 AND r.farm_id = $2 AND r.layout_id IS NOT NULL ORDER BY r.decided_at, r.id`, [tenantId, farmId]);
  const out = new Map();
  for (const r of rows) out.set(`${r.layout_id}|${r.layout_version}|${r.check_key}`, r);
  return out;
}

// What a check's review says: waiting for one, reviewed, or reviewed before newer passes came.
function withReview(check, layout, reviews) {
  const r = reviews.get(`${layout.id}|${version(layout)}|${check.key}`) ?? null;
  const state = !r ? 'waiting' : r.through_day === check.through ? 'reviewed' : 'reviewed_earlier';
  return { ...check, review_state: state, review: reviewView(r) };
}

// The whole page for one farm, as this caller may see it. null: not this customer's farm.
export async function page(c, req, farmId, { only = null } = {}) {
  const tenantId = req.tenant.id;
  if (!(await farmOf(c, farmId, tenantId))) return null;
  const head = { label: NEEDS_CHECKING, validated: false, certainty: 'thin', rule: RULE };
  const layouts = await layoutsOf(c, tenantId, farmId, only);
  const twins = await twinsOf(c, tenantId, farmId);
  const zones = await zonesOf(c, farmId, tenantId);
  const zoneName = new Map(zones.map((z) => [z.id, z.name]));
  const describe = (l) => ({
    id: l.id, name: l.name, version: version(l),
    source: l.twin_id ? 'twin' : 'entered',
    twin: l.twin_id ? { id: l.twin_id, name: twins.get(l.twin_id)?.name ?? null, missing: !circleOf(twins.get(l.twin_id)) } : null,
    zone_id: l.zone_id, zone_name: l.zone_id ? zoneName.get(l.zone_id) ?? null : null,
    center: l.twin_id ? null : { lng: l.center_lng, lat: l.center_lat }, radius_m: l.twin_id ? circleOf(twins.get(l.twin_id))?.radius_m ?? null : l.radius_m,
    arc_from_deg: l.arc_from_deg, arc_to_deg: l.arc_to_deg, sector_deg: l.sector_deg,
    towers_m: l.towers_m, rings_m: l.rings_m, track_buffer_m: l.track_buffer_m,
  });
  const lists = {
    twins: [...twins.values()].map((t) => ({ id: t.id, name: t.name, radius_m: circleOf(t)?.radius_m ?? null })),
    zones: zones.map((z) => ({ id: z.id, name: z.name })),
  };
  // The farm's own estimates are used only with its agreement. Nothing is read without it.
  if (!(await consentOf(c, farmId, tenantId))) {
    return { ...head, consent: false, demo: false, ...lists, pivots: layouts.map((l) => ({ ...describe(l), origin: null, result: unavailable('no_consent'), parts: [], checks: [], held: [] })) };
  }
  const origins = await visibleOrigins(c, tenantId);
  const { origin, passes, unchecked } = await passesOf(c, tenantId, farmId, origins);
  const reviews = await reviewsOf(c, tenantId, farmId);
  const now = today();
  const pivots = layouts.map((l) => {
    if (!passes.length) {
      const result = unchecked
        ? unavailable('not_qualified', { note: 'Heat figures have come in for this farm, but our science team has not checked them yet, so nothing is shown. A missing figure is not an all-clear.' })
        : unavailable('no_data', { note: 'No checked heat figures for this farm yet. Nothing is shown until our science team has checked them. A missing figure is not an all-clear.' });
      return { ...describe(l), origin: null, result, parts: [], checks: [], held: [] };
    }
    const j = judgePivot(shapeFor(l, twins), passes, { today: now, frame });
    return { ...describe(l), origin, ...j, checks: j.checks.map((ch) => withReview(ch, l, reviews)) };
  });
  return { ...head, consent: true, demo: origins.length > 1, ...lists, pivots };
}

async function show(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const out = await withTenantConn(req, (c) => page(c, req, farmId));
  if (!out) return notFound(res);
  ok(res, out);
}

// ---- describing a pivot ---------------------------------------------------------------
// The checks a body must pass against this farm: the studio pivot and the zone are this
// farm's, and the towers fit inside the studio pivot's radius. → null or [status, error]
async function placeCheck(c, tenantId, farmId, v) {
  if (v.twin_id) {
    const twins = await twinsOf(c, tenantId, farmId);
    const { rows: [any] } = await c.query(`SELECT to_regclass('farm.twin') IS NOT NULL AS present`);
    if (!any?.present) return [404, 'twin_not_found'];
    if (!twins.has(v.twin_id)) {
      const { rows } = await c.query('SELECT 1 FROM farm.twin WHERE tenant_id = $1 AND farm_id = $2 AND id = $3', [tenantId, farmId, v.twin_id]);
      return rows.length ? [400, 'twin_not_a_pivot'] : [404, 'twin_not_found'];
    }
    const circle = circleOf(twins.get(v.twin_id));
    if (!circle) return [400, 'twin_not_a_pivot'];
    if (!fitsRadius(v, circle.radius_m)) return [400, 'invalid_towers'];
  }
  if (v.zone_id && !(await zonesOf(c, farmId, tenantId)).some((z) => z.id === v.zone_id)) return [404, 'zone_not_found'];
  return null;
}
const COLS = [v => v.name, v => v.twin_id, v => v.zone_id, v => v.center?.[0] ?? null, v => v.center?.[1] ?? null, v => v.radius_m,
  v => v.arc_from_deg, v => v.arc_to_deg, v => v.sector_deg, v => v.towers_m, v => v.rings_m, v => v.track_buffer_m];
const SAME = `name = $3 AND twin_id IS NOT DISTINCT FROM $4 AND zone_id IS NOT DISTINCT FROM $5 AND center_lng IS NOT DISTINCT FROM $6
  AND center_lat IS NOT DISTINCT FROM $7 AND radius_m IS NOT DISTINCT FROM $8 AND arc_from_deg IS NOT DISTINCT FROM $9
  AND arc_to_deg IS NOT DISTINCT FROM $10 AND sector_deg = $11 AND towers_m = $12::float8[] AND rings_m IS NOT DISTINCT FROM $13::float8[]
  AND track_buffer_m = $14`;

async function addPivot(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const b = await body(req, res, SMALL);
  if (b === undefined) return undefined;
  const clean = cleanLayout(b);
  if (clean.error) return badReq(res, clean.error);
  const v = clean.value;
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return [404, 'not_found'];
    await lock(c, farmId);
    const bad = await placeCheck(c, tenantId, farmId, v);
    if (bad) return bad;
    const params = [tenantId, farmId, ...COLS.map((f) => f(v))];
    const { rows: [same] } = await c.query(`SELECT id FROM farm.pivot_layout WHERE tenant_id = $1 AND farm_id = $2 AND ${SAME}`, params);
    if (same) return [200, (await page(c, req, farmId, { only: same.id })).pivots[0]];   // sent twice: stored once
    const { rows: [{ n }] } = await c.query('SELECT count(*)::int AS n FROM farm.pivot_layout WHERE tenant_id = $1 AND farm_id = $2', [tenantId, farmId]);
    if (n >= MAX_PIVOTS) return [422, 'too_many_pivots'];
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.pivot_layout (tenant_id, farm_id, name, twin_id, zone_id, center_lng, center_lat, radius_m, arc_from_deg, arc_to_deg,
              sector_deg, towers_m, rings_m, track_buffer_m, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::float8[], $13::float8[], $14, $15, $15)
       ON CONFLICT (tenant_id, farm_id, name) DO NOTHING RETURNING id`, [...params, actor(req)]);
    if (!row) return [409, 'name_taken'];
    return [201, (await page(c, req, farmId, { only: row.id })).pivots[0]];
  });
  const [status, x] = out;
  if (status >= 400) return status === 404 && x === 'not_found' ? notFound(res) : send(res, status, { success: false, error: x });
  if (status === 201) recordAudit({ req, action: 'farm.pivot_coverage.pivot_added', resource: 'farm.pivot_layout', resourceId: x.id, payload: { farm_id: farmId } });
  return status === 201 ? created(res, x) : ok(res, x);
}

async function changePivot(req, res, { farmId, pivotId }) {
  if (!rf2On()) return notFound(res);
  const b = await body(req, res, SMALL);
  if (b === undefined) return undefined;
  const clean = cleanLayout(b);
  if (clean.error) return badReq(res, clean.error);
  const v = clean.value;
  const id = String(pivotId).toLowerCase();
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return [404, 'not_found'];
    await lock(c, farmId);
    if (!(await layoutsOf(c, tenantId, farmId, id)).length) return [404, 'not_found'];
    const bad = await placeCheck(c, tenantId, farmId, v);
    if (bad) return bad;
    const params = [tenantId, farmId, ...COLS.map((f) => f(v)), id];
    const { rows: [same] } = await c.query(`SELECT id FROM farm.pivot_layout WHERE tenant_id = $1 AND farm_id = $2 AND id = $15 AND ${SAME}`, params);
    if (same) return [200, { ...(await page(c, req, farmId, { only: id })).pivots[0], changed: false }];
    const { rows: [taken] } = await c.query('SELECT 1 FROM farm.pivot_layout WHERE tenant_id = $1 AND farm_id = $2 AND name = $3 AND id <> $4', [tenantId, farmId, v.name, id]);
    if (taken) return [409, 'name_taken'];
    await c.query(
      `UPDATE farm.pivot_layout SET name = $3, twin_id = $4, zone_id = $5, center_lng = $6, center_lat = $7, radius_m = $8, arc_from_deg = $9,
              arc_to_deg = $10, sector_deg = $11, towers_m = $12::float8[], rings_m = $13::float8[], track_buffer_m = $14,
              updated_by = $16, updated_at = clock_timestamp()
        WHERE tenant_id = $1 AND farm_id = $2 AND id = $15`, [...params, actor(req)]);
    return [200, { ...(await page(c, req, farmId, { only: id })).pivots[0], changed: true }];
  });
  const [status, x] = out;
  if (status >= 400) return status === 404 && x === 'not_found' ? notFound(res) : send(res, status, { success: false, error: x });
  if (x.changed) recordAudit({ req, action: 'farm.pivot_coverage.pivot_changed', resource: 'farm.pivot_layout', resourceId: id, payload: { farm_id: farmId } });
  return ok(res, x);
}

async function removePivot(req, res, { farmId, pivotId }) {
  if (!rf2On()) return notFound(res);
  const id = String(pivotId).toLowerCase();
  const gone = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    const { rowCount } = await c.query('DELETE FROM farm.pivot_layout WHERE tenant_id = $1 AND farm_id = $2 AND id = $3', [req.tenant.id, farmId, id]);
    return rowCount ? true : null;
  });
  if (!gone) return notFound(res);
  recordAudit({ req, action: 'farm.pivot_coverage.pivot_removed', resource: 'farm.pivot_layout', resourceId: id, payload: { farm_id: farmId } });
  ok(res, { removed: true });
}

// ---- the review step --------------------------------------------------------------------
// Only a check on screen now can be reviewed: the server works the pivot out again and keeps
// the check as it is now (not as the browser sent it) with the review.
async function review(req, res, { farmId, pivotId }) {
  if (!rf2On()) return notFound(res);
  const b = await body(req, res, SMALL);
  if (b === undefined) return undefined;
  if (Object.keys(b).some((k) => !['check_key', 'through_day', 'decision'].includes(k))) return badReq(res, 'unknown_field');
  if (typeof b.check_key !== 'string' || !CHECK_KEY.test(b.check_key)) return badReq(res, 'invalid_check_key');
  if (!isDay(b.through_day)) return badReq(res, 'invalid_through_day');
  if (!DECISIONS.includes(b.decision)) return badReq(res, 'invalid_decision');
  const id = String(pivotId).toLowerCase();
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return [404];
    await lock(c, id);
    const p = (await page(c, req, farmId, { only: id }))?.pivots?.[0];
    if (!p) return [404];
    const check = p.checks.find((ch) => ch.key === b.check_key && ch.through === b.through_day);
    if (!check) return [409, { error: 'check_not_current' }];   // the page was out of date
    const { review: _r, review_state: _s, ...shown } = check;
    const snapshot = { pivot: p.name, label: NEEDS_CHECKING, rule: RULE, origin: p.origin, check: shown };
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.pivot_coverage_review AS r (tenant_id, farm_id, layout_id, layout_version, check_key, through_day, origin, shown, decision, decided_by)
       VALUES ($1, $2, $3, $4::timestamptz, $5, $6, $7, $8::jsonb, $9, $10)
       ON CONFLICT (tenant_id, layout_id, layout_version, check_key, through_day) DO NOTHING
       RETURNING ${REVIEW}`,
      [tenantId, farmId, id, p.version, b.check_key, b.through_day, p.origin, JSON.stringify(snapshot), b.decision, actor(req)]);
    if (row) return [201, row];
    const { rows: [was] } = await c.query(
      `SELECT ${REVIEW} FROM farm.pivot_coverage_review r WHERE r.tenant_id = $1 AND r.layout_id = $2 AND r.layout_version = $3::timestamptz
          AND r.check_key = $4 AND r.through_day = $5`, [tenantId, id, p.version, b.check_key, b.through_day]);
    return was.decision === b.decision ? [200, was] : [409, { error: 'already_reviewed', review: reviewView(was) }];
  });
  const [status, x] = out;
  if (status === 404) return notFound(res);
  if (status === 409) return send(res, 409, { success: false, ...x });
  if (status === 201) recordAudit({ req, action: 'farm.pivot_coverage.reviewed', resource: 'farm.pivot_coverage_review', resourceId: x.id, payload: { farm_id: farmId, check: b.check_key, decision: b.decision } });
  return status === 201 ? created(res, reviewView(x)) : ok(res, { ...reviewView(x), already: true });
}

async function outcome(req, res, { farmId, reviewId }) {
  if (!rf2On()) return notFound(res);
  const b = await body(req, res, SMALL);
  if (b === undefined) return undefined;
  if (Object.keys(b).some((k) => k !== 'outcome')) return badReq(res, 'unknown_field');
  if (!OUTCOMES.includes(b.outcome)) return badReq(res, 'invalid_outcome');
  const id = String(reviewId).toLowerCase();
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return [404];
    await lock(c, id);
    const { rows: [r] } = await c.query(`SELECT ${REVIEW} FROM farm.pivot_coverage_review r WHERE r.tenant_id = $1 AND r.farm_id = $2 AND r.id = $3`, [tenantId, farmId, id]);
    if (!r) return [404];
    if (r.decision !== 'inspect') return [409, { error: 'not_sent_to_look' }];
    if (r.outcome === b.outcome) return [200, { ...reviewView(r), changed: false }];
    const { rows: [n] } = await c.query(
      `UPDATE farm.pivot_coverage_review r SET outcome = $4, outcome_by = $5, outcome_at = now()
        WHERE r.tenant_id = $1 AND r.farm_id = $2 AND r.id = $3 RETURNING ${REVIEW}`, [tenantId, farmId, id, b.outcome, actor(req)]);
    return [200, { ...reviewView(n), changed: true, was: r.outcome }];
  });
  const [status, x] = out;
  if (status === 404) return notFound(res);
  if (status === 409) return send(res, 409, { success: false, ...x });
  const { was, ...shown } = x;
  if (x.changed) recordAudit({ req, action: 'farm.pivot_coverage.outcome', resource: 'farm.pivot_coverage_review', resourceId: id, payload: { farm_id: farmId, outcome: b.outcome, was: was ?? null } });
  return ok(res, shown);
}

// ---- passes, for Report.Farm staff ------------------------------------------------------
const PASS = `p.id, p.pass_day::text AS day, p.observed_at, p.sensor, p.pixel_m, p.pivot_bearing_deg, p.maturity, p.origin,
  p.contract_version, p.source_digest, p.pixel_count, p.created_at`;

async function listPasses(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    const { rows } = await c.query(`SELECT ${PASS} FROM farm.pivot_thermal_pass p WHERE p.tenant_id = $1 AND p.farm_id = $2
      ORDER BY p.pass_day DESC, p.created_at DESC, p.id LIMIT ${LIST}`, [req.tenant.id, farmId]);
    return { contract: CONTRACT, passes: rows };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

async function addPass(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const b = await body(req, res, BIG);
  if (b === undefined) return undefined;
  const { document: doc, origin } = b;
  if (Object.keys(b).some((k) => k !== 'document' && k !== 'origin')) return refused(res, 'unknown_field');
  if (typeof origin !== 'string' || !ORIGINS.includes(origin)) return refused(res, 'invalid_origin', 'origin');
  const shape = checkPass(doc);
  if (!shape.ok) return refused(res, shape.error, shape.at);
  const digest = digestOf(doc);
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const p = doc.pass;
    const { rows: [fresh] } = await c.query(
      `INSERT INTO farm.pivot_thermal_pass AS p (tenant_id, farm_id, pass_day, observed_at, sensor, pixel_m, pivot_bearing_deg, maturity, origin,
              contract_version, source_digest, pixel_count, imported_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (tenant_id, farm_id, source_digest) DO NOTHING RETURNING ${PASS}`,
      [tenantId, farmId, p.day, p.observed_at, p.sensor, p.pixel_m, p.pivot_bearing_deg, doc.maturity, origin, doc.version, digest, doc.pixels.length, actor(req)]);
    if (!fresh) {
      // The same document again changes nothing; with another origin it is refused.
      const { rows: [was] } = await c.query(`SELECT ${PASS} FROM farm.pivot_thermal_pass p WHERE p.tenant_id = $1 AND p.farm_id = $2 AND p.source_digest = $3`, [tenantId, farmId, digest]);
      return { fresh: false, same: was.origin === origin, pass: was };
    }
    const col = (f) => doc.pixels.map(f);
    await c.query(
      `INSERT INTO farm.pivot_thermal_pixel (pass_id, tenant_id, farm_id, n, lng, lat, residual_k, uncertainty_k, mask, null_reason)
       SELECT $1, $2, $3, t.n, t.lng, t.lat, t.r, t.u, t.m, t.why
         FROM unnest($4::int[], $5::float8[], $6::float8[], $7::float8[], $8::float8[], $9::text[], $10::text[]) AS t(n, lng, lat, r, u, m, why)`,
      [fresh.id, tenantId, farmId, col((_x, i) => i), col((x) => x.lng), col((x) => x.lat), col((x) => x.residual_k), col((x) => x.uncertainty_k), col((x) => x.mask), col((x) => x.null_reason)]);
    return { fresh: true, same: true, pass: fresh };
  });
  if (!out) return notFound(res);
  if (!out.same) return send(res, 409, { success: false, error: 'already_imported', pass: out.pass });
  if (!out.fresh) return ok(res, { ...out.pass, already: true });
  recordAudit({ req, action: 'farm.pivot_coverage.pass_import', resource: 'farm.pivot_thermal_pass', resourceId: out.pass.id,
    payload: { farm_id: farmId, day: out.pass.day, maturity: out.pass.maturity, origin, source_digest: digest, pixels: out.pass.pixel_count } });
  created(res, { ...out.pass, already: false });
}

// The routes, also when FARM_RF2 is off (tests call the handlers to see them answer 404).
export const routes = [
  { method: 'GET', path: '/farm/farms/:farmId/pivot-coverage', capability: CAP, reading: true, needs: 'view', handler: show },
  { method: 'POST', path: '/farm/farms/:farmId/pivot-coverage/pivots', capability: CAP, needs: 'setup', handler: addPivot },
  { method: 'PUT', path: '/farm/farms/:farmId/pivot-coverage/pivots/:pivotId', capability: CAP, needs: 'setup', handler: changePivot },
  { method: 'DELETE', path: '/farm/farms/:farmId/pivot-coverage/pivots/:pivotId', capability: CAP, needs: 'setup', handler: removePivot },
  { method: 'POST', path: '/farm/farms/:farmId/pivot-coverage/pivots/:pivotId/reviews', capability: CAP, needs: 'alerts', handler: review },
  { method: 'PUT', path: '/farm/farms/:farmId/pivot-coverage/reviews/:reviewId/outcome', capability: CAP, needs: 'alerts', handler: outcome },
  { method: 'GET', path: '/farm/farms/:farmId/pivot-coverage/passes', needs: 'operator', reading: true, handler: listPasses },
  { method: 'POST', path: '/farm/farms/:farmId/pivot-coverage/passes', needs: 'operator', handler: addPass },
];

// With FARM_RF2 off no route is added at all, so the platform answers 404 before any
// capability check; the handlers also answer 404 when the flag is off.
export default { name: CAP, routes: rf2On() ? routes : [] };
