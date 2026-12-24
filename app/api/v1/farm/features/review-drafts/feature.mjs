// =============================================================================
// review-drafts: notifications Report.Farm WOULD send, held for review. Nothing is sent.
// -----------------------------------------------------------------------------
//   GET  /farm/farms/:farmId/review-drafts                 the drafts, newest first
//   POST /farm/farms/:farmId/review-drafts/refresh         build drafts now from open alerts
//   POST /farm/farms/:farmId/review-drafts/:draftId        {status: 'accepted'|'dismissed'}
//
// A worker (SCAN_WORKER=1) builds drafts from each farm's open alerts every 15 minutes
// with the kit's rehearsal suppression (rules.mjs): an alert older than 14 days is left
// out, and the same rule on the same zone is drafted once in 7 days. The cooldown state
// is kept per customer and farm (farm.review_draft_state) and moves in the same
// transaction as the drafts it allowed. Accepting or dismissing a draft only records the
// decision: there is no sender, no email, no webhook. Messages hold no coordinates.
// Only owners and managers decide. Every route answers 404 unless FARM_RF2=1.
// Drafts are made, and shown, from observed data only for a customer; a demo account's
// from all origins, labelled.
// Notes: docs/features/review-drafts.md.
// =============================================================================

import {
  q, withTenantConn, readBody, ok, badReq, notFound, send, recordAudit, actor, UUID_RE, farmOf, farmsWith,
} from '../../kit.mjs';
import { rf2On, visibleOrigins } from '../_rf2/shared.mjs';
import {
  digest, compose, DECISIONS, REHEARSAL_NOTE, STALE_DAYS, COOLDOWN_DAYS,
} from './rules.mjs';

const CAP = 'review-drafts';
const LIST = 100;           // newest drafts shown for one farm
const ALERTS_MAX = 2000;    // open alerts read for one farm in one run

// The origins this account may see. The tenant role may not read platform.demo_account,
// so that one question goes through the pool, with the tenant id from the signed-in
// request only (as field-watch does; reported to the platform: a GRANT would let it run
// in the tenant connection).
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);

// Every route is as if absent unless the RF2 family is switched on.
const rf2 = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));

const COLUMNS = `d.id, d.zone_id, z.name AS zone_name, d.rule, d.day::text AS day, d.severity, d.title, d.body,
  d.origin, d.status, d.decided_at`;

// Builds the drafts for one farm, inside the caller's transaction. → how many are new.
// `c` is already scoped to the customer (withTenantConn).
export async function build(c, tenantId, farmId) {
  // One run per farm at a time, so two workers cannot both pass the same cooldown.
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`review-drafts:${farmId}`]);
  const { rows: [farm] } = await c.query(
    `SELECT name, (now() AT TIME ZONE COALESCE(NULLIF(timezone, ''), 'UTC'))::date::text AS asof,
            COALESCE(NULLIF(timezone, ''), 'UTC') AS tz
       FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2`, [farmId, tenantId]);
  if (!farm) return 0;
  // Drafts are made only from what this account may see: a customer's from observed data
  // only; a demo account's from all three origins, labelled (visibleOrigins). An alert of
  // another origin is not drafted and does not move the cooldown.
  const origins = await originsFor(tenantId);
  const { rows: alerts } = await c.query(
    `SELECT * FROM (
       SELECT a.id, a.zone_id AS "zoneId", a.category AS rule, a.severity, a.title, a.summary, z.name AS "zoneName",
              a.created_at, (a.created_at AT TIME ZONE $3)::date::text AS day,
              COALESCE(CASE WHEN jsonb_typeof(a.evidence) = 'object' THEN NULLIF(a.evidence->>'origin', '') END, 'observed') AS origin
         FROM farm.alert a
         LEFT JOIN farm.zone z ON z.id = a.zone_id AND z.tenant_id = a.tenant_id
        WHERE a.tenant_id = $1 AND a.farm_id = $2 AND a.status IN ('open', 'ack')
          AND a.created_at > now() - make_interval(days => $4::int)) x
      WHERE x.origin = ANY($5::text[])
      ORDER BY x.created_at DESC, x.id LIMIT ${ALERTS_MAX}`, [tenantId, farmId, farm.tz, STALE_DAYS + 2, origins]);
  const { rows: had } = await c.query(
    'SELECT zone_key, rule, last_day::text AS last_day FROM farm.review_draft_state WHERE tenant_id = $1 AND farm_id = $2',
    [tenantId, farmId]);
  const state = new Map(had.map((r) => [`${r.zone_key}|${r.rule}`, r.last_day]));
  const byId = new Map(alerts.map((a) => [a.id, a]));
  const { drafts, state: moved } = digest(alerts, state, farm.asof, [String(tenantId), String(farmId)]);
  let fresh = 0;
  for (const d of drafts) {
    const a = byId.get(d.alertId) ?? {};
    const words = compose({ title: a.title, summary: a.summary, zoneName: a.zoneName, farmName: farm.name });
    const { rowCount } = await c.query(
      `INSERT INTO farm.review_draft (tenant_id, farm_id, zone_id, alert_id, draft_key, rule, day, severity, title, body, origin)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (tenant_id, farm_id, draft_key) DO NOTHING`,
      [tenantId, farmId, d.zoneId, d.alertId, d.key, d.rule.slice(0, 80), d.day, d.severity ? String(d.severity).slice(0, 20) : null, words.title, words.body, d.origin]);
    fresh += rowCount;
  }
  for (const [k, day] of moved) {
    const [zk, ...rest] = k.split('|');
    await c.query(
      `INSERT INTO farm.review_draft_state (tenant_id, farm_id, zone_key, rule, last_day) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, farm_id, zone_key, rule) DO UPDATE SET last_day = GREATEST(farm.review_draft_state.last_day, EXCLUDED.last_day), updated_at = now()`,
      [tenantId, farmId, zk, rest.join('|'), day]);
  }
  return fresh;
}

