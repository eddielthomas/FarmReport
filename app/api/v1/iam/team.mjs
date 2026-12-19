// =============================================================================
// /api/v1/team: the people in a customer's account.
// -----------------------------------------------------------------------------
//   GET    /team               people, with what they can do
//   POST   /team               {email, name, role}   give someone access
//   PUT    /team/:id           {role}
//   PUT    /team/:id/supplier  {supplier_id|null}   which farms they see (owners and managers)
//   POST   /team/:id/resend    send the setup email again
//   DELETE /team/:id           take access away, at once
//
// Account owners only (and platform administrators). A role is one of three sets of
// permissions; nobody can hand out more than that here. Managers who see the whole account
// may also read the list and choose which supplier's farms a manager or viewer sees
// (docs/core/suppliers.md). Someone limited to one supplier manages nobody.
// =============================================================================

import { q, withTenantConn } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound, send, forbid } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { UUID_RE } from '../farm/gate.mjs';
import { isOperator, planFor } from '../platform/catalogue.mjs';
import { invalidatePermissions } from '../middleware/policy.mjs';
import { endSessions } from '../middleware/session.mjs';
import * as kc from './keycloak.mjs';
import { scopeChangeRefusal, scopeOf } from '../farm/supplier-scope.mjs';

const VIEW = ['farm:view', 'farm.portfolio.view'];
const MANAGE = [...VIEW, 'farm:onboard', 'alert:manage', 'report:generate'];
export const TEAM_ROLES = { owner: ['account:owner', ...MANAGE], manager: MANAGE, viewer: VIEW };

const roleOf = (roles) => (roles.includes('platform:admin') ? 'operator'
  : roles.includes('account:owner') ? 'owner' : roles.includes('farm:onboard') ? 'manager'
  : roles.includes('farm:view') ? 'viewer' : 'other');

export function allowed(req, res) {
  if ((req.user?.roles ?? []).includes('account:owner') || isOperator(req)) return true;
  forbid(res, 'account_owner_required');
  return false;
}

// Managers who see the whole account may choose who sees which supplier.
const isOwner = (req) => (req.user?.roles ?? []).includes('account:owner') || isOperator(req);
function mayScope(req, res) {
  if (!scopeOf(req) && (isOwner(req) || (req.user?.roles ?? []).includes('farm:onboard'))) return true;
  forbid(res, scopeOf(req) ? 'limited_people_cannot_change_scopes' : 'owner_or_manager_required');
  return false;
}

const COLS = 'id, email, display_name, roles, keycloak_user_id, invited_at, last_login_at, supplier_id';
const shape = (u) => ({ id: u.id, email: u.email, name: u.display_name, role: roleOf(u.roles ?? []),
  invited_at: u.invited_at, last_sign_in: u.last_login_at, supplier_id: u.supplier_id ?? null });

// The suppliers someone can be limited to; the account's own only. Past SUPPLIERS_MAX the
// list is cut (and says so), but a supplier someone is already limited to is always in it,
// so the page never shows such a person as seeing every farm.
const SUPPLIERS_MAX = 500;
async function suppliersOf(c, tenantId) {
  const first = (await c.query('SELECT id, name FROM farm.supplier WHERE tenant_id = $1 ORDER BY lower(name), id LIMIT $2', [tenantId, SUPPLIERS_MAX + 1])).rows;
  const cut = first.length > SUPPLIERS_MAX;
  const held = (await c.query(
    `SELECT s.id, s.name FROM farm.supplier s WHERE s.tenant_id = $1
        AND s.id IN (SELECT supplier_id FROM iam.user_profile WHERE tenant_id = $1 AND status = 'active' AND supplier_id IS NOT NULL)
      ORDER BY lower(s.name), s.id`, [tenantId])).rows;
  const shown = first.slice(0, SUPPLIERS_MAX);
  return { suppliers: [...shown, ...held.filter((h) => !shown.some((s) => s.id === h.id))], cut };
}
async function supplierIsOurs(req, id) {
  const { rows } = await withTenantConn(req, (c) => c.query('SELECT 1 FROM farm.supplier WHERE id = $1 AND tenant_id = $2', [id, req.tenant.id]));
  return rows.length > 0;
}
// undefined: not given; null: the whole account; a uuid; or false: not understood.
const askedSupplier = (body) => (!Object.hasOwn(body, 'supplier_id') ? undefined : body.supplier_id === null ? null
  : UUID_RE.test(String(body.supplier_id)) ? String(body.supplier_id).toLowerCase() : false);

