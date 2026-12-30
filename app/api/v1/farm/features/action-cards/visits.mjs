// =============================================================================
// action-cards/visits.mjs: field visits, part of action cards (owner, 2026-12-23).
// -----------------------------------------------------------------------------
// RF2 only: every route answers 404 unless FARM_RF2=1 (_rf2/shared.mjs).
//
//   GET  /farm/farms/:farmId/visits                    everyone   the farm's visits, open first
//   GET  /farm/farms/:farmId/visits/people             managers   who a visit can be given to
//   GET  /farm/farms/:farmId/visits/export             managers   JSON for passing on: no names, no notes
//   POST /farm/farms/:farmId/visits                    managers   { client_id, zone_id, alert_id?, follows_id?, assign_to? }
//   POST /farm/farms/:farmId/visits/sample             managers   { client_id, assign_to? }  a random quiet zone
//   PUT  /farm/farms/:farmId/visits/:visitId/:step     managers   { version, ... }  one part of the visit
//
// Steps and their bodies (visits-rules.mjs readStep):
//   assign { user_id | null }   acknowledge { at? }   visit { at? }
//   finding { finding: verified|normal|unknown, note? , at? }   action { text, at? }
//   recheck { due: 'YYYY-MM-DD' | null }   review {}
//
// `client_id` is made by the device, so a visit created offline and sent twice is
// stored once. `version` is the version the change was made from: a stale one answers
// 409 with the visit as it is now, unless the change is already what is stored.
//
// Who: everyone in the account reads; managers and owners record (viewers change
// nothing). Only the person assigned can acknowledge. An export goes to managers and
// owners. Customers see rows with origin 'observed' only; demo accounts see all.
// Photos are not taken: they need the farm's consent to images and a storage design.
// =============================================================================

import { randomBytes } from 'node:crypto';
import { ok, created, badReq, notFound, send, forbid, readBody, q, withTenantConn, farmOf, zonesOf, access, actor, recordAudit, isOperator } from '../../kit.mjs';
import { rf2On, visibleOrigins } from '../_rf2/shared.mjs';
import { kindsByCapability } from './rules.mjs';
import {
  readStep, blocked, isSame, columnsFor, NOW, pickSample, shapeVisit, exportVisit, isId, rank,
  MAX_LIST, MAX_EXPORT, MAX_VISITS, EXPORT_LEAVES_OUT, FINDINGS, MAX_NOTE, MAX_ACTION,
} from './visits-rules.mjs';

const BODY = { limit: 8 * 1024 };
const COLS = `v.id, v.tenant_id, v.farm_id, v.zone_id, v.alert_id, v.follows_id, v.kind, v.origin, v.version, v.created_at,
  v.sample_seed, v.sample_pool, v.sample_pool_digest,
  v.assigned_to, v.assigned_by, v.assigned_at, v.acknowledged_by, v.acknowledged_at, v.visited_by, v.visited_at,
  v.finding, v.finding_note, v.finding_by, v.finding_at, v.action_text, v.action_by, v.action_at,
  v.recheck_due::text AS recheck_due, v.recheck_by, v.recheck_at, v.reviewed_by, v.reviewed_at`;
const PEOPLE_COLS = ['assigned_to', 'assigned_by', 'acknowledged_by', 'visited_by', 'finding_by', 'action_by', 'recheck_by', 'reviewed_by'];

const off = (res) => notFound(res);
const conflict = (res, error, visit = null) => send(res, 409, { success: false, error, ...(visit ? { data: visit } : {}) });
const readJson = (req) => readBody(req, BODY).catch(() => undefined);

// The origins this account may see. The tenant role may not read platform.demo_account,
// so that one question goes through the pool, with the tenant id of the signed-in request
// only, and before the transaction opens so a request never waits for a second
// connection (reported to the platform: a GRANT would let it run inside withTenantConn).
const originsFor = (tenantId) => visibleOrigins({ query: (sql, p) => q(sql, p) }, tenantId);

