// =============================================================================
// farm/change-alerts.mjs: zone rules, and the check that turns readings into alerts.
// -----------------------------------------------------------------------------
//   GET  /farm/farms/:id/zone-rules             every zone's rule
//   PUT  /farm/farms/:id/zone-rules/:zoneId     {level, minimum, quiet_until}
//   GET  /farm/alert-emails                     does this person get alert emails?
//   PUT  /farm/alert-emails                     {enabled}
//
// checkFarm() runs after every scan (scans/engine.mjs). The alert and its emails are
// saved together, so there is never one without the other. Running it again changes
// nothing. The rules themselves are in change-rules.mjs.
// =============================================================================

import { withTenantConn } from '../db/pool.mjs';
import { readBody, ok, badReq, notFound } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { access } from '../platform/catalogue.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { cropHealthByZone } from './crop-readings.mjs';
import { LEVELS, levelFromIntent, findChange, findRecovery, describe } from './change-rules.mjs';

const KINDS = ['greenness-drop', 'below-minimum'];
const ymd = (d) => new Date(d).toISOString().slice(0, 10);

async function rulesFor(c, tenantId, farmId) {
  const { rows } = await c.query(
    `SELECT z.id AS zone_id, z.name, z.intent, r.level, r.minimum::float8 AS minimum, r.quiet_until::text AS quiet_until
       FROM farm.zone z LEFT JOIN farm.zone_rule r ON r.zone_id = z.id AND r.tenant_id = z.tenant_id
      WHERE z.farm_id = $1 AND z.tenant_id = $2 ORDER BY z.created_at, z.id`, [farmId, tenantId]);
  return rows.map(({ intent, ...r }) => ({ ...r, level: r.level ?? levelFromIntent(intent), is_default: r.level === null }));
}

// → { opened, recovered } or { skipped: reason }
export async function checkFarm(tenantId, farmId, now = new Date()) {
  // As the customer, never as whoever started the scan: staff may see more than the plan allows.
  const req = { tenant: { id: tenantId } };
  const allowed = await access(req, 'change-alerts', { farmId });
  if (allowed !== 'ok') return { skipped: allowed };

  return withTenantConn(req, async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('alerts:' || $1, 0))`, [farmId]);
    const { rows: [farm] } = await c.query(`SELECT name FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [farmId, tenantId]);
    if (!farm) return { skipped: 'not_found' };
    const rules = new Map((await rulesFor(c, tenantId, farmId)).map((r) => [r.zone_id, r]));
    const zones = await cropHealthByZone(c, { tenantId, farmId, from: new Date(now - 120 * 86_400_000) });
    const { rows: past } = await c.query(
      `SELECT DISTINCT ON (zone_id) id, zone_id, status, evidence, baseline_from FROM farm.alert
        WHERE farm_id = $1 AND tenant_id = $2 AND category = ANY($3::text[]) AND zone_id IS NOT NULL
        ORDER BY zone_id, created_at DESC`, [farmId, tenantId, KINDS]);
    const last = new Map(past.map((a) => [a.zone_id, a]));

    const opened = []; let recovered = 0;
    for (const z of zones) {
      const rule = rules.get(z.zone_id);
      const prev = last.get(z.zone_id);
      if (prev && (prev.status === 'open' || prev.status === 'ack')) {
        const back = findRecovery(z.readings, prev.evidence);
        if (back) {
          await c.query(
            `UPDATE farm.alert SET status = 'resolved', close_reason = 'recovered', closed_at = $3, baseline_from = $4::timestamptz - interval '1 second', updated_at = now()
              WHERE id = $1 AND tenant_id = $2`, [prev.id, tenantId, now, back]);
          recovered++;
        }
        continue;
      }
      if (rule.quiet_until && ymd(now) <= rule.quiet_until) continue;
      // Start fresh after the last alert, and after planned work: the harvest itself is not news.
      const since = [prev?.baseline_from, rule.quiet_until && new Date(`${rule.quiet_until}T23:59:59Z`)]
        .filter(Boolean).sort((a, b) => b - a)[0] ?? null;
      const change = findChange(z.readings, rule, { now: now.toISOString(), since: since?.toISOString() });
      if (!change) continue;
      const words = describe(z.name, change);
      const { rows } = await c.query(
        `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, evidence, channels, dedup_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, '{email}', $9) ON CONFLICT DO NOTHING RETURNING id`,
        [tenantId, farmId, z.zone_id, words.severity, change.kind, words.title, words.summary, JSON.stringify(change),
         `${change.kind}:${z.zone_id}:${change.first.date}`]);
      if (rows.length) opened.push(words);
    }

    if (opened.length) {
      // Owners and managers, unless they turned it off; viewers only if they turned it on.
      await c.query(
        `INSERT INTO email.outbox (tenant_id, kind, recipient_email, recipient_user_id, payload)
         SELECT $1, 'farm_alert', u.email, u.id, $2::jsonb
           FROM iam.user_profile u LEFT JOIN iam.user_email_pref p ON p.tenant_id = u.tenant_id AND p.user_id = u.id AND p.kind = 'farm_alert'
          WHERE u.tenant_id = $1 AND u.status = 'active'
            AND COALESCE(p.enabled, u.roles && ARRAY['account:owner','alert:manage'] AND NOT 'platform:admin' = ANY(u.roles))`,
        [tenantId, JSON.stringify({ template_key: 'farmAlert', vars: { farm: farm.name, farm_id: farmId, changes: opened.map(({ title, summary }) => ({ title, summary })) } })]);
    }
    return { opened: opened.length, recovered };
  });
}

