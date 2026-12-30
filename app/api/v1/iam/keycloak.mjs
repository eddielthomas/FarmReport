// =============================================================================
// iam/keycloak.mjs: everything Report.Farm asks of Keycloak.
// -----------------------------------------------------------------------------
// One confidential client does both jobs: signing people in, and (through its service
// account, which may manage users and nothing else) creating accounts for people who
// are invited. Keycloak sends its own emails.
//
//   OIDC_ISSUER_URL      https://auth.example.com/realms/report-farm
//   OIDC_CLIENT_ID       report-farm
//   OIDC_CLIENT_SECRET
//   APP_ORIGIN           https://app.example.com   (where people come back to)
// =============================================================================

import { createRemoteJWKSet, jwtVerify } from 'jose';

const cfg = () => ({
  issuer: (process.env.OIDC_ISSUER_URL ?? '').replace(/\/+$/, ''),
  clientId: process.env.OIDC_CLIENT_ID ?? '',
  secret: process.env.OIDC_CLIENT_SECRET ?? '',
  origin: (process.env.APP_ORIGIN ?? '').replace(/\/+$/, ''),
});
export const configured = () => { const c = cfg(); return !!(c.issuer && c.clientId && c.secret && c.origin); };

const oidc = (path) => `${cfg().issuer}/protocol/openid-connect/${path}`;
const callbackUrl = () => `${cfg().origin}/api/v1/auth/oidc/callback`;
const timeout = () => AbortSignal.timeout(10_000);

export function authorizeUrl({ state, nonce, challenge, loginHint }) {
  const u = new URL(oidc('auth'));
  for (const [k, v] of Object.entries({
    response_type: 'code', client_id: cfg().clientId, redirect_uri: callbackUrl(), scope: 'openid email profile',
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256', ...(loginHint ? { login_hint: loginHint } : {}),
  })) u.searchParams.set(k, v);
  return u.href;
}

async function token(params) {
  const { clientId, secret } = cfg();
  const r = await fetch(oidc('token'), {
    method: 'POST', signal: timeout(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: secret, ...params }),
  });
  if (!r.ok) throw new Error(`keycloak token ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

let keys; let keysFor;
async function verify(jwt) {
  const { issuer, clientId } = cfg();
  if (keysFor !== issuer) { keys = createRemoteJWKSet(new URL(oidc('certs')), { timeoutDuration: 10_000 }); keysFor = issuer; }
  const { payload } = await jwtVerify(jwt, keys, { issuer, audience: clientId });
  return payload;
}

export async function exchangeCode({ code, verifier, nonce }) {
  const t = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callbackUrl() });
  const claims = await verify(t.id_token);
  if (claims.nonce !== nonce) throw new Error('nonce mismatch');
  return { claims, idToken: t.id_token };
}

// Keycloak calls this when a session is ended on its side.
export async function verifyLogoutToken(jwt) {
  const c = await verify(jwt);
  if (c.nonce !== undefined || !c.events?.['http://schemas.openid.net/event/backchannel-logout']) throw new Error('not a logout token');
  return c;
}

export function logoutUrl(idToken) {
  const { clientId, origin } = cfg();
  const u = new URL(oidc('logout'));
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('post_logout_redirect_uri', `${origin}/login.html`);
  if (idToken) u.searchParams.set('id_token_hint', idToken);
  return u.href;
}

// --- managing people --------------------------------------------------------------
let admin = { token: null, until: 0 };
async function adminFetch(path, { method = 'GET', body } = {}) {
  if (Date.now() > admin.until) {
    const t = await token({ grant_type: 'client_credentials' });
    admin = { token: t.access_token, until: Date.now() + (t.expires_in - 20) * 1000 };
  }
  const base = cfg().issuer.replace('/realms/', '/admin/realms/');
  const r = await fetch(base + path, {
    method, signal: timeout(),
    headers: { authorization: `Bearer ${admin.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) admin = { token: null, until: 0 };
  return r;
}

async function findUser(email) {
  const r = await adminFetch(`/users?exact=true&email=${encodeURIComponent(email)}`);
  if (!r.ok) throw new Error(`keycloak find user ${r.status}`);
  return (await r.json())[0] ?? null;
}

// → { id, isNew }. Never changes someone who already has an account: they may belong to
// another customer too.
export async function ensureUser({ email, name }) {
  const found = await findUser(email);
  if (found) return { id: found.id, isNew: false };
  const [firstName, ...rest] = name.trim().split(/\s+/);
  const r = await adminFetch('/users', { method: 'POST', body: {
    username: email, email, enabled: true, emailVerified: false, firstName, lastName: rest.join(' ') || undefined } });
  if (r.status !== 201 && r.status !== 409) throw new Error(`keycloak create user ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const made = await findUser(email);
  if (!made) throw new Error('keycloak did not return the new user');
  return { id: made.id, isNew: r.status === 201 };
}

// Asks Keycloak to email a link for choosing a password. Following it also proves the
// address is theirs. → false when the email could not be sent.
export async function sendSetupEmail(keycloakUserId) {
  const { clientId, origin } = cfg();
  const qs = new URLSearchParams({ client_id: clientId, redirect_uri: `${origin}/login.html`, lifespan: String(72 * 3600) });
  const r = await adminFetch(`/users/${keycloakUserId}/execute-actions-email?${qs}`, { method: 'PUT', body: ['UPDATE_PASSWORD'] });
  if (!r.ok) console.warn('[keycloak] setup email failed:', r.status, (await r.text()).slice(0, 200));
  return r.ok;
}

// True once they have chosen a password, so "resend" knows whether it makes sense.
export async function hasPassword(keycloakUserId) {
  const r = await adminFetch(`/users/${keycloakUserId}/credentials`);
  if (!r.ok) throw new Error(`keycloak credentials ${r.status}`);
  return (await r.json()).some((c) => c.type === 'password');
}

// Deletes a sign-in. Only for people who belong to no account any more (close-account.mjs).
export async function deleteUser(keycloakUserId) {
  const r = await adminFetch(`/users/${encodeURIComponent(keycloakUserId)}`, { method: 'DELETE' });
  if (!r.ok && r.status !== 404) throw new Error(`keycloak delete user ${r.status}`);
}
