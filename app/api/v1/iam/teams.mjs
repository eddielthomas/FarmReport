// =============================================================================
// /api/v1/iam/teams — tenant-scoped team CRUD + memberships.
// =============================================================================

import { q, withTx } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound, noContent, forbid } from '../http.mjs';
import { requireRole } from '../middleware/auth.mjs';
import { recordAudit } from '../audit.mjs';
import { scopeOf } from '../farm/supplier-scope.mjs';

// -----------------------------------------------------------------------------
// Who may use the older RWR parts (reports engine, map layers, team rosters, the
// people directory, live chat and field rooms). Each answers only to the roles that
// use it. Report.Farm's own roles (owner, manager, viewer; iam/team.mjs) are not among
// them unless named. Platform administrators always pass. Someone limited to one
// supplier's farms is refused unless the rule says otherwise, because these read the
// whole account. Notes: docs/core/inherited-routes.md.
// -----------------------------------------------------------------------------
const FIELD_PERMS = ['field.job.read', 'field.job.write', 'field.job.assign', 'field.job.lifecycle',
  'field.location.write', 'field.location.read.tenant', 'field.checkin', 'field.upload.write',
  'field.upload.read', 'field.task.complete', 'field.task.manage', 'field.geofence.read'];

export const INHERITED_ACCESS = Object.freeze({
  reports:   { roles: ['analytics:view', 'sales:manage', 'ops:manage'], perms: [] },
  // Reading map layers. A customer-portal person (customer:view, e.g. the grower) reads
  // only the layers of their own leads; gis/index.mjs narrows that. Writes need gisWrite.
  gis:       { roles: ['customer:view', 'sales:manage', 'ops:manage'], perms: [] },
  gisWrite:  { roles: ['sales:manage', 'ops:manage'], perms: [] },
  rosters:   { roles: ['ops:manage'], perms: [] },
  // Assignment dropdowns. Limited managers keep it: it already leaves out other suppliers' people.
  directory: { roles: ['account:owner', 'farm:onboard', 'sales:manage', 'ops:manage'], perms: [], limitedOk: true },
  // Joining a conversation (chat:join, chat:read); membership is still checked.
  chat:      { roles: ['sales:manage'], perms: ['crm.chat.read', 'crm.chat.write', 'crm.chat.admin'] },
  // The tenant-wide chat room carries the subject of every new conversation, so only
  // those who may read every conversation over REST (crm.chat.admin) join it.
  chatBus:   { roles: [], perms: ['crm.chat.admin'] },
  field:     { roles: ['sales:manage', 'ops:manage'], perms: FIELD_PERMS },
});

// → null when allowed, or the reason it is not. Pure.
// user: { roles: string[], permissions?: Set<string> }, scope: supplier id or null.
export function inheritedRefusal(user, scope, rule) {
  if (!user || !rule) return 'not_allowed';
  const roles = Array.isArray(user.roles) ? user.roles : [];
  const perms = user.permissions instanceof Set ? user.permissions : new Set();
  if (roles.includes('platform:admin') || perms.has('platform.admin.all')) return null;
  if (scope && !rule.limitedOk) return 'whole_account_only';
  if (rule.roles.some((r) => roles.includes(r))) return null;
  if (rule.perms.some((p) => perms.has(p))) return null;
  return 'not_allowed';
}