// --- zone rules -------------------------------------------------------------------
export async function listRules(req, res, farmId) {
  if (!farmGate(req, res, 'farm.zone.read', 'farm:view')) return;
  const rows = await withTenantConn(req, async (c) => {
    const farm = await c.query('SELECT 1 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, req.tenant.id]);
    return farm.rows.length ? rulesFor(c, req.tenant.id, farmId) : null;
  });
  if (!rows) return notFound(res);
  ok(res, rows);
}

export async function setRule(req, res, farmId, zoneId) {
  if (!farmGate(req, res, 'farm.alert.manage', 'alert:manage')) return;
  if (!UUID_RE.test(zoneId)) return badReq(res, 'invalid_zone_id');
  const { level, minimum = null, quiet_until: quiet = null } = (await readBody(req)) || {};
  if (level !== 'off' && !Object.hasOwn(LEVELS, level ?? '')) return badReq(res, 'invalid_level');
  if (minimum !== null && !(typeof minimum === 'number' && minimum >= 0.05 && minimum <= 0.95)) return badReq(res, 'invalid_minimum');
  if (quiet !== null) {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(quiet)) ? new Date(`${quiet}T00:00:00Z`) : new Date(NaN);
    // An end date, so a forgotten setting cannot silence a zone for good.
    if (Number.isNaN(d.getTime()) || ymd(d) !== quiet || d - Date.now() > 180 * 86_400_000) return badReq(res, 'invalid_quiet_until');
  }
  const rule = await withTenantConn(req, async (c) => {
    const { rows } = await c.query(
      `INSERT INTO farm.zone_rule (zone_id, tenant_id, farm_id, level, minimum, quiet_until, updated_by)
       SELECT z.id, z.tenant_id, z.farm_id, $4, $5, $6, $7 FROM farm.zone z WHERE z.id = $1 AND z.farm_id = $2 AND z.tenant_id = $3
       ON CONFLICT (zone_id) DO UPDATE SET level = EXCLUDED.level, minimum = EXCLUDED.minimum, quiet_until = EXCLUDED.quiet_until,
         updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING zone_id, level, minimum::float8 AS minimum, quiet_until::text AS quiet_until`,
      [zoneId, farmId, req.tenant.id, level, minimum, quiet, UUID_RE.test(String(req.user?.sub ?? '')) ? req.user.sub : null]);
    return rows[0];
  });
  if (!rule) return notFound(res);
  recordAudit({ req, action: 'farm.zone_rule.set', resource: 'farm.zone_rule', resourceId: zoneId, payload: { level, minimum, quiet_until: quiet } });
  ok(res, { ...rule, is_default: false });
}

// --- "email me about new alerts" ----------------------------------------------------
export async function getEmails(req, res) {
  if (!farmGate(req, res, 'farm.alert.read', 'farm:view')) return;
  const { rows: [r] } = await withTenantConn(req, (c) => c.query(
    `SELECT COALESCE(p.enabled, u.roles && ARRAY['account:owner','alert:manage'] AND NOT 'platform:admin' = ANY(u.roles)) AS enabled, u.email
       FROM iam.user_profile u LEFT JOIN iam.user_email_pref p ON p.tenant_id = u.tenant_id AND p.user_id = u.id AND p.kind = 'farm_alert'
      WHERE u.id = $1 AND u.tenant_id = $2`, [req.user.sub, req.tenant.id]));
  ok(res, r ?? { enabled: false, email: null });   // staff looking at another customer's account
}

export async function setEmails(req, res) {
  if (!farmGate(req, res, 'farm.alert.read', 'farm:view')) return;
  const { enabled } = (await readBody(req)) || {};
  if (typeof enabled !== 'boolean') return badReq(res, 'invalid_enabled');
  const { rowCount } = await withTenantConn(req, (c) => c.query(
    `INSERT INTO iam.user_email_pref (tenant_id, user_id, kind, enabled)
     SELECT tenant_id, id, 'farm_alert', $3 FROM iam.user_profile WHERE id = $1 AND tenant_id = $2
     ON CONFLICT (tenant_id, user_id, kind) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()`, [req.user.sub, req.tenant.id, enabled]));
  if (!rowCount) return notFound(res);
  ok(res, { enabled });
}
