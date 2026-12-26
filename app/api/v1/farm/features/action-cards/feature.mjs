// =============================================================================
// action-cards: what to check about an alert, who checked it, and what is at stake.
// -----------------------------------------------------------------------------
//   GET  /farm/farms/:farmId/action-cards                      a card for each live alert
//   PUT  /farm/farms/:farmId/action-cards/:alertId/steps/:step { done: true|false }
//   POST /farm/farms/:farmId/action-cards/:alertId/notes       { text }
//   PUT  /farm/farms/:farmId/action-cards/value                { zone_id: id|null, value_per_acre: dollars|null }
//
// Field visits (RF2, behind FARM_RF2=1) are part of this feature too: visits.mjs. They
// use the same capability and leave everything above as it was.
//
// A card is worked out when it is asked for: the checklist for the alert's kind
// (checklists.mjs), the ticks and notes people left, and what is at stake (rules.mjs).
// Nothing is stored until someone ticks, writes or enters a figure.
//
// A card carries nothing of the alert but its id. The alert's words come from the
// platform's own alert list, which decides what a customer may read, so the screen
// shows a card only next to an alert that list returned.
//
// Only the platform's own kinds of alert get a card (MADE_BY in checklists.mjs), and
// only for a customer who may read that kind. An alert raised by another feature gets
// no card, and ticks and notes on it are refused with 404, because the kit cannot yet
// say who may read it.
// =============================================================================

import { ok, created, badReq, notFound, send, readBody, withTenantConn, farmOf, access, actor, recordAudit, UUID_RE } from '../../kit.mjs';
import { card, isRepeat, kindsByCapability, stepOf, readNote, readValue, MAX_NOTES } from './rules.mjs';
import { visitRoutes } from './visits.mjs';
import { rf2On } from '../_rf2/shared.mjs';

const CAP = 'action-cards';
const BODY = { limit: 8 * 1024 };
const MAX_CARDS = 200;    // the same as the platform's alert list

// A person's name as their colleagues see it. Staff are not named; someone who has
// left the account comes back as NULL, and the screen says so.
const who = (col) => `CASE WHEN ${col} IS NULL OR 'platform:admin' = ANY(u.roles) THEN 'Report.Farm staff' ELSE u.display_name END`;
const person = (col) => `LEFT JOIN iam.user_profile u ON u.id = ${col} AND u.tenant_id = $1`;

// → the kinds of alert this customer may read on this farm and that get a card.
// Asked before the transaction opens, so a request never waits for a second connection.
// When the kit can say which kinds other features' alerts are and who may read them,
// add those here and they get the general list.
async function readableKinds(req, farmId) {
  const byCap = Object.entries(kindsByCapability());
  const answers = await Promise.all(byCap.map(([cap]) => access(req, cap, { farmId, reading: true })));
  return byCap.flatMap(([, kinds], i) => (answers[i] === 'ok' ? kinds : []));
}

// → { id, category, live } for an alert on this farm that the customer may read, or null
async function alertOf(c, tenantId, farmId, alertId, kinds) {
  const { rows: [a] } = await c.query(
    `SELECT id, category, status IN ('open', 'ack') AS live FROM farm.alert
      WHERE id = $1 AND farm_id = $2 AND tenant_id = $3 AND category = ANY($4::text[])`, [alertId, farmId, tenantId, kinds]);
  return a ?? null;
}

const closed = (res) => send(res, 409, { success: false, error: 'alert_closed' });