export async function list(req, res) {
  if (!mayScope(req, res)) return;
  const out = await withTenantConn(req, async (c) => ({
    people: (await c.query(`SELECT ${COLS} FROM iam.user_profile WHERE tenant_id = $1 AND status = 'active' ORDER BY display_name`, [req.tenant.id])).rows,
    limit: (await planFor(c, req.tenant.id))?.limits?.users ?? null,
    suppliers: await suppliersOf(c, req.tenant.id),
  }));
  ok(res, { people: out.people.map(shape), limit: out.limit, you: req.user.sub, can_invite: kc.configured(),
    can_manage: isOwner(req), suppliers: out.suppliers.suppliers, suppliers_cut: out.suppliers.cut });
}

// A JSON body that is not an object (a bare number or string) is read as an empty one.
const objectOf = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : {});

// Account report schedules someone set up as one supplier's part (report-schedule.mjs) stop
// when that part is no longer theirs: moved to another supplier, or removed from the team.
// Otherwise they would go on being made, and charged, for nobody who could open them.
const STOP_OLD_PARTS = `UPDATE farm.report_schedule SET active = false
  WHERE tenant_id = $1 AND created_by = $2 AND active AND supplier_id IS NOT NULL AND ($3::uuid IS NULL OR supplier_id <> $3::uuid)`;

