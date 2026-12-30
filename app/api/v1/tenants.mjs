// =============================================================================
// /api/v1/tenants — platform-admin tenant CRUD.
// =============================================================================

import { q } from './db/pool.mjs';
import { invalidateTenantCache } from './middleware/tenant.mjs';
import { readBody, ok, created, badReq, notFound } from './http.mjs';
import { requireRole } from './middleware/auth.mjs';
import { recordAudit } from './audit.mjs';
import { scopeOf } from './farm/supplier-scope.mjs';
import { allowInherited, INHERITED_ACCESS } from './iam/teams.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLS = 'id, slug, display_name, status, plan, created_at, updated_at';

export async function listTenants(req, res) {
  if (!requireRole(req, res, 'platform:admin')) return;
  const { rows } = await q(`SELECT ${COLS} FROM iam.tenant ORDER BY display_name`);
  ok(res, rows);
}

export async function createTenant(req, res) {
  if (!requireRole(req, res, 'platform:admin')) return;
  const body = (await readBody(req).catch(() => null)) || {};
  const slug = String(body.slug ?? '').trim().toLowerCase();
  const display_name = String(body.display_name ?? '').trim();
  const plan = (body.plan ?? 'mvp').toString();
  if (!slug || !display_name) return badReq(res, 'slug_and_display_name_required');
  const { rows } = await q(
    `INSERT INTO iam.tenant (slug, display_name, plan)
     VALUES ($1, $2, $3) RETURNING ${COLS}`,
    [slug, display_name, plan],
  );
  invalidateTenantCache();
  // Stamp the new tenant onto req so the audit row attributes correctly even
  // though the caller has not yet resolved into this tenant via the header.
  req.tenant = { id: rows[0].id, slug: rows[0].slug };
  recordAudit({
    req,
    action: 'create',
    resource: 'iam.tenant',
    resourceId: rows[0].id,
    payload: { after: rows[0] },
  });
  created(res, rows[0]);
}

export async function getTenant(req, res, id) {
  if (!requireRole(req, res, 'platform:admin')) return;
  if (!UUID_RE.test(String(id ?? ''))) return notFound(res);
  const { rows } = await q(`SELECT ${COLS} FROM iam.tenant WHERE id = $1`, [id]);
  if (rows.length === 0) return notFound(res);
  ok(res, rows[0]);
}

// Lists active user profiles for the caller's current tenant. Used by the
// Project Manager assignment dropdown — no platform:admin role required, just
// a valid bearer token + tenant header (X-Tenant-Id resolves req.tenant).
// Someone limited to one supplier's farms sees the people of the whole account and of
// their own supplier, not those of other suppliers (docs/core/suppliers.md).
// It shows email addresses, so only those who assign work (owners, managers, sales,
// operations, staff) may read it; viewers may not (docs/core/inherited-routes.md).
export async function listTenantUsers(req, res) {
  if (!allowInherited(req, res, INHERITED_ACCESS.directory)) return;
  const { rows } = await q(
    `SELECT id, email, display_name, roles
       FROM iam.user_profile
      WHERE tenant_id = $1 AND status = 'active'
        AND ($2::uuid IS NULL OR supplier_id IS NULL OR supplier_id = $2::uuid)
      ORDER BY display_name`,
    [req.tenant.id, scopeOf(req)],
  );
  ok(res, rows);
}

// Name, plan and the statuses other than suspended. Suspending and reactivating go
// through POST /farm/customers/:id/suspend and /reactivate (farm/features/customers),
// which also end the customer's sessions, refuse the staff member's own account, ask
// before locking out staff, and clear a closed account's deletion date on reactivating.
// Doing it here left a closed account half-revived and then due for erasure once
// suspended again (docs/core/inherited-routes.md), so this route refuses it.
const STATUSES = new Set(['active', 'trial', 'read_only', 'provisioning']);   // tenant_status_chk, less 'suspended'
const PLAN_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// → { fields: { display_name?, status?, plan? } } or { error }. Pure.
export function checkTenantUpdate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalid_body' };
  const fields = {};
  if (body.display_name !== undefined) {
    const v = typeof body.display_name === 'string' ? body.display_name.trim() : '';
    if (!v || v.length > 200) return { error: 'invalid_display_name' };
    fields.display_name = v;
  }
  if (body.status !== undefined) {
    if (body.status === 'suspended') return { error: 'use_customers_suspend' };
    if (typeof body.status !== 'string' || !STATUSES.has(body.status)) return { error: 'invalid_status' };
    fields.status = body.status;
  }
  if (body.plan !== undefined) {
    if (typeof body.plan !== 'string' || !PLAN_RE.test(body.plan)) return { error: 'invalid_plan' };
    fields.plan = body.plan;
  }
  if (Object.keys(fields).length === 0) return { error: 'no_fields_to_update' };
  return { fields };
}

export async function updateTenant(req, res, id) {
  if (!requireRole(req, res, 'platform:admin')) return;
  if (!UUID_RE.test(String(id ?? ''))) return notFound(res);
  let body;
  try { body = await readBody(req); } catch { return badReq(res, 'invalid_body'); }
  const { fields: change, error } = checkTenantUpdate(body ?? {});
  if (error) return badReq(res, error);

  // Snapshot the row pre-change so the audit payload is symmetric.
  const beforeRes = await q(`SELECT ${COLS} FROM iam.tenant WHERE id = $1`, [id]);
  const before = beforeRes.rows[0] ?? null;
  if (!before) return notFound(res);
  // A suspended (or closed) customer comes back only through /reactivate.
  if (before.status === 'suspended' && change.status) return badReq(res, 'use_customers_reactivate');

  const keys = Object.keys(change);
  const sets = keys.map((k, n) => `${k} = $${n + 2}`);
  sets.push('updated_at = now()');
  const { rows } = await q(
    `UPDATE iam.tenant SET ${sets.join(', ')} WHERE id = $1 RETURNING ${COLS}`,
    [id, ...keys.map((k) => change[k])],
  );
  const updated = rows[0] ?? null;
  if (!updated) return notFound(res);
  invalidateTenantCache();
  req.tenant = { id: updated.id, slug: updated.slug };

  recordAudit({
    req,
    action: 'update',
    resource: 'iam.tenant',
    resourceId: id,
    payload: { before, after: updated, fields: keys },
  });
  ok(res, updated);
}
