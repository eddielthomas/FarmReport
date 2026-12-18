// A stand-in for Keycloak: real signed tokens, PKCE checked, users in memory.
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const REALM = '/realms/report-farm';
const OIDC = `${REALM}/protocol/openid-connect`;

export async function startFakeKeycloak(port) {
  const issuer = `http://127.0.0.1:${port}${REALM}`;
  const good = await generateKeyPair('RS256');
  const bad = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(good.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codes = new Map();
  const kc = {
    issuer, users: new Map(), emails: [], mailWorks: true, down: false,
    addUser(email, { verified = true, password = true } = {}) {
      const u = { id: randomUUID(), email, emailVerified: verified, password };
      kc.users.set(u.id, u);
      return u;
    },
    sign(claims, { key = good.privateKey, aud = 'report-farm', iss = issuer } = {}) {
      return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(iss).setAudience(aud)
        .setIssuedAt().setExpirationTime('5m').sign(key);
    },
    badKey: bad.privateKey,
    // What the sign-in page does: the person proves who they are, and gets a code.
    async approve(authorizeUrl, user, { claims = {}, signWith = {} } = {}) {
      const p = new URL(authorizeUrl).searchParams;
      const code = randomUUID(); const sid = randomUUID();
      codes.set(code, {
        challenge: p.get('code_challenge'),
        idToken: await kc.sign({ sub: user.id, email: user.email, email_verified: user.emailVerified, sid, nonce: p.get('nonce'), ...claims }, signWith),
      });
      return { code, sid, state: p.get('state') };
    },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    const url = new URL(req.url, 'http://x');
    if (kc.down) return json(res, 503, {});
    if (url.pathname === `${OIDC}/certs`) return json(res, 200, { keys: [jwk] });
    if (url.pathname === `${OIDC}/token`) {
      const f = new URLSearchParams(text);
      if (f.get('client_secret') !== 'secret') return json(res, 401, { error: 'unauthorized_client' });
      if (f.get('grant_type') === 'client_credentials') return json(res, 200, { access_token: 'admin', expires_in: 60 });
      const c = codes.get(f.get('code'));
      codes.delete(f.get('code'));   // once only
      const proof = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
      return c && c.challenge === proof ? json(res, 200, { id_token: c.idToken, access_token: 'x' }) : json(res, 400, { error: 'invalid_grant' });
    }
    if (req.headers.authorization !== 'Bearer admin') return json(res, 401, {});
    const admin = url.pathname.replace('/admin/realms/report-farm', '');
    if (admin === '/users' && req.method === 'GET') return json(res, 200, [...kc.users.values()].filter((u) => u.email === url.searchParams.get('email')));
    if (admin === '/users' && req.method === 'POST') { kc.addUser(JSON.parse(text).email, { verified: false, password: false }); return json(res, 201); }
    const del = req.method === 'DELETE' && admin.match(/^\/users\/([^/]+)$/);
    if (del) return json(res, kc.users.delete(del[1]) ? 204 : 404);
    const m = admin.match(/^\/users\/([^/]+)\/(execute-actions-email|credentials)$/);
    const user = m && kc.users.get(m[1]);
    if (!user) return json(res, 404, {});
    if (m[2] === 'credentials') return json(res, 200, user.password ? [{ type: 'password' }] : []);
    if (!kc.mailWorks) return json(res, 500, { errorMessage: 'Failed to send execute actions email' });
    kc.emails.push({ to: user.email, actions: JSON.parse(text) });
    return json(res, 204);
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  return kc;
}