export async function invite(req, res) {
  if (!allowed(req, res)) return;
  const body = objectOf(await readBody(req));
  const email = String(body.email ?? '').trim().toLowerCase();
  const name = String(body.name ?? '').trim().slice(0, 120);
  const roles = Object.hasOwn(TEAM_ROLES, body.role) ? TEAM_ROLES[body.role] : null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return badReq(res, 'invalid_email');
  if (!name) return badReq(res, 'name_required');
  if (!roles) return badReq(res, 'invalid_role');
  // Which farms they will see: the whole account (no supplier) or one supplier's.
  const supplierId = askedSupplier(body) ?? null;
  if (supplierId === false) return badReq(res, 'invalid_supplier');
  if (supplierId && body.role === 'owner') return badReq(res, 'owners_see_the_whole_account');
  if (supplierId && !(await supplierIsOurs(req, supplierId))) return badReq(res, 'unknown_supplier');
  if (!kc.configured()) return send(res, 503, { success: false, error: 'sign_in_not_configured' });

  // Room and duplicates first, so a refused invite leaves nothing behind in Keycloak.
  const check = await withTenantConn(req, async (c) => {
    const { rows: [n] } = await c.query(
      `SELECT count(*) FILTER (WHERE status = 'active')::int AS active, bool_or(lower(email) = $2 AND status = 'active') AS there
         FROM iam.user_profile WHERE tenant_id = $1`, [req.tenant.id, email]);
    return { ...n, limit: (await planFor(c, req.tenant.id))?.limits?.users ?? null };
  });
  if (check.there) return send(res, 409, { success: false, error: 'already_on_team' });
  if (!isOperator(req) && check.limit !== null && check.active >= check.limit) {
    return send(res, 402, { success: false, error: 'plan_limit_reached', limit: 'users', allowed: check.limit });
  }

  let account;
  try { account = await kc.ensureUser({ email, name }); }
  catch (err) {
    console.error('[team] keycloak:', err?.message ?? err);
    return send(res, 502, { success: false, error: 'sign_in_service_unavailable' });
  }
  const out = await withTenantConn(req, async (c) => {
    // Counted again under a lock: two invites at once must not both take the last place.
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('team:' || $1, 0))`, [req.tenant.id]);
    const { rows: [n] } = await c.query(`SELECT count(*)::int AS active FROM iam.user_profile WHERE tenant_id = $1 AND status = 'active'`, [req.tenant.id]);
    if (!isOperator(req) && check.limit !== null && n.active >= check.limit) return null;
    const { rows } = await c.query(
      `INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, keycloak_user_id, invited_by, invited_at, supplier_id)
       VALUES ($1, $2, $3, $4::text[], $5, $6, now(), $7)
       ON CONFLICT (tenant_id, email) DO UPDATE SET display_name = EXCLUDED.display_name, roles = EXCLUDED.roles, status = 'active',
         keycloak_user_id = EXCLUDED.keycloak_user_id, invited_by = EXCLUDED.invited_by, invited_at = now(), supplier_id = EXCLUDED.supplier_id
       RETURNING ${COLS}`, [req.tenant.id, email, name, roles, account.id, req.user.sub, supplierId]);
    return rows[0];
  });
  if (!out) return send(res, 402, { success: false, error: 'plan_limit_reached', limit: 'users', allowed: check.limit });
  invalidatePermissions(out.id);

  // Someone invited elsewhere who never finished still needs the email.
  const ready = !account.isNew && await kc.hasPassword(account.id).catch(() => true);
  const emailed = ready ? false : await kc.sendSetupEmail(account.id).catch(() => false);
  recordAudit({ req, action: 'team.invite', resource: 'iam.user_profile', resourceId: out.id, payload: { email, role: body.role, supplier_id: supplierId } });
  // An existing account needs no setup email: they sign in as they already do.
  created(res, { ...shape(out), emailed, has_account: ready });
}

async function person(req, res, id) {
  if (!UUID_RE.test(id)) { badReq(res, 'invalid_id'); return null; }
  const { rows: [u] } = await q(`SELECT ${COLS} FROM iam.user_profile WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [id, req.tenant.id]);
  if (!u) { notFound(res); return null; }
  // Platform staff are not a customer's to change.
  if (roleOf(u.roles ?? []) === 'operator' && !isOperator(req)) { forbid(res, 'not_yours_to_change'); return null; }
  return u;
}