async function list(req, res, { farmId }) {
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    const origins = await originsFor(req.tenant.id, c);
    const { rows } = await c.query(
      `SELECT ${COLUMNS} FROM farm.review_draft d
         LEFT JOIN farm.zone z ON z.id = d.zone_id AND z.tenant_id = d.tenant_id
        WHERE d.farm_id = $1 AND d.tenant_id = $2 AND d.origin = ANY($3::text[])
        ORDER BY (d.status = 'draft') DESC, d.day DESC, d.created_at DESC, d.id LIMIT ${LIST + 1}`,
      [farmId, req.tenant.id, origins]);
    return {
      drafts: rows.slice(0, LIST),
      more: rows.length > LIST,
      sent: false,
      rehearsal: { staleDays: STALE_DAYS, cooldownDays: COOLDOWN_DAYS, note: REHEARSAL_NOTE },
    };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

async function refresh(req, res, { farmId }) {
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    return { added: await build(c, req.tenant.id, farmId) };
  });
  if (!out) return notFound(res);
  if (out.added) recordAudit({ req, action: 'farm.review_drafts.refresh', resource: 'farm.review_draft', resourceId: farmId, payload: { farm_id: farmId, added: out.added } });
  ok(res, { ...out, sent: false });
}

async function decide(req, res, { farmId, draftId }) {
  const body = await readBody(req).catch(() => undefined);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return badReq(res, 'invalid_body');
  const status = body.status;
  if (typeof status !== 'string' || !DECISIONS.includes(status)) return badReq(res, 'invalid_status');
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    const origins = await originsFor(req.tenant.id, c);
    const { rows: [d] } = await c.query(
      `SELECT status FROM farm.review_draft WHERE id = $1 AND farm_id = $2 AND tenant_id = $3 AND origin = ANY($4::text[]) FOR UPDATE`,
      [draftId, farmId, req.tenant.id, origins]);
    if (!d) return null;
    if (d.status === status) return { changed: false };
    if (d.status !== 'draft') return { refused: true };
    await c.query(
      'UPDATE farm.review_draft SET status = $1, decided_by = $2, decided_at = now() WHERE id = $3 AND tenant_id = $4',
      [status, actor(req), draftId, req.tenant.id]);
    return { changed: true };
  });
  if (!out) return notFound(res);
  if (out.refused) return send(res, 409, { success: false, error: 'already_decided' });
  const row = await withTenantConn(req, async (c) => (await c.query(
    `SELECT ${COLUMNS} FROM farm.review_draft d LEFT JOIN farm.zone z ON z.id = d.zone_id AND z.tenant_id = d.tenant_id
      WHERE d.id = $1 AND d.tenant_id = $2`, [draftId, req.tenant.id])).rows[0]);
  if (out.changed) recordAudit({ req, action: `farm.review_drafts.${status}`, resource: 'farm.review_draft', resourceId: draftId, payload: { farm_id: farmId } });
  ok(res, { ...row, sent: false });
}

// Every farm whose customer may use drafts. One failing farm does not stop the rest.
export async function runAll() {
  if (!rf2On()) return { farms: 0, added: 0, failed: 0 };
  let farms = 0; let added = 0; let failed = 0;
  for (const f of await farmsWith(CAP, 10_000)) {
    if (!UUID_RE.test(String(f.tenantId)) || !UUID_RE.test(String(f.farmId))) continue;
    try {
      added += await withTenantConn({ tenant: { id: f.tenantId } }, (c) => build(c, f.tenantId, f.farmId));
      farms += 1;
    } catch (e) {
      failed += 1;
      console.warn(`[review-drafts] a farm could not be drafted: ${e?.code ?? e?.message ?? e}`);
    }
  }
  return { farms, added, failed };
}

export default {
  name: CAP,
  // With FARM_RF2 off nothing is added, so every route answers 404 like the rest of RF2.
  routes: !rf2On() ? [] : [
    { method: 'GET', path: '/farm/farms/:farmId/review-drafts', capability: CAP, reading: true, needs: 'view', handler: rf2(list) },
    { method: 'POST', path: '/farm/farms/:farmId/review-drafts/refresh', capability: CAP, needs: 'alerts', handler: rf2(refresh) },
    { method: 'POST', path: '/farm/farms/:farmId/review-drafts/:draftId', capability: CAP, needs: 'alerts', handler: rf2(decide) },
  ],
  workers: !rf2On() ? [] : [{ name: 'draft', everyMs: 15 * 60_000, run: async () => { const n = await runAll(); if (n.failed) console.warn(`[review-drafts] ${n.failed} farm(s) could not be drafted`); } }],
};