// The kinds of alert this customer may read on this farm (the same rule as the cards).
async function readableKinds(req, farmId) {
  const byCap = Object.entries(kindsByCapability());
  const answers = await Promise.all(byCap.map(([cap]) => access(req, cap, { farmId, reading: true })));
  return byCap.flatMap(([, kinds], i) => (answers[i] === 'ok' ? kinds : []));
}

// Names of the people on these visits, as colleagues see them. Staff are not named.
async function namesOf(c, tenantId, rows) {
  const ids = [...new Set(rows.flatMap((r) => PEOPLE_COLS.map((k) => r[k])).filter(Boolean).map((x) => String(x).toLowerCase()))];
  const names = new Map();
  if (!ids.length) return names;
  const { rows: people } = await c.query(
    `SELECT id, CASE WHEN 'platform:admin' = ANY(roles) THEN 'Report.Farm staff' ELSE display_name END AS name
       FROM iam.user_profile WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, ids]);
  for (const p of people) names.set(String(p.id).toLowerCase(), p.name);
  return names;
}

async function shapeAll(c, tenantId, farmId, rows) {
  const names = await namesOf(c, tenantId, rows);
  const zones = new Map((await zonesOf(c, farmId, tenantId)).map((z) => [z.id, z.name]));
  return rows.map((r) => shapeVisit({ ...r, zone_name: r.zone_id ? zones.get(r.zone_id) ?? null : null }, names));
}

// Someone a visit can be given to: active in the account, able to record visits
// (a manager or owner), not staff, and not limited to another supplier's farms.
const ASSIGNABLE = `u.tenant_id = $1 AND u.status = 'active' AND NOT 'platform:admin' = ANY(u.roles)
  AND u.roles && ARRAY['account:owner','alert:manage']::text[]
  AND (u.supplier_id IS NULL OR u.supplier_id IS NOT DISTINCT FROM (SELECT f.supplier_id FROM farm.farm_profile f WHERE f.id = $2 AND f.tenant_id = $1))`;
async function assignable(c, tenantId, farmId, userId) {
  const { rows } = await c.query(`SELECT u.id FROM iam.user_profile u WHERE ${ASSIGNABLE} AND u.id = $3`, [tenantId, farmId, userId]);
  return rows.length > 0;
}

async function visitById(c, tenantId, farmId, id, origins, lock = false) {
  const { rows: [v] } = await c.query(
    `SELECT ${COLS} FROM farm.field_visit v WHERE v.id = $1 AND v.farm_id = $2 AND v.tenant_id = $3 AND v.origin = ANY($4::text[])${lock ? ' FOR UPDATE' : ''}`,
    [id, farmId, tenantId, origins]);
  return v ?? null;
}

async function byClientId(c, tenantId, clientId) {
  const { rows: [v] } = await c.query(`SELECT ${COLS} FROM farm.field_visit v WHERE v.tenant_id = $1 AND v.client_id = $2`, [tenantId, clientId]);
  return v ?? null;
}

// --- reading -------------------------------------------------------------------

async function list(req, res, { farmId }) {
  if (!rf2On()) return off(res);
  const t = req.tenant.id;
  const origins = await originsFor(t);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const { rows } = await c.query(
      `SELECT ${COLS} FROM farm.field_visit v WHERE v.tenant_id = $1 AND v.farm_id = $2 AND v.origin = ANY($3::text[])
        ORDER BY (v.finding IS NOT NULL), v.recheck_due NULLS LAST, v.created_at DESC, v.id LIMIT ${MAX_LIST + 1}`, [t, farmId, origins]);
    const zones = await zonesOf(c, farmId, t);
    return {
      visits: rank(await shapeAll(c, t, farmId, rows.slice(0, MAX_LIST))),
      more: rows.length > MAX_LIST,
      zones: zones.map(({ id, name }) => ({ id, name })),
      limits: { note: MAX_NOTE, action: MAX_ACTION, findings: FINDINGS },
      photos: 'not_collected',
    };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

async function people(req, res, { farmId }) {
  if (!rf2On()) return off(res);
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const { rows } = await c.query(`SELECT u.id, u.display_name AS name FROM iam.user_profile u WHERE ${ASSIGNABLE} ORDER BY u.display_name, u.id LIMIT 500`, [t, farmId]);
    return rows;
  });
  if (!out) return notFound(res);
  ok(res, { people: out });
}

async function exportAll(req, res, { farmId }) {
  if (!rf2On()) return off(res);
  const t = req.tenant.id;
  const origins = await originsFor(t);
  const out = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, t);
    if (!farm) return null;
    const { rows } = await c.query(
      `SELECT ${COLS} FROM farm.field_visit v WHERE v.tenant_id = $1 AND v.farm_id = $2 AND v.origin = ANY($3::text[])
        ORDER BY v.created_at, v.id LIMIT ${MAX_EXPORT + 1}`, [t, farmId, origins]);
    const kept = rows.slice(0, MAX_EXPORT);
    const zones = new Map((await zonesOf(c, farmId, t)).map((z) => [z.id, z.name]));
    const numbers = new Map(kept.map((r, i) => [r.id, i + 1]));
    return {
      farm: farm.name, exported_at: new Date().toISOString(), count: kept.length, more: rows.length > MAX_EXPORT,
      leaves_out: EXPORT_LEAVES_OUT,
      visits: kept.map((r, i) => exportVisit(r, { number: i + 1, zoneName: r.zone_id ? zones.get(r.zone_id) ?? null : null, followsNumber: r.follows_id ? numbers.get(r.follows_id) ?? null : null })),
    };
  });
  if (!out) return notFound(res);
  recordAudit({ req, action: 'farm.visit.exported', resource: 'farm.farm_profile', resourceId: farmId, payload: { count: out.count } });
  ok(res, out);
}

// --- creating ------------------------------------------------------------------

function readCreate(body, { sample }) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return { error: 'invalid_body' };
  if (!isId(body.client_id)) return { error: 'client_id_must_be_an_id' };
  const assignTo = body.assign_to ?? null;
  if (assignTo !== null && !isId(assignTo)) return { error: 'assign_to_must_be_an_id_or_null' };
  const out = { clientId: body.client_id.toLowerCase(), assignTo: assignTo?.toLowerCase() ?? null };
  if (sample) return { input: out };
  if (!isId(body.zone_id)) return { error: 'zone_id_must_be_an_id' };
  for (const k of ['alert_id', 'follows_id']) if (body[k] !== undefined && body[k] !== null && !isId(body[k])) return { error: `${k}_must_be_an_id_or_null` };
  return { input: { ...out, zoneId: body.zone_id.toLowerCase(), alertId: body.alert_id?.toLowerCase() ?? null, followsId: body.follows_id?.toLowerCase() ?? null } };
}

// The shared part of making a visit: same client id → the same visit; limits; assignee.
async function insertVisit(c, req, { t, farmId, input, kind, zoneId, alertId = null, followsId = null, sample = null }) {
  const by = actor(req);
  const { rows: [n] } = await c.query('SELECT count(*)::int AS n FROM farm.field_visit WHERE tenant_id = $1 AND farm_id = $2', [t, farmId]);
  if (n.n >= MAX_VISITS) return { error: 'too_many_visits' };
  if (input.assignTo && !(await assignable(c, t, farmId, input.assignTo))) return { error: 'not_assignable' };
  const { rows: [made] } = await c.query(
    `INSERT INTO farm.field_visit (tenant_id, farm_id, zone_id, alert_id, follows_id, client_id, kind, sample_seed, sample_pool, sample_pool_digest,
                                   assigned_to, assigned_by, assigned_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CASE WHEN $11::uuid IS NULL THEN NULL ELSE $12::uuid END,
             CASE WHEN $11::uuid IS NULL THEN NULL ELSE now() END, $12)
     ON CONFLICT (tenant_id, client_id) DO NOTHING RETURNING id`,
    [t, farmId, zoneId, alertId, followsId, input.clientId, kind, sample?.seed ?? null, sample?.pool ?? null, sample?.poolDigest ?? null, input.assignTo, by]);
  if (!made) return { again: await byClientId(c, t, input.clientId) };
  return { visit: await visitById(c, t, farmId, made.id, ['observed']) };
}

// Before anything else: a client id already used. On this farm it is the same visit sent
// again; elsewhere it is refused (ids are made by the device, so this is a fault).
async function seenBefore(c, t, farmId, clientId, origins) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('field-visit:' || $1, 0))`, [`${t}:${clientId}`]);
  const v = await byClientId(c, t, clientId);
  if (!v) return null;
  return v.farm_id === farmId && origins.includes(v.origin) ? { again: v } : { error: 'client_id_used' };
}