async function show(req, res, { farmId }) {
  const kinds = await readableKinds(req, farmId);
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const { rows } = await c.query(
      `SELECT a.id, a.category, a.zone_id, (ST_Area(z.geom) / 4046.8564)::float8 AS zone_acres
         FROM farm.alert a LEFT JOIN farm.zone z ON z.id = a.zone_id AND z.tenant_id = a.tenant_id
        WHERE a.tenant_id = $1 AND a.farm_id = $2 AND a.status IN ('open', 'ack') AND a.category = ANY($3::text[])
        ORDER BY a.created_at DESC, a.id LIMIT ${MAX_CARDS + 1}`, [t, farmId, kinds]);
    // More open alerts than cards: the oldest have none, and the screen says so.
    const more = rows.length > MAX_CARDS;
    const alerts = rows.slice(0, MAX_CARDS);
    if (!alerts.length) return { cards: [], more };
    const ids = alerts.map((a) => a.id);
    const { rows: ticks } = await c.query(
      `SELECT s.alert_id, s.step, s.done_at AS at, ${who('s.done_by')} AS "by"
         FROM farm.action_card_step s ${person('s.done_by')}
        WHERE s.tenant_id = $1 AND s.alert_id = ANY($2::uuid[])`, [t, ids]);
    const { rows: notes } = await c.query(
      `SELECT n.alert_id, n.id, n.body AS text, n.written_at AS at, ${who('n.written_by')} AS "by"
         FROM farm.action_card_note n ${person('n.written_by')}
        WHERE n.tenant_id = $1 AND n.alert_id = ANY($2::uuid[]) ORDER BY n.written_at, n.id`, [t, ids]);
    const { rows: values } = await c.query(
      `SELECT v.zone_id, v.usd_per_acre::float8 AS usd_per_acre, v.updated_at AS entered_at, ${who('v.updated_by')} AS entered_by
         FROM farm.action_card_value v ${person('v.updated_by')}
        WHERE v.tenant_id = $1 AND v.farm_id = $2`, [t, farmId]);
    const farmValue = values.find((v) => v.zone_id === null) ?? null;
    return {
      cards: alerts.map((a) => card(a, {
        ticks: ticks.filter((x) => x.alert_id === a.id), notes: notes.filter((x) => x.alert_id === a.id),
        zoneValue: (a.zone_id && values.find((v) => v.zone_id === a.zone_id)) || null, farmValue,
      })),
      more,
    };
  });
  if (out === null) return notFound(res);
  ok(res, out);
}

// Ticking twice keeps the first person and time. Unticking something not ticked is fine.
async function tick(req, res, { farmId, alertId, step }) {
  const body = await readBody(req, BODY);
  if (!body || typeof body !== 'object' || typeof body.done !== 'boolean') return badReq(res, 'done_must_be_true_or_false');
  const kinds = await readableKinds(req, farmId);
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    const a = await alertOf(c, t, farmId, alertId, kinds);
    if (!a) return 'missing';
    if (!a.live) return 'closed';
    if (!stepOf(a.category, step)) return 'unknown_step';
    const { rows } = body.done
      ? await c.query(
        `INSERT INTO farm.action_card_step (alert_id, step, tenant_id, farm_id, done_by) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (alert_id, step) DO NOTHING RETURNING done_at`, [alertId, step, t, farmId, actor(req)])
      : await c.query(
        `DELETE FROM farm.action_card_step WHERE alert_id = $1 AND step = $2 AND tenant_id = $3 RETURNING done_by, done_at`, [alertId, step, t]);
    return { changed: rows.length > 0, was: body.done ? null : rows[0] ?? null };
  });
  if (out === 'missing') return notFound(res);
  if (out === 'closed') return closed(res);
  if (out === 'unknown_step') return badReq(res, 'unknown_step');
  if (out.changed) {
    recordAudit({ req, action: body.done ? 'farm.action_card.step_done' : 'farm.action_card.step_cleared', resource: 'farm.alert', resourceId: alertId,
      payload: { step, ...(out.was ? { was_done_by: out.was.done_by, was_done_at: out.was.done_at } : {}) } });
  }
  ok(res, { step, done: body.done, changed: out.changed });
}

