// =============================================================================
// auth middleware: who is making this request.
// -----------------------------------------------------------------------------
//   1) The session cookie set by signing in through Keycloak (session.mjs). This is
//      the only way in outside development.
//   2) In development, a bearer token from /auth/dev-login, for demos and tests.
//
// The HS256 secret also signs the pilot access pass (accessGate.mjs). A pass is never
// a sign-in.
// =============================================================================

import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { getHeader, unauth, forbid } from '../http.mjs';
import { hasSessionCookie, loadSession, sessionUser } from './session.mjs';

// Local shortcuts need an explicit development setting. An unset or misspelled
// NODE_ENV must behave like production, not like a laptop.
export const IS_DEV = process.env.NODE_ENV === 'development';

export const JWT_SECRET = process.env.JWT_SECRET ?? (IS_DEV ? 'dev-only-not-for-prod' : null);
export const JWT_ISSUER = 'rwr-mvp';
export const JWT_TTL_SEC = Number(process.env.JWT_TTL_SEC ?? 60 * 60 * 8); // 8h

export function sign(payload) {
  if (!JWT_SECRET) throw new Error('jwt_sign_unavailable: JWT_SECRET not configured');
  const claims = { ...payload };
  if (!claims.jti) claims.jti = randomUUID();
  return jwt.sign(claims, JWT_SECRET, { issuer: JWT_ISSUER, algorithm: 'HS256', expiresIn: JWT_TTL_SEC });
}

// Development sign-ins only.
export function verifyDevToken(token) {
  if (!IS_DEV) throw new Error('bearer_tokens_are_for_development');
  const claims = jwt.verify(token, JWT_SECRET, { issuer: JWT_ISSUER, algorithms: ['HS256'] });
  if (claims.access_pass !== undefined) throw new Error('access_pass_is_not_a_session');
  if (!claims.sub) throw new Error('token_has_no_subject');
  return {
    sub: claims.sub, email: claims.email, tenant_id: claims.tenant_id ?? null, roles: claims.roles ?? [],
    org: claims.org ?? null, jti: claims.jti ?? null, exp: claims.exp, permissions: new Set(), roleKeys: [],
  };
}

// The browser sends the cookie by itself, even when another site caused the request.
// Only our own pages can add this header.
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const fromOurPages = (req) => SAFE.has(req.method) || getHeader(req, 'x-report-farm') === '1';

// Returns { user } on success, or null after writing 401/403.
export async function requireAuth(req, res, opts = {}) {
  if (hasSessionCookie(req)) {
    const s = await loadSession(req);
    if (s) {
      if (!fromOurPages(req)) { forbid(res, 'request_not_from_this_site'); return null; }
      return { user: await sessionUser(s) };
    }
    // An expired cookie may sit beside a development token; fall through.
  }
  const m = (getHeader(req, 'authorization') ?? '').match(/^Bearer\s+(.+)$/i);
  if (m) {
    try { return { user: verifyDevToken(m[1]) }; }
    catch { unauth(res, 'invalid_token'); return null; }
  }
  if (opts.allowAnonymous) return { user: null };
  unauth(res, 'not_signed_in');
  return null;
}

export function requireRole(req, res, role) {
  const roles = req.user?.roles ?? [];
  if (!roles.includes(role) && !roles.includes('platform:admin')) {
    forbid(res, 'missing_role:' + role);
    return false;
  }
  return true;
}

// Accept if the user carries ANY of the listed roles. platform:admin is always
// allowed (super-user). Writes 403 + returns false on miss.
export function requireAnyRole(req, res, ...allowed) {
  const roles = req.user?.roles ?? [];
  if (roles.includes('platform:admin')) return true;
  for (const r of allowed) if (roles.includes(r)) return true;
  forbid(res, 'missing_role:' + allowed.join('|'));
  return false;
}