function answerMade(req, res, farmId, out, audit) {
  if (out === null) return notFound(res);
  if (out.error === 'client_id_used') return conflict(res, 'client_id_used');
  if (out.error) return badReq(res, out.error);
  const visit = out.shaped;
  if (out.fresh) {
    recordAudit({ req, action: 'farm.visit.created', resource: 'farm.field_visit', resourceId: visit.id, payload: { farm_id: farmId, zone_id: visit.zone_id, kind: visit.kind, ...audit(visit) } });
    return created(res, visit);
  }
  ok(res, visit);
}

async function create(req, res, { farmId }) {
  if (!rf2On()) return off(res);
  const body = await readJson(req);
  const { input, error } = readCreate(body, { sample: false });
  if (error) return badReq(res, error);
  const kinds = input.alertId ? await readableKinds(req, farmId) : [];
  const t = req.tenant.id;
  const origins = await originsFor(t);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const seen = await seenBefore(c, t, farmId, input.clientId, origins);
    if (seen?.error) return seen;
    if (seen?.again) return { fresh: false, shaped: (await shapeAll(c, t, farmId, [seen.again]))[0] };
    const { rows: [zone] } = await c.query('SELECT id FROM farm.zone WHERE id = $1 AND farm_id = $2 AND tenant_id = $3', [input.zoneId, farmId, t]);
    if (!zone) return null;
    if (input.alertId) {
      const { rows: [a] } = await c.query(
        'SELECT id, zone_id FROM farm.alert WHERE id = $1 AND farm_id = $2 AND tenant_id = $3 AND category = ANY($4::text[])', [input.alertId, farmId, t, kinds]);
      if (!a) return null;
      if (a.zone_id && a.zone_id !== zone.id) return { error: 'alert_is_about_another_zone' };
    }
    if (input.followsId && !(await visitById(c, t, farmId, input.followsId, origins))) return null;
    const made = await insertVisit(c, req, { t, farmId, input, kind: 'requested', zoneId: zone.id, alertId: input.alertId, followsId: input.followsId });
    if (made.error) return made;
    const row = made.visit ?? made.again;
    return { fresh: !!made.visit, shaped: (await shapeAll(c, t, farmId, [row]))[0] };
  });
  return answerMade(req, res, farmId, out, (v) => ({ alert_id: v.alert_id, follows_id: v.follows_id }));
}

