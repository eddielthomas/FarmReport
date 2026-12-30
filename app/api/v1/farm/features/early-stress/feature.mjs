// =============================================================================
// early-stress: zones where checked heat came before greenness fell, offered for a look.
// -----------------------------------------------------------------------------
//   GET  /farm/farms/:farmId/early-stress                              every zone, and the lead times seen so far
//   POST /farm/farms/:farmId/early-stress/reviews                      review one offer   (owners and managers)
//   PUT  /farm/farms/:farmId/early-stress/reviews/:reviewId/outcome    what was found     (owners and managers)
//
// Heat: the science team's checked heat contrast per zone (farm.science_estimate, kind
// 'thermal_contrast_k', as thermal-iq shows it; decision D1). Greenness: crop health's
// checked readings (kit.cropHealthByZone, the plan's history limit). The rule is in rules.mjs.
// It uses the farm's own estimates, so it needs the farm's agreement (farm.farm_consent).
// A customer sees observed heat only; a demo account also sees labelled simulated or
// public-reference rows, one origin per zone. It is an offer to look, never a prediction,
// and nothing here triggers, suggests or changes irrigation. Nothing is alerted or sent.
// Every answer carries "Needs checking before use", and every offer waits for an owner's or
// manager's review. Off unless FARM_RF2=1 (no route at all: 404).
// Notes: docs/features/early-stress.md
// =============================================================================

import { withTenantConn, readBody, ok, created, badReq, notFound, send, recordAudit, actor, farmOf, zonesOf, cropHealthByZone, historyFrom, UUID_RE } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, finding, visibleOrigins, ORIGINS } from '../_rf2/shared.mjs';
import { judgeZone, leadSeen, byDay, greennessSeries, isDay, RULE, NEEDS_CHECKING } from './rules.mjs';

const CAP = 'early-stress';
const SMALL = { limit: 8 * 1024 };
const MAX_HEAT_ROWS = 20_000;
const DECISIONS = ['inspect', 'set_aside'];
const OUTCOMES = ['found', 'normal', 'unknown'];
const STATES = ['holding', 'came_before'];
const frame = { finding, unavailable };
const today = () => new Date().toISOString().slice(0, 10);
const lock = (c, id) => c.query(`SELECT pg_advisory_xact_lock(hashtextextended('early-stress:' || $1, 0))`, [id]);

async function body(req, res) {
  try {
    const b = await readBody(req, SMALL);
    if (!b || typeof b !== 'object' || Array.isArray(b) || Buffer.isBuffer(b)) { badReq(res, 'invalid_body'); return undefined; }
    return b;
  } catch (e) {
    if (e?.status === 413) send(res, 413, { success: false, error: 'payload_too_large' });
    else badReq(res, 'invalid_body');
    return undefined;
  }
}

// A farm loaded as a public reference (640) has its greenness shown to demo accounts only.
async function farmOrigin(c, farmId, tenantId) {
  const { rows } = await c.query('SELECT 1 FROM farm.public_reference WHERE farm_id = $1 AND tenant_id = $2', [farmId, tenantId]);
  return rows.length ? 'public_reference' : 'observed';
}

// Every heat row of the origins this caller may see, oldest first, the newest import of a day
// last. → Map(zoneId → { origin, rows }) with one origin per zone: observed when it has any.
async function heatOf(c, tenantId, farmId, origins, from) {
  const { rows } = await c.query(
    `SELECT e.zone_id, COALESCE(e.local_day, (e.observed_at AT TIME ZONE 'UTC')::date)::text AS day,
            e.value, e.uncertainty, e.maturity, e.origin
       FROM farm.science_estimate e
       LEFT JOIN farm.science_import i ON i.tenant_id = e.tenant_id AND i.farm_id = e.farm_id AND i.source_digest = e.source_digest
      WHERE e.tenant_id = $1 AND e.farm_id = $2 AND e.kind = 'thermal_contrast_k' AND e.origin = ANY($3::text[])
        AND COALESCE(e.local_day, (e.observed_at AT TIME ZONE 'UTC')::date) IS NOT NULL
      ORDER BY e.zone_id, 2, i.created_at NULLS FIRST, e.id
      LIMIT ${MAX_HEAT_ROWS}`, [tenantId, farmId, origins]);
  const byZone = new Map();
  for (const r of rows) {
    if (from && r.day < from) continue;   // older than the plan shows
    if (!byZone.has(r.zone_id)) byZone.set(r.zone_id, new Map());
    const o = byZone.get(r.zone_id);
    if (!o.has(r.origin)) o.set(r.origin, []);
    o.get(r.origin).push(r);
  }
  return new Map([...byZone].map(([z, o]) => {
    const origin = ORIGINS.find((x) => o.has(x));
    return [z, { origin, rows: o.get(origin) }];
  }));
}

