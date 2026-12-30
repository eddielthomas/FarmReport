// Startup guard and response hardening, through a real API process.
//
// A development server (the harness) for headers, CORS and the sign-up limits, and a
// second server started as production, whose database cannot be reached, to see that
// internal error text stays in the log.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { startFakeKeycloak } from '../fixtures/fake-keycloak.mjs';
import { DEV_ONLY, CSP_POLICY } from '../../api/v1/lib/hardening.mjs';

const h = await import('./harness.mjs');
const KC_PORT = h.fakePort(1);
const APP_ORIGIN = 'http://localhost:5275';
Object.assign(process.env, {
  OIDC_ISSUER_URL: `http://127.0.0.1:${KC_PORT}/realms/report-farm`, OIDC_CLIENT_ID: 'report-farm',
  OIDC_CLIENT_SECRET: 'secret', APP_ORIGIN, ACCOUNT_ERASER: '0',
  // Self sign-up needs a server that can run the trial card check (card-gate); nothing here calls Stripe.
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_API_BASE: `http://127.0.0.1:${h.fakePort(6)}`, TRIAL_CARD_SECRET: 'c'.repeat(40),
});
const DEV = `http://127.0.0.1:${h.PORT}`;

let kc;
before(async () => { kc = await startFakeKeycloak(KC_PORT); await h.start(); });
after(async () => { await h.stop(); await kc.close(); });

const BASIC = ['x-content-type-options', 'referrer-policy', 'x-frame-options', 'content-security-policy', 'content-security-policy-report-only', 'permissions-policy'];
const signup = (base, body, headers = {}) => fetch(`${base}/api/v1/auth/signup`, {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-report-farm': '1', ...headers }, body: JSON.stringify(body),
  signal: AbortSignal.timeout(20_000),
});
const person = (i) => ({ name: 'Cap Test', email: `cap${i}-${Date.now()}@example.com`, company: `Cap Farm ${i}` });

describe('a development server', () => {
  test('API answers carry the security headers, and CORS names APP_ORIGIN', async () => {
    const r = await fetch(`${DEV}/api/v1/healthz`);
    assert.equal(r.status, 200);
    for (const k of BASIC) assert.ok(r.headers.get(k), k);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('access-control-allow-origin'), APP_ORIGIN);
    assert.equal(r.headers.get('strict-transport-security'), null, 'no HSTS outside production');
  });

  test('pages carry them too, and in development the full policy only reports', async () => {
    const r = await fetch(`${DEV}/access.html`);
    assert.equal(r.status, 200);
    for (const k of BASIC) assert.ok(r.headers.get(k), k);
    assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'none'");
    assert.equal(r.headers.get('content-security-policy-report-only'), CSP_POLICY);
    // The fonts are ours: no Google host in the policy, none in the page.
    assert.doesNotMatch(CSP_POLICY, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
    const html = await r.text();
    assert.doesNotMatch(html, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
    assert.match(html, /<link rel="stylesheet" href="\/fonts\/fonts\.css">/);
  });

  test('a preflight names APP_ORIGIN, never *', async () => {
    const r = await fetch(`${DEV}/api/v1/farm/farms`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), APP_ORIGIN);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  });

  test('a made-up X-Forwarded-For does not get round the per-address limit (no TRUST_PROXY)', async () => {
    await h.db.query('DELETE FROM platform.signup');
    for (let i = 0; i < 3; i++) {
      const r = await signup(DEV, person(`fwd${i}`), { 'x-forwarded-for': `203.0.113.${i + 1}` });
      assert.equal(r.status, 200, await r.text());
    }
    const r = await signup(DEV, person('fwd9'), { 'x-forwarded-for': '203.0.113.99' });
    assert.equal(r.status, 429);
  });

  test('refused attempts from elsewhere cannot close sign-up for everyone; real sign-ups do', async () => {
    try {
      await h.db.query('DELETE FROM platform.signup');
      await h.db.query(`INSERT INTO platform.signup (ip_hash, email, outcome)
                        SELECT md5('far' || g), 'bot' || g || '@example.com', CASE WHEN g % 2 = 0 THEN 'refused' ELSE 'exists' END
                          FROM generate_series(1, 400) g`);
      const open = await signup(DEV, person('open'));
      assert.equal(open.status, 200, await open.text());

      await h.db.query('DELETE FROM platform.signup');
      await h.db.query(`INSERT INTO platform.signup (ip_hash, email, outcome)
                        SELECT md5('far' || g), 'real' || g || '@example.com', 'created' FROM generate_series(1, 300) g`);
      const shut = await signup(DEV, person('shut'));
      assert.equal(shut.status, 429);
    } finally { await h.db.query('DELETE FROM platform.signup'); }
  });

  test('failed bot checks do not use up an address\'s sign-ups, but have a limit of their own', async () => {
    try {
      await h.db.query('DELETE FROM platform.signup');
      const first = await signup(DEV, person('mine0'));
      assert.equal(first.status, 200, await first.text());
      const { rows: [{ ip_hash }] } = await h.db.query('SELECT ip_hash FROM platform.signup LIMIT 1');
      await h.db.query(`INSERT INTO platform.signup (ip_hash, email, outcome)
                        SELECT $1, 'bot' || g || '@example.com', 'refused' FROM generate_series(1, 10) g`, [ip_hash]);
      const second = await signup(DEV, person('mine1'));
      assert.equal(second.status, 200, 'ten refused attempts do not close this address');
      await h.db.query(`INSERT INTO platform.signup (ip_hash, email, outcome)
                        SELECT $1, 'bot' || g || '@example.com', 'refused' FROM generate_series(11, 30) g`, [ip_hash]);
      assert.equal((await signup(DEV, person('mine2'))).status, 429, 'thirty in an hour do');
    } finally { await h.db.query('DELETE FROM platform.signup'); }
  });
});

