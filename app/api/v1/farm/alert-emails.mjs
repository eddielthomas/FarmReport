// =============================================================================
// farm/alert-emails.mjs: who is emailed about alerts.
// -----------------------------------------------------------------------------
//   GET /farm/alert-emails             does this person get them?
//   PUT /farm/alert-emails {enabled}
//
// Owners and managers, unless they turned it off; viewers only if they turned it on.
// =============================================================================
import { withTenantConn } from '../db/pool.mjs';
import { readBody, ok, badReq, notFound } from '../http.mjs';
import { farmGate } from './gate.mjs';
import { referenceSql } from '../platform/demo-portfolio.mjs';

const WANTS = `COALESCE(p.enabled, u.roles && ARRAY['account:owner','alert:manage'] AND NOT 'platform:admin' = ANY(u.roles))`;
const FROM = `iam.user_profile u LEFT JOIN iam.user_email_pref p ON p.tenant_id = u.tenant_id AND p.user_id = u.id AND p.kind = 'farm_alert'`;

// Call it in the transaction that saves the alert, so neither exists without the other.
// alerts: [{ title, summary }], about one farm
// kind: 'greenness' | 'weather' | 'other'. note: a closing line, for kind 'other'.
// Someone limited to one supplier hears only about that supplier's farms.
// An alert about a public reference farm carries its banner (vars.public_reference;
// docs/core/demo-portfolio.md); every other alert's payload has it as null.
export const queueAlertEmails = (c, tenantId, { farm, farmId, alerts, kind, note = null }) => c.query(
  `INSERT INTO email.outbox (tenant_id, kind, recipient_email, recipient_user_id, payload)
   SELECT $1, 'farm_alert', u.email, u.id,
          jsonb_set($2::jsonb, '{vars,public_reference}', COALESCE(${referenceSql('$3::uuid', '$1::uuid')}, 'null'::jsonb))
     FROM ${FROM} WHERE u.tenant_id = $1 AND u.status = 'active' AND ${WANTS}
      AND (u.supplier_id IS NULL OR u.supplier_id = (SELECT f.supplier_id FROM farm.farm_profile f WHERE f.id = $3::uuid AND f.tenant_id = $1))`,
  [tenantId, JSON.stringify({ template_key: 'farmAlert',
    vars: { farm, farm_id: farmId, kind, note, changes: alerts.map(({ title, summary }) => ({ title, summary })) } }), farmId]);

export async function getEmails(req, res) {
  if (!farmGate(req, res, 'farm.alert.read', 'farm:view')) return;
  const { rows: [r] } = await withTenantConn(req, (c) => c.query(
    `SELECT ${WANTS} AS enabled, u.email FROM ${FROM} WHERE u.id = $1 AND u.tenant_id = $2`, [req.user.sub, req.tenant.id]));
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
