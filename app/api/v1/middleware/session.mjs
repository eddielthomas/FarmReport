// =============================================================================
// middleware/session.mjs: signed-in browsers.
// -----------------------------------------------------------------------------
// The cookie is a random token that scripts cannot read. Every request looks it up,
// so roles are always current and removing someone, suspending a customer or signing
// out takes effect on the very next request.
// =============================================================================

import { createHash, randomBytes } from 'node:crypto';
import { q } from '../db/pool.mjs';
import { resolveOrgContextForTenant } from '../iam/orgs.mjs';

const DAY = 86_400;
const MAX_AGE = 7 * DAY;     // signed out after a week, however active
const IDLE = 1 * DAY;        // or after a day without use

const secure = () => (process.env.APP_ORIGIN ?? '').startsWith('https://');
// The __Host- prefix makes the browser refuse the cookie from a subdomain or over http.
const cookieName = () => (secure() ? '__Host-rf.session' : 'rf.session');

const hash = (token) => createHash('sha256').update(token).digest('hex');

export function readCookie(req, name) {
  for (const part of String(req?.headers?.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      const v = part.slice(eq + 1).trim();
      try { return decodeURIComponent(v); } catch { return v; }
    }
  }
  return null;
}
export function setCookie(res, name, value, { maxAge, path = '/' }) {
  const c = `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure() ? '; Secure' : ''}`;
  res.setHeader('Set-Cookie', [].concat(res.getHeader('Set-Cookie') ?? [], c));
}

export const hasSessionCookie = (req) => !!readCookie(req, cookieName());
export const clearSessionCookie = (res) => setCookie(res, cookieName(), '', { maxAge: 0 });

export function clientIp(req) {
  // Only trust the proxy's header when told there is one; otherwise anyone can set it.
  const fwd = process.env.TRUST_PROXY === '1' ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '';
  return fwd || req.socket?.remoteAddress || null;
}

export async function startSession(req, res, { userId, tenantId, sid = null, idToken = null }) {
  const token = randomBytes(32).toString('base64url');
  await q(
    `INSERT INTO iam.session (token_hash, user_id, tenant_id, keycloak_sid, id_token, expires_at, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, now() + $6 * interval '1 second', $7, $8)`,
    [hash(token), userId, tenantId, sid, idToken, MAX_AGE, clientIp(req), String(req.headers['user-agent'] ?? '').slice(0, 300) || null]);
  await q('UPDATE iam.user_profile SET last_login_at = now() WHERE id = $1', [userId]);
  setCookie(res, cookieName(), token, { maxAge: MAX_AGE });
}

// → the session joined to its live user and customer, or null.
export async function loadSession(req) {
  const token = readCookie(req, cookieName());
  if (!token) return null;
  const { rows: [s] } = await q(
    `SELECT s.id, s.user_id, s.tenant_id, s.id_token, s.last_seen_at, u.email, u.display_name, u.roles, u.keycloak_user_id, u.supplier_id,
            t.slug AS tenant_slug, t.display_name AS tenant_name
       FROM iam.session s
       JOIN iam.user_profile u ON u.id = s.user_id AND u.tenant_id = s.tenant_id AND u.status = 'active'
       JOIN iam.tenant t ON t.id = s.tenant_id AND t.status IN ('active', 'trial')
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND s.last_seen_at > now() - $2 * interval '1 second'`, [hash(token), IDLE]);
  if (!s) return null;
  // Once a minute is enough to know it is in use.
  if (Date.now() - s.last_seen_at.getTime() > 60_000) {
    q('UPDATE iam.session SET last_seen_at = now() WHERE id = $1', [s.id]).catch(() => {});
  }
  return s;
}

// For connections that stay open: is it still good? Asking does not count as use.
export async function sessionAlive(id) {
  const { rows } = await q(
    `SELECT 1 FROM iam.session s JOIN iam.user_profile u ON u.id = s.user_id AND u.status = 'active'
       JOIN iam.tenant t ON t.id = s.tenant_id AND t.status IN ('active', 'trial')
      WHERE s.id = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`, [id]);
  return rows.length > 0;
}

// The shape every handler already expects of req.user.
export async function sessionUser(s) {
  let org = null;
  try { org = await resolveOrgContextForTenant(s.user_id, s.tenant_id); } catch { /* no organisation view */ }
  return {
    sub: s.user_id, email: s.email, tenant_id: s.tenant_id, roles: s.roles ?? [],
    org: org ? { org_id: org.org_id, org_slug: org.org_slug, org_roles: org.org_roles } : null,
    jti: null, session_id: s.id, permissions: new Set(), roleKeys: [],
  };
}

export async function endSessions(where, value, reason) {
  const column = { id: 'id', user: 'user_id', sid: 'keycloak_sid' }[where];
  const { rowCount } = await q(
    `UPDATE iam.session SET revoked_at = now(), revoked_reason = $2, id_token = NULL WHERE ${column} = $1 AND revoked_at IS NULL`, [value, reason]);
  return rowCount;
}

export async function moveSession(sessionId, { userId, tenantId }) {
  await q('UPDATE iam.session SET user_id = $2, tenant_id = $3 WHERE id = $1 AND revoked_at IS NULL', [sessionId, userId, tenantId]);
}

// Sessions nobody can use any more.
export const purgeSessions = () =>
  q(`DELETE FROM iam.session WHERE expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days'`);