// Production settings that pass the guard. Development-only settings are taken out.
function productionEnv(over = {}) {
  const env = {
    ...process.env, NODE_ENV: 'production', RWR_VERTICAL: 'farm',
    APP_ORIGIN: 'https://app.example.test', OIDC_ISSUER_URL: 'https://auth.example.test/realms/report-farm',
    OIDC_CLIENT_ID: 'report-farm', OIDC_CLIENT_SECRET: 'secret', TURNSTILE_SECRET_KEY: 'x',
    // Required in production (lib/settings-catalogue.mjs); stand-ins, not secrets.
    JWT_SECRET: 'j'.repeat(40), RWR_LOCAL_KEK: Buffer.alloc(32, 7).toString('base64'), ...over,
  };
  for (const k of [...Object.keys(DEV_ONLY), 'CORS_ORIGIN']) if (!(k in over)) delete env[k];
  return env;
}

describe('outside development the server will not start with', () => {
  const run = (over) => spawnSync(process.execPath, ['api/server.mjs'], {
    cwd: new URL('../..', import.meta.url), encoding: 'utf8', timeout: 20_000, env: productionEnv({ PORT: String(h.fakePort(5)), ...over }) });
  test('demo sign-in switched on, naming the setting', () => {
    const r = run({ ALLOW_DEV_LOGIN: '1' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /refusing to start: development-only settings must be unset outside development \(NODE_ENV=production\): ALLOW_DEV_LOGIN/);
  });
  test('test-only settings, on a server called staging', () => {
    const r = run({ NODE_ENV: 'staging', FARM_FEATURES_ONLY: 'demo', SKIP_ACCESS_GATE: '1' });
    assert.match(r.stderr, /SKIP_ACCESS_GATE, FARM_FEATURES_ONLY/);
  });
  test('a feature list left empty, which would load no features', () => {
    const r = run({ FARM_FEATURES_ONLY: '' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /development-only settings.*FARM_FEATURES_ONLY/);
  });
  test('a bot check pointed at a stand-in, or a CORS list', () => {
    assert.match(run({ TURNSTILE_VERIFY_URL: 'http://127.0.0.1:9/yes' }).stderr, /TURNSTILE_VERIFY_URL/);
    assert.match(run({ CORS_ORIGIN: 'https://a.test,https://b.test' }).stderr, /CORS_ORIGIN must be one https origin/);
  });
  test('CORS open to every site, or the wrong product', () => {
    assert.match(run({ CORS_ORIGIN: '*' }).stderr, /CORS_ORIGIN must not be \*/);
    assert.match(run({ RWR_VERTICAL: 'rwr' }).stderr, /RWR_VERTICAL must be farm/);
  });
  test('a Content Security Policy mode it does not know', () => {
    const r = run({ CSP_MODE: 'enforced' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /CSP_MODE must be report or enforce \(it is enforced\)/);
  });
});

describe('a production server whose database is down', () => {
  const PORT = h.fakePort(2);
  const BASE = `http://127.0.0.1:${PORT}`;
  let child; let log = '';
  before(async () => {
    const env = productionEnv({ PORT: String(PORT), PGPORT: String(h.fakePort(3)), EMAIL_DRAIN_DISABLED: '1', MIGRATE_ON_BOOT: '0',
      // The card check can run, so sign-up is on and its request reaches the (missing) database.
      STRIPE_API_BASE: `https://127.0.0.1:${h.fakePort(6)}` });
    // No CSP_MODE at all: a server enforces by default (owner's decision, 2026-12-29).
    delete env.CSP_MODE;
    child = spawn(process.execPath, ['api/server.mjs'], {
      cwd: new URL('../..', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'], env,
    });
    child.stdout.on('data', (d) => { log += d; });
    child.stderr.on('data', (d) => { log += d; });
    for (let i = 0; i < 120; i++) {
      if (child.exitCode !== null) throw new Error(`production server exited:\n${log.slice(-3000)}`);
      try { if ((await fetch(`${BASE}/api/v1/healthz`)).ok) return; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`production server did not come up:\n${log.slice(-3000)}`);
  });
  after(async () => {
    if (child && child.exitCode === null) { child.kill(); await new Promise((r) => { child.once('exit', r); setTimeout(r, 5000); }); }
  });

  test('says what will not work, without stopping', () => {
    assert.match(log, /"src":"api","msg":"warning: RESEND_API_KEY is not set: no email is sent/);
  });

  test('CSP_MODE unset: the full policy enforced, and no report-only header', async () => {
    const r = await fetch(`${BASE}/api/v1/healthz`);
    assert.equal(r.headers.get('content-security-policy'), CSP_POLICY);
    assert.equal(r.headers.get('content-security-policy-report-only'), null);
  });

  test('adds HSTS, and CORS names APP_ORIGIN', async () => {
    const r = await fetch(`${BASE}/api/v1/healthz`);
    assert.equal(r.headers.get('strict-transport-security'), 'max-age=15552000');
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://app.example.test');
  });

  test('an internal error says only that, and the detail goes to the log', async () => {
    const r = await signup(BASE, person('down'));
    assert.equal(r.status, 500);
    const body = await r.json();
    assert.deepEqual(body, { success: false, error: 'internal_error' });
    const id = r.headers.get('x-request-id');
    assert.ok(id);
    assert.ok(log.includes(`"src":"api/v1","msg":"error request=${id}:`), 'the id the customer sees finds the log line');
    assert.match(log, /"src":"api\/v1","msg":"error request=[^\n]*ECONNREFUSED/);
  });

  test('the older probes keep their internal text out of the answer too', async () => {
    const r = await fetch(`${BASE}/readyz`);
    const body = await r.json();
    assert.equal(r.status, 503, JSON.stringify(body));
    assert.equal(Object.hasOwn(body, 'detail'), false, JSON.stringify(body));
    // The readiness check never puts the database error in its answer (detail only with the health token).
    assert.doesNotMatch(JSON.stringify(body), /ECONNREFUSED|5403/);
  });

  test('live chat (socket.io) allows only APP_ORIGIN, never localhost', async () => {
    const poll = (origin) => fetch(`${BASE}/socket.io/?EIO=4&transport=polling`, { headers: { origin } });
    const local = await poll('http://localhost:5173');
    assert.equal(local.headers.get('access-control-allow-origin'), null);
    const own = await poll('https://app.example.test');
    assert.equal(own.headers.get('access-control-allow-origin'), 'https://app.example.test');
  });
});