// For handlers: writes 403 and returns false when refused.
export function allowInherited(req, res, rule) {
  const why = inheritedRefusal(req.user, scopeOf(req), rule);
  if (!why) return true;
  forbid(res, why);
  return false;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The router lets any 36 characters of hex and dashes through; these are not all ids.
export const isId = (v) => UUID_RE.test(String(v ?? ''));
const TEAM_COLS = 'id, tenant_id, slug, name, description, created_at, updated_at';

function slugify(s) {
  return String(s ?? '').trim().toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export async function list(req, res) {
  if (!allowInherited(req, res, INHERITED_ACCESS.rosters)) return;
  const { rows } = await q(
    `SELECT t.id, t.tenant_id, t.slug, t.name, t.description, t.created_at, t.updated_at,
            COALESCE(json_agg(json_build_object(
              'user_id', u.id, 'email', u.email, 'display_name', u.display_name,
              'role', tm.role, 'joined_at', tm.joined_at
            )) FILTER (WHERE u.id IS NOT NULL), '[]'::json) AS members
       FROM iam.team t
       LEFT JOIN iam.team_member tm ON tm.team_id = t.id
       LEFT JOIN iam.user_profile u ON u.id = tm.user_id AND u.status = 'active'
      WHERE t.tenant_id = $1
      GROUP BY t.id
      ORDER BY t.name`,
    [req.tenant.id],
  );
  ok(res, rows);
}

export async function create(req, res) {
  if (!requireRole(req, res, 'platform:admin')) return;
  const body = (await readBody(req).catch(() => null)) || {};
  const name = String(body.name ?? '').trim();
  if (!name) return badReq(res, 'name_required');
  const slug = slugify(body.slug ?? name);
  const description = body.description ? String(body.description) : null;
  const { rows } = await q(
    `INSERT INTO iam.team (tenant_id, slug, name, description)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, slug) DO UPDATE SET name = EXCLUDED.name
     RETURNING ${TEAM_COLS}`,
    [req.tenant.id, slug, name, description],
  );
  recordAudit({ req, action: 'create', resource: 'iam.team', resourceId: rows[0].id, payload: { slug, name } });
  created(res, rows[0]);
}

export async function update(req, res, id) {
  if (!requireRole(req, res, 'platform:admin')) return;
  if (!isId(id)) return notFound(res);
  const body = (await readBody(req).catch(() => null)) || {};
  const sets = [];
  const params = [id, req.tenant.id];
  let i = 3;
  if (body.name !== undefined)        { sets.push(`name = $${i++}`);        params.push(String(body.name)); }
  if (body.description !== undefined) { sets.push(`description = $${i++}`); params.push(body.description == null ? null : String(body.description)); }
  if (sets.length === 0) return badReq(res, 'no_fields_to_update');
  sets.push('updated_at = now()');
  const { rows } = await q(
    `UPDATE iam.team SET ${sets.join(', ')}
      WHERE id = $1 AND tenant_id = $2 RETURNING ${TEAM_COLS}`,
    params,
  );
  if (rows.length === 0) return notFound(res);
  recordAudit({ req, action: 'update', resource: 'iam.team', resourceId: id });
  ok(res, rows[0]);
}

export async function remove(req, res, id) {
  if (!requireRole(req, res, 'platform:admin')) return;
  if (!isId(id)) return notFound(res);
  const { rows } = await q(
    `DELETE FROM iam.team WHERE id = $1 AND tenant_id = $2 RETURNING id`,
    [id, req.tenant.id],
  );
  if (rows.length === 0) return notFound(res);
  recordAudit({ req, action: 'delete', resource: 'iam.team', resourceId: id });
  noContent(res);
}

export async function listMembers(req, res, teamId) {
  if (!allowInherited(req, res, INHERITED_ACCESS.rosters)) return;
  if (!isId(teamId)) return notFound(res);
  // Ensure the team belongs to the caller's tenant before exposing roster.
  const guard = await q(
    `SELECT 1 FROM iam.team WHERE id = $1 AND tenant_id = $2`,
    [teamId, req.tenant.id],
  );
  if (guard.rows.length === 0) return notFound(res);
  const { rows } = await q(
    `SELECT u.id AS user_id, u.email, u.display_name, tm.role, tm.joined_at
       FROM iam.team_member tm
       JOIN iam.user_profile u ON u.id = tm.user_id
      WHERE tm.team_id = $1 AND tm.tenant_id = $2 AND u.status = 'active'
      ORDER BY u.display_name`,
    [teamId, req.tenant.id],
  );
  ok(res, rows);
}

export async function addMember(req, res, teamId) {
  if (!requireRole(req, res, 'platform:admin')) return;
  if (!isId(teamId)) return notFound(res);
  const body = (await readBody(req).catch(() => null)) || {};
  const userId = String(body.user_id ?? '').trim();
  const role   = String(body.role ?? 'member');
  if (!userId) return badReq(res, 'user_id_required');
  if (!UUID_RE.test(userId)) return badReq(res, 'user_id_invalid');
  if (role !== 'member' && role !== 'lead') return badReq(res, 'role_invalid');
  return withTx(async (client) => {
    // Ensure team + user both belong to this tenant.
    const guard = await client.query(
      `SELECT 1 FROM iam.team t, iam.user_profile u
        WHERE t.id = $1 AND t.tenant_id = $3
          AND u.id = $2 AND u.tenant_id = $3`,
      [teamId, userId, req.tenant.id],
    );
    if (guard.rows.length === 0) return notFound(res);
    const { rows } = await client.query(
      `INSERT INTO iam.team_member (tenant_id, team_id, user_id, role)
       VALUES ($3, $1, $2, $4)
       ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role
       RETURNING id, team_id, user_id, role, joined_at`,
      [teamId, userId, req.tenant.id, role],
    );
    recordAudit({ req, action: 'add_member', resource: 'iam.team', resourceId: teamId, payload: { user_id: userId, role } });
    created(res, rows[0]);
  });
}

export async function removeMember(req, res, teamId, userId) {
  if (!requireRole(req, res, 'platform:admin')) return;
  if (!isId(teamId) || !isId(userId)) return notFound(res);
  const { rows } = await q(
    `DELETE FROM iam.team_member
      WHERE team_id = $1 AND user_id = $2 AND tenant_id = $3
      RETURNING id`,
    [teamId, userId, req.tenant.id],
  );
  if (rows.length === 0) return notFound(res);
  recordAudit({ req, action: 'remove_member', resource: 'iam.team', resourceId: teamId, payload: { user_id: userId } });
  noContent(res);
}
