// =============================================================================
// fix-check: "Did the fix work?" Compares a zone's greenness before and after an action.
// -----------------------------------------------------------------------------
//   GET    /farm/farms/:farmId/fix-check             the actions, each with what can be said
//   POST   /farm/farms/:farmId/fix-check             {zone_id, acted_on, what}  record one
//   DELETE /farm/farms/:farmId/fix-check/:actionId   take one off the list
//
// An action is also recorded when an alert on a zone is closed as "dealt with".
// Only the action is stored. What can be said about it is worked out from the zone's
// checked readings every time it is shown: rules.mjs decides, and words it.
// =============================================================================

import {
  withTenantConn, readBody, ok, created, badReq, notFound, recordAudit, access, actor, UUID_RE,
  farmOf, zonesOf, cropHealthByZone, checkSeries,
} from '../../kit.mjs';
import { judge, describe, isDay, plusDays, dayIn, cleanWhat, clip, CAVEAT, MAX_WHAT, OLDEST_DAYS } from './rules.mjs';

const CAP = 'fix-check';
const LIST = 100;   // the newest actions shown for one farm
const today = () => new Date().toISOString().slice(0, 10);

const COLUMNS = `a.id, a.zone_id, a.acted_on::text AS acted_on, a.what, (a.alert_id IS NOT NULL) AS from_alert`;

// Action rows → what the page shows. No people's names and no ids but the action's and the zone's.
async function shape(c, tenantId, farmId, rows, zones) {
  if (!rows.length) return [];
  const names = new Map(zones.map((z) => [z.id, z.name]));
  const readings = new Map((await cropHealthByZone(c, { tenantId, farmId })).map((z) => [z.zone_id, z.readings]));
  const now = today();
  return rows.map((a) => {
    const check = judge(readings.get(a.zone_id) ?? [], a.acted_on, now, checkSeries);
    return { ...a, zone_name: names.get(a.zone_id) ?? null, check: { ...check, ...describe(check, a.acted_on, { today: now, fromAlert: a.from_alert }) } };
  });
}

async function list(req, res, { farmId }) {
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;   // not this customer's farm
    const zones = await zonesOf(c, farmId, req.tenant.id);
    const { rows } = await c.query(
      `SELECT ${COLUMNS} FROM farm.fix_check_action a
        WHERE a.farm_id = $1 AND a.tenant_id = $2 AND a.removed_at IS NULL
        ORDER BY a.acted_on DESC, a.created_at DESC, a.id LIMIT ${LIST + 1}`, [farmId, req.tenant.id]);
    return {
      zones: zones.map(({ id, name }) => ({ id, name })),
      actions: await shape(c, req.tenant.id, farmId, rows.slice(0, LIST), zones),
      more: rows.length > LIST,
      caveat: CAVEAT,
      limits: { what: MAX_WHAT, earliest: plusDays(today(), -OLDEST_DAYS), latest: plusDays(today(), 1) },
    };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

async function add(req, res, { farmId }) {
  const body = await readBody(req).catch(() => undefined);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return badReq(res, 'invalid_body');
  const { zone_id: zoneId, acted_on: on } = body;
  if (typeof zoneId !== 'string' || !UUID_RE.test(zoneId)) return badReq(res, 'invalid_zone_id');
  if (!isDay(on)) return badReq(res, 'invalid_acted_on');
  // A day ahead is allowed: the farm's day can be ahead of the server's.
  if (on > plusDays(today(), 1)) return badReq(res, 'acted_on_in_future');
  if (on < plusDays(today(), -OLDEST_DAYS)) return badReq(res, 'acted_on_too_old');
  const what = cleanWhat(body.what);
  if (!what) return badReq(res, 'invalid_what');

  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    const zones = await zonesOf(c, farmId, req.tenant.id);
    const { rows: [zone] } = await c.query(
      'SELECT id FROM farm.zone WHERE id = $1 AND farm_id = $2 AND tenant_id = $3', [zoneId.toLowerCase(), farmId, req.tenant.id]);
    if (!zone) return null;   // not a zone of this farm
    // Saving the same entry twice gives the first one back.
    const { rows: fresh } = await c.query(
      `INSERT INTO farm.fix_check_action AS a (tenant_id, farm_id, zone_id, acted_on, what, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING ${COLUMNS}`,
      [req.tenant.id, farmId, zone.id, on, what, actor(req)]);
    const rows = fresh.length ? fresh : (await c.query(
      `SELECT ${COLUMNS} FROM farm.fix_check_action a
        WHERE a.zone_id = $1 AND a.tenant_id = $2 AND a.acted_on = $3 AND md5(a.what) = md5($4) AND a.alert_id IS NULL AND a.removed_at IS NULL`,
      [zone.id, req.tenant.id, on, what])).rows;
    if (!rows.length) throw new Error('fix-check: the action was neither saved nor found');
    return { fresh: fresh.length > 0, action: (await shape(c, req.tenant.id, farmId, rows, zones))[0] };
  });
  if (!out) return notFound(res);
  if (!out.fresh) return ok(res, out.action);
  recordAudit({ req, action: 'farm.fix_check.add', resource: 'farm.fix_check_action', resourceId: out.action.id,
    payload: { farm_id: farmId, zone_id: out.action.zone_id, acted_on: on } });
  created(res, out.action);
}