async function sample(req, res, { farmId }) {
  if (!rf2On()) return off(res);
  const body = await readJson(req);
  const { input, error } = readCreate(body, { sample: true });
  if (error) return badReq(res, error);
  const t = req.tenant.id;
  const origins = await originsFor(t);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const seen = await seenBefore(c, t, farmId, input.clientId, origins);
    if (seen?.error) return seen;
    if (seen?.again) return { fresh: false, shaped: (await shapeAll(c, t, farmId, [seen.again]))[0] };
    // Quiet zones: no open or acknowledged alert of any kind, and no visit still open.
    const { rows } = await c.query(
      `SELECT z.id FROM farm.zone z
        WHERE z.farm_id = $1 AND z.tenant_id = $2
          AND NOT EXISTS (SELECT 1 FROM farm.alert a WHERE a.zone_id = z.id AND a.tenant_id = $2 AND a.status IN ('open', 'ack'))
          AND NOT EXISTS (SELECT 1 FROM farm.field_visit v WHERE v.zone_id = z.id AND v.tenant_id = $2 AND v.finding IS NULL AND v.origin = 'observed')
        LIMIT 5000`, [farmId, t]);
    const seed = randomBytes(16).toString('hex');
    const pick = pickSample(rows.map((r) => r.id), seed);
    if (!pick) return { error: 'no_unflagged_zone' };
    const made = await insertVisit(c, req, { t, farmId, input, kind: 'sample', zoneId: pick.zoneId, sample: { seed, pool: pick.pool, poolDigest: pick.poolDigest } });
    if (made.error) return made;
    const row = made.visit ?? made.again;
    return { fresh: !!made.visit, shaped: (await shapeAll(c, t, farmId, [row]))[0] };
  });
  if (out?.error === 'no_unflagged_zone') return conflict(res, 'no_unflagged_zone');
  return answerMade(req, res, farmId, out, (v) => ({ sample: v.sample }));
}

