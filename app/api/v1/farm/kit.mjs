// =============================================================================
// farm/kit.mjs: what feature modules are built from.
// -----------------------------------------------------------------------------
// Features import from here and from their own folder, not from deep paths, so the
// inside of the platform can change without breaking them.
//
// Every query runs through withTenantConn(req, fn) and carries `tenant_id = $n`
// itself. A worker or event handler has no request: use { tenant: { id } }.
// =============================================================================

import { acrossAccount, q, withTenantConn } from '../db/pool.mjs';
import { UUID_RE } from './gate.mjs';
import { queueAlertEmails } from './alert-emails.mjs';
import * as land from './land/land.mjs';

export { q, withTenantConn };
// Inside withTenantConn: acrossAccount(c, () => c.query(...)) counts every farm of the account,
// also for someone who sees one supplier's. For allowances and limits only: return counts, never rows.
export { acrossAccount };
export { UUID_RE };
export { readBody, ok, created, badReq, notFound, forbid, send } from '../http.mjs';
export { recordAudit } from '../audit.mjs';
// Clears the cached account rows, so a status change (suspend, reopen) takes effect at once.
export { invalidateTenantCache } from '../middleware/tenant.mjs';
export { access, isOperator, planFor } from '../platform/catalogue.mjs';
export { hold, settle } from '../billing/credits.mjs';
export { cropHealthByZone } from './crop-readings.mjs';
export { checkSeries, summarize } from './crop-series.mjs';
// For a feature's `emails`: renderEmail({ subject, preheader, eyebrow, title, blocks, cta, footerNote }) → { subject, html, text }
export { renderEmail } from '../email/template.mjs';

// The supplier this request is limited to, or null for the whole account. The database
// already hides other suppliers' farms; use it to refuse what would mislead (supplier-scope.mjs).
export { scopeOf } from './supplier-scope.mjs';

export const ACRES_PER_HA = 2.4710538;

// The signed-in person's id, or null for staff tokens and workers.
export const actor = (req) => (UUID_RE.test(String(req?.user?.sub ?? '')) ? req.user.sub : null);

// → { id, name, crops, acres, lat, lon } or null. lat/lon are the farm's middle, rounded
// to about a kilometre, which is as exact as anything sent to an outside service may be.
export async function farmOf(c, farmId, tenantId) {
  const { rows: [f] } = await c.query(
    `SELECT f.id, f.name, f.crops, f.status, COALESCE(f.total_area_ha * ${ACRES_PER_HA}, ST_Area(f.boundaries) / 4046.8564)::float8 AS acres,
            round(ST_Y(p)::numeric, 2)::float8 AS lat, round(ST_X(p)::numeric, 2)::float8 AS lon
       FROM farm.farm_profile f
       LEFT JOIN LATERAL (SELECT COALESCE(ST_Centroid(f.boundaries::geometry),
              (SELECT ST_Centroid(ST_Collect(z.geom::geometry)) FROM farm.zone z WHERE z.farm_id = f.id AND z.tenant_id = f.tenant_id)) AS p) x ON true
      WHERE f.id = $1 AND f.tenant_id = $2`, [farmId, tenantId]);
  return f ?? null;
}

// → [{ id, name, type, intent, acres }], oldest first
export async function zonesOf(c, farmId, tenantId) {
  const { rows } = await c.query(
    `SELECT id, name, type, intent, (ST_Area(geom) / 4046.8564)::float8 AS acres FROM farm.zone
      WHERE farm_id = $1 AND tenant_id = $2 ORDER BY created_at, id LIMIT 500`, [farmId, tenantId]);
  return rows;
}

// The earliest date the customer's plan lets them see readings from (its history_years),
// as 'YYYY-MM-DD', or null when the plan shows everything. cropHealthByZone already
// leaves older readings out. A feature that reads farm.observation itself must leave
// them out too: add `AND acquired_at >= (SELECT platform.history_from($n))` with $n the
// tenant id, or drop what is older than this. Older readings are kept, not deleted:
// a larger plan shows them again.
export async function historyFrom(c, tenantId) {
  const { rows: [h] } = await c.query(
    `SELECT CASE WHEN f = '-infinity' THEN NULL ELSE to_char(f AT TIME ZONE 'UTC', 'YYYY-MM-DD') END AS d
       FROM platform.history_from($1) f`, [tenantId]);
  return h?.d ?? null;
}

// Soil, crop history and slope per outline: [{ id, soil, crops, terrain }], each part
// { data } | { none } | { failed } | null. Shapes are in land/sources.mjs.
export const landOf = (c, farmId, tenantId) => land.profiles(c, farmId, tenantId);

// The stored hourly forecast when it is fresh: { tz, issued_at, lat, lon, hours } or null.
// An hour: { t, temp_c, rh, wind_kmh, gust_kmh, pop, rain_mm }; any value may be null.
export async function forecastOf(c, farmId, tenantId) {
  const { rows: [w] } = await c.query(
    `SELECT tz, issued_at, lat, lon, hours FROM farm.weather_forecast
      WHERE farm_id = $1 AND tenant_id = $2 AND supported AND fetched_at > now() - interval '12 hours'`, [farmId, tenantId]);
  return w ?? null;
}

