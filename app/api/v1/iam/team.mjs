// =============================================================================
// /api/v1/team: the people in a customer's account.
// -----------------------------------------------------------------------------
//   GET    /team               people, with what they can do
//   POST   /team               {email, name, role}   give someone access
//   PUT    /team/:id           {role}
//   POST   /team/:id/resend    send the setup email again
//   DELETE /team/:id           take access away, at once
//
// Account owners only (and platform administrators). A role is one of three sets of
// permissions; nobody can hand out more than that here.
// =============================================================================

import { q, withTenantConn } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound, send, forbid } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { UUID_RE } from '../farm/gate.mjs';
import { isOperator, planFor } from '../platform/catalogue.mjs';
import { invalidatePermissions } from '../middleware/policy.mjs';
import { endSessions } from '../middleware/session.mjs';
import * as kc from './keycloak.mjs';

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

const COLS = 'id, email, display_name, roles, keycloak_user_id, invited_at, last_login_at';
const shape = (u) => ({ id: u.id, email: u.email, name: u.display_name, role: roleOf(u.roles ?? []),
  invited_at: u.invited_at, last_sign_in: u.last_login_at });

export async function list(req, res) {
  if (!allowed(req, res)) return;
  const out = await withTenantConn(req, async (c) => ({
    people: (await c.query(`SELECT ${COLS} FROM iam.user_profile WHERE tenant_id = $1 AND status = 'active' ORDER BY display_name`, [req.tenant.id])).rows,
    limit: (await planFor(c, req.tenant.id))?.limits?.users ?? null,
  }));
  ok(res, { people: out.people.map(shape), limit: out.limit, you: req.user.sub, can_invite: kc.configured() });
}

export async function invite(req, res) {
  if (!allowed(req, res)) return;
  const body = (await readBody(req)) || {};
  const email = String(body.email ?? '').trim().toLowerCase();
  const name = String(body.name ?? '').trim().slice(0, 120);
  const roles = Object.hasOwn(TEAM_ROLES, body.role) ? TEAM_ROLES[body.role] : null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return badReq(res, 'invalid_email');
  if (!name) return badReq(res, 'name_required');
  if (!roles) return badReq(res, 'invalid_role');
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
      `INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, keycloak_user_id, invited_by, invited_at)
       VALUES ($1, $2, $3, $4::text[], $5, $6, now())
       ON CONFLICT (tenant_id, email) DO UPDATE SET display_name = EXCLUDED.display_name, roles = EXCLUDED.roles, status = 'active',
         keycloak_user_id = EXCLUDED.keycloak_user_id, invited_by = EXCLUDED.invited_by, invited_at = now()
       RETURNING ${COLS}`, [req.tenant.id, email, name, roles, account.id, req.user.sub]);
    return rows[0];
  });
  if (!out) return send(res, 402, { success: false, error: 'plan_limit_reached', limit: 'users', allowed: check.limit });
  invalidatePermissions(out.id);

  // Someone invited elsewhere who never finished still needs the email.
  const ready = !account.isNew && await kc.hasPassword(account.id).catch(() => true);
  const emailed = ready ? false : await kc.sendSetupEmail(account.id).catch(() => false);
  recordAudit({ req, action: 'team.invite', resource: 'iam.user_profile', resourceId: out.id, payload: { email, role: body.role } });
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
    await changeKeepingAnOwner(req, u, 'UPDATE iam.user_profile SET roles = $3::text[] WHERE id = $1 AND tenant_id = $2', [id, req.tenant.id, TEAM_ROLES[body.role]]);
  } catch (err) {
    if (err.message === 'last_owner') return send(res, 409, { success: false, error: 'last_owner' });
    throw err;
  }
  invalidatePermissions(id);
  recordAudit({ req, action: 'team.role', resource: 'iam.user_profile', resourceId: id, payload: { from: roleOf(u.roles ?? []), to: body.role } });
  ok(res, { id, role: body.role });
}

export async function remove(req, res, id) {
  if (!allowed(req, res)) return;
  if (id === req.user.sub) return send(res, 409, { success: false, error: 'cannot_remove_yourself' });
  const u = await person(req, res, id);
  if (!u) return;
  try {
    await changeKeepingAnOwner(req, u, `UPDATE iam.user_profile SET status = 'inactive' WHERE id = $1 AND tenant_id = $2`, [id, req.tenant.id]);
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