const REVIEW = `r.id, r.zone_id, r.episode_start::text AS episode_start, r.through_day::text AS through_day, r.state, r.decision,
  r.decided_at, r.outcome, r.outcome_at`;
const reviewView = (r) => r && ({ id: r.id, decision: r.decision, decided_at: r.decided_at, through_day: r.through_day, outcome: r.outcome, outcome_at: r.outcome_at });

async function reviewsOf(c, tenantId, farmId) {
  const { rows } = await c.query(
    `SELECT ${REVIEW} FROM farm.early_stress_review r WHERE r.tenant_id = $1 AND r.farm_id = $2 AND r.zone_id IS NOT NULL
      ORDER BY r.decided_at, r.id`, [tenantId, farmId]);
  const out = new Map();
  for (const r of rows) out.set(`${r.zone_id}|${r.episode_start}|${r.state}`, r);
  return out;
}

// The whole page for one farm. null: not this customer's farm.
export async function page(c, req, farmId) {
  const tenantId = req.tenant.id;
  if (!(await farmOf(c, farmId, tenantId))) return null;
  const head = { label: NEEDS_CHECKING, validated: false, certainty: 'thin', rule: RULE };
  const zones = await zonesOf(c, farmId, tenantId);
  // The farm's own estimates are used only with its agreement. Nothing is read without it.
  if (!(await consentOf(c, farmId, tenantId))) {
    return { ...head, consent: false, demo: false, lead_seen: null, zones: zones.map((z) => ({ zone_id: z.id, zone_name: z.name, origin: null, result: unavailable('no_consent'), episodes: [], offer: null })) };
  }
  const origins = await visibleOrigins(c, tenantId);
  const from = await historyFrom(c, tenantId);
  const heat = await heatOf(c, tenantId, farmId, origins, from);
  const greenShown = origins.includes(await farmOrigin(c, farmId, tenantId));
  const readings = greenShown ? new Map((await cropHealthByZone(c, { tenantId, farmId })).map((z) => [z.zone_id, z.readings])) : new Map();
  const series = greennessSeries(zones.map((z) => ({ id: z.id, type: z.type, days: byDay(readings.get(z.id) ?? []) })));
  const reviews = await reviewsOf(c, tenantId, farmId);
  const now = today();
  const out = zones.map((z) => {
    const h = heat.get(z.id) ?? { origin: null, rows: [] };
    if (!greenShown) {
      return { zone_id: z.id, zone_name: z.name, origin: h.origin, result: unavailable('simulated_only', { note: 'This is a public reference farm. It is shown in demonstration accounts only.' }), episodes: [], offer: null };
    }
    const j = judgeZone(z.name, h.rows, series.get(z.id), { today: now, frame });
    let offer = null;
    if (j.offer) {
      const r = reviews.get(`${z.id}|${j.offer.start}|${j.offer.state}`) ?? null;
      offer = { ...j.offer, review_state: !r ? 'waiting' : r.through_day === j.offer.end ? 'reviewed' : 'reviewed_earlier', review: reviewView(r) };
    }
    return { zone_id: z.id, zone_name: z.name, origin: h.origin, result: j.result, episodes: j.episodes, offer };
  });
  return {
    ...head, consent: true, demo: origins.length > 1, history_from: from,
    lead_seen: leadSeen(out.map((z) => ({ name: z.zone_name, episodes: z.episodes }))),
    zones: out,
  };
}

async function show(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const out = await withTenantConn(req, (c) => page(c, req, farmId));
  if (!out) return notFound(res);
  ok(res, out);
}