// For workers: the farms whose customer may use a capability right now.
export async function farmsWith(capability, limit = 1000) {
  const { rows } = await q(
    `SELECT f.id AS "farmId", f.tenant_id AS "tenantId" FROM farm.farm_profile f
       JOIN iam.tenant t ON t.id = f.tenant_id AND t.status IN ('active', 'trial')
      WHERE f.status = 'active' AND platform.access($1, f.tenant_id, f.id, false, false) = 'ok'
      ORDER BY f.created_at LIMIT $2`, [capability, limit]);
  return rows;
}

// The alert kinds of `kinds` whose emails are switched off. A kind with its own switch
// (platform.alert_kind_email, 691) is emailed only while that switch is on; a kind without
// one is emailed as it always was. The switch is the operator's, on the control page.
export async function quietKinds(c, kinds) {
  if (!kinds.length) return new Set();
  const { rows } = await c.query('SELECT kind FROM platform.alert_kind_email WHERE kind = ANY($1::text[]) AND NOT emails', [kinds]);
  return new Set(rows.map((r) => r.kind));
}

// Raises alerts for one farm and emails the people who get alert emails, once, in the
// same transaction. Each alert: { category, severity: 'high'|'medium', title, summary,
// zoneId?, evidence?, dedupKey }. A dedupKey already used on this farm is skipped, so
// running again changes nothing. `note` is the email's closing line.
// Every alert is shown on screen. It is also emailed unless `email: false` is passed, or
// its category has an email switch that is off (quietKinds). An alert raised while its
// email was off is not emailed later when the switch goes on.
// The categories must be listed in the feature's alertKinds. → how many were new
export async function raiseAlerts(c, { tenantId, farmId, note = null, email = true }, alerts) {
  for (const a of alerts) if (!a.dedupKey || !a.category || !a.title) throw new Error('an alert needs a category, a title and a dedupKey');
  const quiet = email ? await quietKinds(c, [...new Set(alerts.map((a) => a.category))]) : null;
  const mailed = (a) => email && !quiet.has(a.category);
  const fresh = [];
  for (const a of alerts) {
    const { rows } = await c.query(
      `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, evidence, channels, dedup_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::text[], $10) ON CONFLICT (farm_id, dedup_key) DO NOTHING RETURNING id`,
      [tenantId, farmId, a.zoneId ?? null, a.severity === 'high' ? 'high' : 'medium', a.category, a.title, a.summary ?? null,
        JSON.stringify(a.evidence ?? {}), mailed(a) ? ['email'] : [], a.dedupKey]);
    if (rows.length) fresh.push(a);
  }
  const tell = fresh.filter(mailed);
  if (tell.length) {
    const { rows: [farm] } = await c.query('SELECT name FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, tenantId]);
    await queueAlertEmails(c, tenantId, { farm: farm.name, farmId, alerts: tell, kind: 'other', note });
  }
  return fresh.length;
}

// Closes a live alert the way the platform does when the cause is over.
export const closeAlert = (c, { tenantId, alertId, reason = 'passed' }) => c.query(
  `UPDATE farm.alert SET status = 'resolved', close_reason = $3, closed_at = now(), updated_at = now()
    WHERE id = $1 AND tenant_id = $2 AND status IN ('open', 'ack')`, [alertId, tenantId, reason]);

// Queues an email to people in the account, in the caller's transaction. `to` is
// 'owners', 'managers' (managers and owners) or a list of user ids. `template` is a key
// of the feature's `emails`. Outside addresses are never mailed. An email about one farm
// passes its `farmId`: people limited to another supplier's farms are then left out.
// → how many were queued
export async function queueEmail(c, tenantId, { template, vars, to, farmId = null }) {
  const who = Array.isArray(to) ? 'u.id = ANY($3::uuid[])'
    : to === 'owners' ? `'account:owner' = ANY(u.roles) AND $3::text IS NULL`
    : to === 'managers' ? `u.roles && ARRAY['account:owner','alert:manage'] AND $3::text IS NULL` : null;
  if (!who) throw new Error('queueEmail: `to` must be owners, managers or user ids');
  const { rowCount } = await c.query(
    `INSERT INTO email.outbox (tenant_id, kind, recipient_email, recipient_user_id, payload)
     SELECT $1, 'feature', u.email, u.id, $2::jsonb FROM iam.user_profile u
      WHERE u.tenant_id = $1 AND u.status = 'active' AND NOT 'platform:admin' = ANY(u.roles) AND ${who}
        AND ($4::uuid IS NULL OR u.supplier_id IS NULL
             OR u.supplier_id = (SELECT f.supplier_id FROM farm.farm_profile f WHERE f.id = $4::uuid AND f.tenant_id = $1))`,
    [tenantId, JSON.stringify({ template_key: template, vars }), Array.isArray(to) ? to : null, farmId]);
  return rowCount;
}
