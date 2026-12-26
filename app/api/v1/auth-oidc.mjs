// =============================================================================
// /api/v1/auth/*: signing in and out through Keycloak.
// -----------------------------------------------------------------------------
//   GET  /auth/config                    how this server signs people in
//   GET  /auth/oidc/login?next=          to Keycloak's sign-in page
//   GET  /auth/oidc/callback             back from it, with a one-time code
//   GET  /auth/session                   who is signed in (never an error)
//   POST /auth/logout                    → { url } to finish signing out at Keycloak
//   POST /auth/oidc/backchannel-logout   Keycloak telling us a session ended
//
// A person gets in only if someone gave them access: their Keycloak account must match
// a row in iam.user_profile, by id, or the first time by an email address Keycloak has
// confirmed is theirs. Having a Keycloak account is not enough.
// =============================================================================

import { createHash, randomBytes } from 'node:crypto';
import { q } from './db/pool.mjs';
import { readBody, ok, send } from './http.mjs';
import { recordAudit } from './audit.mjs';
import { signupOn } from './auth-signup.mjs';
import { cardCheckOn } from './billing/trial-card.mjs';
import * as kc from './iam/keycloak.mjs';
import { clearSessionCookie, endSessions, loadSession, readCookie, sessionUser, setCookie, startSession } from './middleware/session.mjs';

const FLOW_COOKIE = 'rf.signin';
const FLOW_PATH = '/api/v1/auth/oidc';
const b64 = (n) => randomBytes(n).toString('base64url');

const devLoginOn = () => process.env.NODE_ENV === 'development' && process.env.ALLOW_DEV_LOGIN === '1';
export const config = (_req, res) => ok(res, {
  sign_in: kc.configured(), demo: devLoginOn(),
  sign_up: signupOn(), bot_check_key: signupOn() ? process.env.TURNSTILE_SITE_KEY || null : null,
  // A new trial is asked to check a card (billing/trial-card.mjs): the sign-up page says so only then.
  card_check: signupOn() && cardCheckOn(),
});

function go(res, url) {
  res.writeHead(302, { location: url, 'cache-control': 'no-store' });
  res.end();
}
const fail = (res, code) => go(res, `/login.html?error=${code}`);

// Only a path on this site, so the link cannot be used to send people elsewhere.
const safeNext = (v) => (/^\/[a-z0-9-]+\.html(\?[^#\s\\]*)?$/i.test(v ?? '') ? v : '');

export function login(req, res) {
  if (!kc.configured()) return fail(res, 'not_configured');
  const params = new URL(req.url, 'http://x').searchParams;
  const flow = { state: b64(16), nonce: b64(16), verifier: b64(32), next: safeNext(params.get('next')) };
  setCookie(res, FLOW_COOKIE, JSON.stringify(flow), { maxAge: 900, path: FLOW_PATH });
  go(res, kc.authorizeUrl({ ...flow, challenge: createHash('sha256').update(flow.verifier).digest('base64url') }));
}

export async function callback(req, res) {
  if (!kc.configured()) return fail(res, 'not_configured');
  const params = new URL(req.url, 'http://x').searchParams;
  let flow = null;
  try { flow = JSON.parse(readCookie(req, FLOW_COOKIE) ?? 'null'); } catch { /* treated as missing */ }
  setCookie(res, FLOW_COOKIE, '', { maxAge: 0, path: FLOW_PATH });
  // Missing or different: the page sat too long, or this visit was not started here.
  if (!flow?.state || flow.state !== params.get('state')) return fail(res, 'try_again');
  if (params.get('error') || !params.get('code')) return fail(res, 'try_again');

  let who;
  try { who = await kc.exchangeCode({ code: params.get('code'), verifier: flow.verifier, nonce: flow.nonce }); }
  catch (err) {
    console.error('[sign-in] code exchange failed:', err?.message ?? err);
    return fail(res, 'try_again');
  }
  const { sub, email, email_verified: emailVerified, sid } = who.claims;

  if (email && emailVerified === true) {
    await q('UPDATE iam.user_profile SET keycloak_user_id = $1 WHERE lower(email) = lower($2) AND keycloak_user_id IS NULL', [sub, email]);
  }
  const { rows: [user] } = await q(
    `SELECT u.id, u.tenant_id, u.email, t.slug FROM iam.user_profile u
       JOIN iam.tenant t ON t.id = u.tenant_id AND t.status IN ('active', 'trial')
      WHERE u.keycloak_user_id = $1 AND u.status = 'active'
      ORDER BY u.last_login_at DESC NULLS LAST, u.created_at LIMIT 1`, [sub]);
  if (!user) return fail(res, 'no_access');

  await startSession(req, res, { userId: user.id, tenantId: user.tenant_id, sid, idToken: who.idToken });
  req.user = { sub: user.id, email: user.email };
  req.tenant = { id: user.tenant_id, slug: user.slug };
  recordAudit({ req, action: 'auth.sign_in', resource: 'iam.session', resourceId: user.id, payload: {} });
  go(res, `/login.html${flow.next ? `?next=${encodeURIComponent(flow.next)}` : ''}`);
}

export async function session(req, res) {
  const s = await loadSession(req);
  if (!s) return ok(res, { authenticated: false });
  const { rows: accounts } = s.keycloak_user_id ? await q(
    `SELECT t.slug, t.display_name AS name FROM iam.user_profile u JOIN iam.tenant t ON t.id = u.tenant_id AND t.status IN ('active', 'trial')
      WHERE u.keycloak_user_id = $1 AND u.status = 'active' ORDER BY t.display_name`, [s.keycloak_user_id]) : { rows: [] };
  ok(res, {
    authenticated: true,
    user: { id: s.user_id, email: s.email, display_name: s.display_name, roles: s.roles ?? [],
      tenant_id: s.tenant_id, tenant_slug: s.tenant_slug, tenant_name: s.tenant_name, org: (await sessionUser(s)).org,
      // Set when they see only one supplier's farms (docs/core/suppliers.md); the menu hides what they cannot use.
      supplier_id: s.supplier_id ?? null },
    accounts,
  });
}

export async function logout(req, res) {
  const s = await loadSession(req);
  clearSessionCookie(res);
  if (!s) return ok(res, { url: '/login.html' });
  await endSessions('id', s.id, 'signed_out');
  ok(res, { url: kc.configured() ? kc.logoutUrl(s.id_token) : '/login.html' });
}

export async function backchannelLogout(req, res) {
  if (!kc.configured()) return send(res, 404, { success: false, error: 'not_found' });
  try {
    const body = new URLSearchParams(String((await readBody(req)) ?? ''));
    const c = await kc.verifyLogoutToken(body.get('logout_token') ?? '');
    if (c.sid) await endSessions('sid', c.sid, 'signed_out_at_keycloak');
    else {
      const { rows } = await q('SELECT id FROM iam.user_profile WHERE keycloak_user_id = $1', [c.sub]);
      for (const u of rows) await endSessions('user', u.id, 'signed_out_at_keycloak');
    }
    ok(res, {});
  } catch (err) {
    console.warn('[sign-in] logout notice refused:', err?.message ?? err);
    send(res, 400, { success: false, error: 'invalid_logout_token' });
  }
}