// Only an offer on screen now can be reviewed: the server works the farm out again and keeps
// the offer as it is now (not as the browser sent it) with the review.
async function review(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const b = await body(req, res);
  if (b === undefined) return undefined;
  if (Object.keys(b).some((k) => !['zone_id', 'episode_start', 'through_day', 'state', 'decision'].includes(k))) return badReq(res, 'unknown_field');
  if (typeof b.zone_id !== 'string' || !UUID_RE.test(b.zone_id)) return badReq(res, 'invalid_zone_id');
  if (!isDay(b.episode_start)) return badReq(res, 'invalid_episode_start');
  if (!isDay(b.through_day)) return badReq(res, 'invalid_through_day');
  if (!STATES.includes(b.state)) return badReq(res, 'invalid_state');
  if (!DECISIONS.includes(b.decision)) return badReq(res, 'invalid_decision');
  const zoneId = b.zone_id.toLowerCase();
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return [404];
    await lock(c, zoneId);
    const p = await page(c, req, farmId);
    const z = p?.zones.find((x) => x.zone_id === zoneId);
    if (!z) return [404];
    const o = z.offer;
    if (!o || o.start !== b.episode_start || o.end !== b.through_day || o.state !== b.state) return [409, { error: 'offer_not_current' }];
    const { review: _r, review_state: _s, ...shown } = o;
    const snapshot = { zone: z.zone_name, label: NEEDS_CHECKING, rule: RULE, origin: z.origin, offer: shown, observation: z.result.observation ?? null };
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.early_stress_review AS r (tenant_id, farm_id, zone_id, episode_start, through_day, state, origin, shown, decision, decided_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
       ON CONFLICT (tenant_id, zone_id, episode_start, through_day, state) DO NOTHING RETURNING ${REVIEW}`,
      [tenantId, farmId, zoneId, o.start, o.end, o.state, z.origin, JSON.stringify(snapshot), b.decision, actor(req)]);
    if (row) return [201, row];
    const { rows: [was] } = await c.query(
      `SELECT ${REVIEW} FROM farm.early_stress_review r WHERE r.tenant_id = $1 AND r.zone_id = $2 AND r.episode_start = $3 AND r.through_day = $4 AND r.state = $5`,
      [tenantId, zoneId, o.start, o.end, o.state]);
    return was.decision === b.decision ? [200, was] : [409, { error: 'already_reviewed', review: reviewView(was) }];
  });
  const [status, x] = out;
  if (status === 404) return notFound(res);
  if (status === 409) return send(res, 409, { success: false, ...x });
  if (status === 201) recordAudit({ req, action: 'farm.early_stress.reviewed', resource: 'farm.early_stress_review', resourceId: x.id, payload: { farm_id: farmId, zone_id: zoneId, decision: b.decision } });
  return status === 201 ? created(res, reviewView(x)) : ok(res, { ...reviewView(x), already: true });
}

async function outcome(req, res, { farmId, reviewId }) {
  if (!rf2On()) return notFound(res);
  const b = await body(req, res);
  if (b === undefined) return undefined;
  if (Object.keys(b).some((k) => k !== 'outcome')) return badReq(res, 'unknown_field');
  if (!OUTCOMES.includes(b.outcome)) return badReq(res, 'invalid_outcome');
  const id = String(reviewId).toLowerCase();
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return [404];
    await lock(c, id);
    const { rows: [r] } = await c.query(`SELECT ${REVIEW} FROM farm.early_stress_review r WHERE r.tenant_id = $1 AND r.farm_id = $2 AND r.id = $3`, [tenantId, farmId, id]);
    if (!r) return [404];
    if (r.decision !== 'inspect') return [409, { error: 'not_sent_to_look' }];
    if (r.outcome === b.outcome) return [200, { ...reviewView(r), changed: false }];
    const { rows: [n] } = await c.query(
      `UPDATE farm.early_stress_review r SET outcome = $4, outcome_by = $5, outcome_at = now()
        WHERE r.tenant_id = $1 AND r.farm_id = $2 AND r.id = $3 RETURNING ${REVIEW}`, [tenantId, farmId, id, b.outcome, actor(req)]);
    return [200, { ...reviewView(n), changed: true, was: r.outcome }];
  });
  const [status, x] = out;
  if (status === 404) return notFound(res);
  if (status === 409) return send(res, 409, { success: false, ...x });
  const { was, ...shown } = x;
  if (x.changed) recordAudit({ req, action: 'farm.early_stress.outcome', resource: 'farm.early_stress_review', resourceId: id, payload: { farm_id: farmId, outcome: b.outcome, was: was ?? null } });
  return ok(res, shown);
}

// The routes, also when FARM_RF2 is off (tests call the handlers to see them answer 404).
export const routes = [
  { method: 'GET', path: '/farm/farms/:farmId/early-stress', capability: CAP, reading: true, needs: 'view', handler: show },
  { method: 'POST', path: '/farm/farms/:farmId/early-stress/reviews', capability: CAP, needs: 'alerts', handler: review },
  { method: 'PUT', path: '/farm/farms/:farmId/early-stress/reviews/:reviewId/outcome', capability: CAP, needs: 'alerts', handler: outcome },
];

// With FARM_RF2 off no route is added at all, so the platform answers 404 before any
// capability check; the handlers also answer 404 when the flag is off.
export default { name: CAP, routes: rf2On() ? routes : [] };