async function note(req, res, { farmId, alertId }) {
  const body = await readBody(req, BODY);
  const { text, error } = readNote(body && typeof body === 'object' ? body.text : undefined);
  if (error) return badReq(res, error);
  const kinds = await readableKinds(req, farmId);
  const t = req.tenant.id; const by = actor(req);
  const out = await withTenantConn(req, async (c) => {
    const a = await alertOf(c, t, farmId, alertId, kinds);
    if (!a) return 'missing';
    if (!a.live) return 'closed';
    // One writer at a time per card, so a double click cannot slip past the check below.
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('action-card:' || $1, 0))`, [alertId]);
    const { rows: [last] } = await c.query(
      `SELECT id, body, written_by FROM farm.action_card_note WHERE tenant_id = $1 AND alert_id = $2 ORDER BY written_at DESC, id DESC LIMIT 1`, [t, alertId]);
    if (isRepeat(last, text, by)) return { id: last.id, added: false };
    const { rows: [n] } = await c.query('SELECT count(*)::int AS n FROM farm.action_card_note WHERE tenant_id = $1 AND alert_id = $2', [t, alertId]);
    if (n.n >= MAX_NOTES) return 'full';
    const { rows: [made] } = await c.query(
      `INSERT INTO farm.action_card_note (tenant_id, farm_id, alert_id, body, written_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [t, farmId, alertId, text, by]);
    return { id: made.id, added: true };
  });
  if (out === 'missing') return notFound(res);
  if (out === 'closed') return closed(res);
  if (out === 'full') return badReq(res, 'too_many_notes');
  if (!out.added) return ok(res, out);
  recordAudit({ req, action: 'farm.action_card.note_added', resource: 'farm.alert', resourceId: alertId, payload: { note_id: out.id } });
  created(res, out);
}

// The customer's own value per acre, for one zone or (zone_id null) for the farm.
async function setValue(req, res, { farmId }) {
  const body = await readBody(req, BODY);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return badReq(res, 'invalid_body');
  const zoneId = body.zone_id ?? null;
  if (zoneId !== null && (typeof zoneId !== 'string' || !UUID_RE.test(zoneId))) return badReq(res, 'invalid_zone_id');
  const { value, error } = readValue(body.value_per_acre);
  if (error) return badReq(res, error);
  const t = req.tenant.id;
  const changed = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    if (zoneId) {
      const { rows } = await c.query('SELECT 1 FROM farm.zone WHERE id = $1 AND farm_id = $2 AND tenant_id = $3', [zoneId, farmId, t]);
      if (!rows.length) return null;
    }
    if (value === null) {
      const { rowCount } = await c.query(
        `DELETE FROM farm.action_card_value WHERE tenant_id = $1 AND farm_id = $2 AND zone_id IS NOT DISTINCT FROM $3::uuid`, [t, farmId, zoneId]);
      return rowCount > 0;
    }
    // Saving the same figure again changes nothing, also not who entered it or when.
    const { rowCount } = await c.query(
      `INSERT INTO farm.action_card_value AS v (tenant_id, farm_id, zone_id, usd_per_acre, updated_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT ${zoneId ? '(zone_id) WHERE zone_id IS NOT NULL' : '(farm_id) WHERE zone_id IS NULL'}
       DO UPDATE SET usd_per_acre = EXCLUDED.usd_per_acre, updated_by = EXCLUDED.updated_by, updated_at = now()
        WHERE v.usd_per_acre IS DISTINCT FROM EXCLUDED.usd_per_acre`, [t, farmId, zoneId, value, actor(req)]);
    return rowCount > 0;
  });
  if (changed === null) return notFound(res);
  if (changed) recordAudit({ req, action: 'farm.action_card.value_set', resource: 'farm.farm_profile', resourceId: farmId, payload: { zone_id: zoneId, usd_per_acre: value } });
  ok(res, { zone_id: zoneId, value_per_acre: value, changed });
}

export default {
  name: CAP,
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/action-cards', capability: CAP, reading: true, needs: 'view', handler: show },
    { method: 'PUT', path: '/farm/farms/:farmId/action-cards/:alertId/steps/:step(slug)', capability: CAP, needs: 'alerts', handler: tick },
    { method: 'POST', path: '/farm/farms/:farmId/action-cards/:alertId/notes', capability: CAP, needs: 'alerts', handler: note },
    { method: 'PUT', path: '/farm/farms/:farmId/action-cards/value', capability: CAP, needs: 'alerts', handler: setValue },
    // Field visits are added only with FARM_RF2=1; off, they are not there at all (404).
    ...(rf2On() ? visitRoutes : []),
  ],
};