// Removing twice is harmless. The row stays, marked as removed.
async function remove(req, res, { farmId, actionId }) {
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    const { rows: [a] } = await c.query(
      'SELECT removed_at FROM farm.fix_check_action WHERE id = $1 AND farm_id = $2 AND tenant_id = $3 FOR UPDATE', [actionId, farmId, req.tenant.id]);
    if (!a) return null;
    if (!a.removed_at) await c.query('UPDATE farm.fix_check_action SET removed_at = now() WHERE id = $1 AND tenant_id = $2', [actionId, req.tenant.id]);
    return { fresh: !a.removed_at };
  });
  if (!out) return notFound(res);
  if (out.fresh) recordAudit({ req, action: 'farm.fix_check.remove', resource: 'farm.fix_check_action', resourceId: actionId, payload: { farm_id: farmId } });
  ok(res, { id: actionId, removed: true });
}

// An alert on a zone was closed as "dealt with": that is an action, on the day it was
// closed. Every customer's events arrive here, and an event can arrive twice.
async function alertClosed(e) {
  const p = e.payload ?? {};
  if (p.status !== 'resolved' || p.close_reason !== 'dealt_with') return;
  if (![e.tenant_id, e.farm_id, p.alert_id, p.zone_id].every((id) => UUID_RE.test(String(id ?? '')))) return;   // an alert with no zone
  const req = { tenant: { id: e.tenant_id } };
  const allowed = await access(req, CAP, { farmId: e.farm_id });
  if (allowed === 'check_failed') throw new Error('fix-check: could not ask whether the customer has it');   // try again later
  if (allowed !== 'ok') return;
  await withTenantConn(req, async (c) => {
    // Ask the alert itself: it may have changed since the event, and its zone may be gone.
    const { rows: [a] } = await c.query(
      `SELECT a.title, a.close_note, a.closed_at, a.closed_by, f.timezone
         FROM farm.alert a
         JOIN farm.farm_profile f ON f.id = a.farm_id AND f.tenant_id = a.tenant_id
         JOIN farm.zone z ON z.id = a.zone_id AND z.farm_id = a.farm_id AND z.tenant_id = a.tenant_id
        WHERE a.id = $1 AND a.tenant_id = $2 AND a.farm_id = $3 AND a.zone_id = $4
          AND a.status = 'resolved' AND a.close_reason = 'dealt_with'`, [p.alert_id, e.tenant_id, e.farm_id, p.zone_id]);
    if (!a) return;
    // The person's own words, cut on a word when longer than we keep; else the alert's title.
    const what = clip(a.close_note) ?? clip(`Dealt with: ${a.title ?? ''}`) ?? 'Closed an alert as dealt with';
    await c.query(
      `INSERT INTO farm.fix_check_action (tenant_id, farm_id, zone_id, acted_on, what, alert_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
      [e.tenant_id, e.farm_id, p.zone_id, dayIn(a.timezone, a.closed_at ?? e.created_at), what, p.alert_id, a.closed_by]);
  });
}

export default {
  name: CAP,
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/fix-check', capability: CAP, reading: true, needs: 'view', handler: list },
    { method: 'POST', path: '/farm/farms/:farmId/fix-check', capability: CAP, needs: 'alerts', handler: add },
    { method: 'DELETE', path: '/farm/farms/:farmId/fix-check/:actionId', capability: CAP, needs: 'alerts', handler: remove },
  ],
  on: { 'alert.updated.v1': alertClosed },
};