// --- recording one part of a visit -----------------------------------------------

async function record(req, res, { farmId, visitId, step }) {
  if (!rf2On()) return off(res);
  const body = await readJson(req);
  const read = readStep(step, body, Date.now());
  if (read.error === 'unknown_step') return notFound(res);
  if (read.error) return badReq(res, read.error);
  const { input } = read;
  const t = req.tenant.id; const by = actor(req);
  const origins = await originsFor(t);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const v = await visitById(c, t, farmId, visitId, origins, true);
    if (!v) return null;
    const shaped = async (row) => (await shapeAll(c, t, farmId, [row]))[0];
    if (isSame(v, step, input, by)) return { changed: false, visit: await shaped(v) };
    if (input.version !== v.version) return { conflict: 'stale_version', visit: await shaped(v) };
    const why = blocked(v, step);
    if (why) return { conflict: why, visit: await shaped(v) };
    if (step === 'acknowledge' && !isOperator(req) && String(v.assigned_to).toLowerCase() !== String(by ?? '').toLowerCase()) return { refused: 'only_the_assignee' };
    if (step === 'assign' && input.userId && !(await assignable(c, t, farmId, input.userId))) return { bad: 'not_assignable' };
    const cols = columnsFor(step, input, by);
    const names = Object.keys(cols);
    const params = [];
    const sets = names.map((k) => {
      if (cols[k] === NOW) return `${k} = now()`;
      params.push(cols[k]);
      return `${k} = $${params.length + 2}`;
    });
    const { rows: [after] } = await c.query(
      `UPDATE farm.field_visit v SET ${sets.join(', ')}, version = v.version + 1, updated_at = now()
        WHERE v.id = $1 AND v.tenant_id = $2 RETURNING ${COLS}`, [v.id, t, ...params]);
    // What was there before, for the audit log. Words people wrote are not copied there.
    const was = Object.fromEntries(names.filter((k) => k !== 'finding_note' && k !== 'action_text').map((k) => [k, v[k] ?? null]));
    if (Object.hasOwn(cols, 'finding_note')) was.had_note = !!v.finding_note;
    if (Object.hasOwn(cols, 'action_text')) was.had_action = !!v.action_text;
    return { changed: true, visit: await shaped(after), was };
  });
  if (out === null) return notFound(res);
  if (out.refused) return forbid(res, out.refused);
  if (out.bad) return badReq(res, out.bad);
  if (out.conflict) return conflict(res, out.conflict, out.visit);
  if (out.changed) {
    recordAudit({ req, action: `farm.visit.${step}`, resource: 'farm.field_visit', resourceId: visitId,
      payload: { farm_id: farmId, zone_id: out.visit.zone_id, version: out.visit.version, was: out.was } });
  }
  ok(res, { changed: out.changed, visit: out.visit });
}

const CAP = 'action-cards';
export const visitRoutes = [
  { method: 'GET', path: '/farm/farms/:farmId/visits', capability: CAP, reading: true, needs: 'view', handler: list },
  { method: 'GET', path: '/farm/farms/:farmId/visits/people', capability: CAP, reading: true, needs: 'alerts', handler: people },
  { method: 'GET', path: '/farm/farms/:farmId/visits/export', capability: CAP, reading: true, needs: 'reports', handler: exportAll },
  { method: 'POST', path: '/farm/farms/:farmId/visits', capability: CAP, needs: 'alerts', handler: create },
  { method: 'POST', path: '/farm/farms/:farmId/visits/sample', capability: CAP, needs: 'alerts', handler: sample },
  { method: 'PUT', path: '/farm/farms/:farmId/visits/:visitId/:step(slug)', capability: CAP, needs: 'alerts', handler: record },
];