// An account must always have someone who can manage it. Runs inside the change, under a
// lock, so two owners cannot demote each other at the same moment.
const changeKeepingAnOwner = (req, u, sql, params) => withTenantConn(req, async (c) => {
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('team:' || $1, 0))`, [req.tenant.id]);
  await c.query(sql, params);
  if (!(u.roles ?? []).includes('account:owner')) return;
  const { rows: [n] } = await c.query(
    `SELECT count(*)::int AS owners FROM iam.user_profile WHERE tenant_id = $1 AND status = 'active' AND 'account:owner' = ANY(roles)`, [req.tenant.id]);
  if (n.owners === 0) throw new Error('last_owner');
});

export async function setRole(req, res, id) {
  if (!allowed(req, res)) return;
  const body = (await readBody(req)) || {};
  if (!Object.hasOwn(TEAM_ROLES, body.role)) return badReq(res, 'invalid_role');
  const u = await person(req, res, id);
  if (!u) return;
  try {
    // An owner sees the whole account, so becoming one ends any limit to a supplier.
    await changeKeepingAnOwner(req, u, `UPDATE iam.user_profile SET roles = $3::text[], supplier_id = CASE WHEN $4 THEN NULL ELSE supplier_id END
      WHERE id = $1 AND tenant_id = $2`, [id, req.tenant.id, TEAM_ROLES[body.role], body.role === 'owner']);
  } catch (err) {
    if (err.message === 'last_owner') return send(res, 409, { success: false, error: 'last_owner' });
    throw err;
  }
  invalidatePermissions(id);
  recordAudit({ req, action: 'team.role', resource: 'iam.user_profile', resourceId: id, payload: { from: roleOf(u.roles ?? []), to: body.role } });
  ok(res, { id, role: body.role });
}

// PUT /team/:id/supplier {supplier_id}: which farms this person sees. null: the whole account.
export async function setSupplier(req, res, id) {
  if (!mayScope(req, res)) return;
  const supplierId = askedSupplier(objectOf(await readBody(req)));
  if (supplierId === undefined || supplierId === false) return badReq(res, 'invalid_supplier');
  const u = await person(req, res, id);
  if (!u) return;
  const why = scopeChangeRefusal({
    actor: { id: req.user.sub, role: roleOf(req.user.roles ?? []), scope: scopeOf(req), operator: isOperator(req) },
    target: { id: u.id, role: roleOf(u.roles ?? []) }, supplierId });
  if (why === 'owners_see_the_whole_account') return badReq(res, why);
  if (why) return send(res, why === 'cannot_change_your_own_scope' ? 409 : 403, { success: false, error: why });
  if (supplierId && !(await supplierIsOurs(req, supplierId))) return badReq(res, 'unknown_supplier');
  const stopped = await withTenantConn(req, async (c) => {
    await c.query('UPDATE iam.user_profile SET supplier_id = $3 WHERE id = $1 AND tenant_id = $2', [id, req.tenant.id, supplierId]);
    // Seeing the whole account still lets them open their old part, so it stops only on a move.
    return supplierId ? (await c.query(STOP_OLD_PARTS, [req.tenant.id, id, supplierId])).rowCount : 0;
  });
  recordAudit({ req, action: 'team.supplier', resource: 'iam.user_profile', resourceId: id, payload: { from: u.supplier_id ?? null, to: supplierId, schedules_stopped: stopped } });
  ok(res, { id, supplier_id: supplierId, schedules_stopped: stopped });
}

export async function remove(req, res, id) {
  if (!allowed(req, res)) return;
  if (id === req.user.sub) return send(res, 409, { success: false, error: 'cannot_remove_yourself' });
  const u = await person(req, res, id);
  if (!u) return;
  try {
    // Their supplier's part schedules stop with them (STOP_OLD_PARTS, every supplier).
    await changeKeepingAnOwner(req, u, `WITH gone AS (UPDATE iam.user_profile SET status = 'inactive' WHERE id = $1 AND tenant_id = $2 RETURNING id)
      UPDATE farm.report_schedule SET active = false
       WHERE tenant_id = $2 AND created_by IN (SELECT id FROM gone) AND active AND supplier_id IS NOT NULL`, [id, req.tenant.id]);
  } catch (err) {
    if (err.message === 'last_owner') return send(res, 409, { success: false, error: 'last_owner' });
    throw err;
  }
  // Their Keycloak account stays: they may belong to another customer.
  await endSessions('user', id, 'removed_from_team');
  invalidatePermissions(id);
  recordAudit({ req, action: 'team.remove', resource: 'iam.user_profile', resourceId: id, payload: { email: u.email } });
  ok(res, { id, removed: true });
}

export async function resend(req, res, id) {
  if (!allowed(req, res)) return;
  const u = await person(req, res, id);
  if (!u) return;
  if (!kc.configured() || !u.keycloak_user_id) return send(res, 503, { success: false, error: 'sign_in_not_configured' });
  try {
    if (await kc.hasPassword(u.keycloak_user_id)) return send(res, 409, { success: false, error: 'already_set_up' });
    if (!(await kc.sendSetupEmail(u.keycloak_user_id))) return send(res, 502, { success: false, error: 'email_not_sent' });
  } catch (err) {
    console.error('[team] resend:', err?.message ?? err);
    return send(res, 502, { success: false, error: 'sign_in_service_unavailable' });
  }
  recordAudit({ req, action: 'team.resend', resource: 'iam.user_profile', resourceId: id, payload: {} });
  ok(res, { id, emailed: true });
}
