// RF2 gateway adapter: twinInventory() and the board's attack tests (RF2-Board.md,
// "Run tenant A/B crossover, wrong project, revoked role, expired claim, forged farm,
// missing AOI, malformed payload, empty raster, duplicate scene … and replay tests").
//
// Against a stand-in gateway that checks the signed farm claim the way the real one is
// described to (HMAC over v1/seconds/customer/METHOD/path, 300 s either way), and can
// refuse a claim it has seen before. The app runs in this process, as in relay.test.mjs.
// A fixture pass is not the live integration receipt: docs/features/rf2-gateway.md.
// All AOIs, projects and customers here are made up.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHmac } from 'node:crypto';

process.env.FARM_RF2 = '1';
const harness = await import('./harness.mjs');
const { start, stop, login, fakePort } = harness;
const GW_PORT = fakePort(1); const APP_PORT = fakePort(2); const ELSEWHERE_PORT = fakePort(3);
process.env.ALPHAGEO_GATEWAY_ORIGIN = `http://127.0.0.1:${GW_PORT}`;
process.env.ALPHAGEO_HARVEST_TOKEN = 'relay-rf2-token';
delete process.env.ALPHAGEO_GATEWAY_BASIC;
process.env.EMAIL_DRAIN_DISABLED = '1';
const KEY = 'relay-rf2-claim-key';
process.env.ALPHAGEO_FARM_CLAIM_KEY = KEY;
const { DEADLINES } = await import('../../api/v1/farm/gateway/rules.mjs');
const { TWIN_SCHEMA } = await import('../../api/v1/farm/gateway/twins-check.mjs');
let handleV1; let twinInventory; let invalidateRevocation;
const db = { query: (...a) => harness.db.query(...a) };
const CAPS = ['gateway-scan', 'auto-trace'];
const NORMAL = { ...DEADLINES };

// --- the stand-in gateway, which checks the claim ---------------------------------
const sign = (tenant, method, path, ts) => createHmac('sha256', KEY).update(['v1', ts, tenant, method, path].join('\n')).digest('hex');
const gw = { calls: [], on: {}, skewS: 0, replayGuard: false, seen: new Set() };
function verify(req, path) {
  const tenant = req.headers['x-farm-tenant']; const claim = String(req.headers['x-farm-claim'] ?? '');
  const [v, ts, mac] = claim.split(':');
  if (!tenant || v !== 'v1' || !/^\d+$/.test(ts ?? '') || !mac) return 'missing';
  if (Math.abs(Date.now() / 1000 + gw.skewS - Number(ts)) > 300) return 'expired';
  if (mac !== sign(tenant, req.method, path, ts)) return 'bad_signature';
  if (gw.replayGuard && gw.seen.has(claim)) return 'replayed';
  gw.seen.add(claim);
  return null;
}
const gwServer = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    const call = { method: req.method, path: u.pathname, query: u.searchParams, auth: req.headers.authorization, tenant: req.headers['x-farm-tenant'], claim: req.headers['x-farm-claim'] };
    gw.calls.push(call);
    if (u.pathname.startsWith('/api/farm/')) {
      const bad = verify(req, u.pathname);
      call.verdict = bad;
      if (bad) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ detail: `claim ${bad}` })); }
    }
    const h = gw.on[u.pathname];
    if (h) return h(call, res);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
});
const elsewhere = { calls: 0 };
const elsewhereServer = http.createServer((req, res) => { elsewhere.calls += 1; req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); });
const answer = (status, body, type = 'application/json') => (_c, res) => { res.writeHead(status, { 'content-type': type }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
const twin = (aoi, project, over = {}) => ({ schema: TWIN_SCHEMA, active: true, aoiId: aoi, projectId: project, signals: [{ id: 's' }], rasters: [{ id: 'r1' }, { id: 'r2' }], orbiters: [{ id: 'o' }], ...over });

// --- the app, in this process --------------------------------------------------------
const appServer = http.createServer(async (req, res) => {
  try { if (!(await handleV1(req, res))) { res.writeHead(404); res.end(); } }
  catch (err) { res.writeHead(500); res.end(String(err)); }
});
async function call(who, method, path, body, extra = {}) {
  const headers = { authorization: `Bearer ${who.token}`, 'x-tenant-id': who.tenant, 'x-access-pass': who.pass, ...extra };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`http://127.0.0.1:${APP_PORT}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, text };
}
async function own(who, id) {
  gw.on['/api/aoi/from-geom'] = answer(200, { aoi_id: id });
  const r = await call(who, 'POST', '/farm/gw/aoi/from-geom', { name: 'N', geom_geojson: { type: 'Polygon', coordinates: [] } });
  assert.equal(r.status, 200, r.text);
  gw.calls.length = 0; gw.on = {};
}
// What server code would pass: the session's customer, never a browser's word.
const reqOf = (who) => ({ tenant: { id: who.tenant }, user: { sub: who.id, roles: ['account:owner'] } });

let owner; let rival;
const P_OWNER = 'farm:project-owner'; const P_RIVAL = 'farm:project-rival';
const listen = (s, p) => new Promise((r) => { s.listen(p, '127.0.0.1', r); });
const close = (s) => new Promise((r) => { s.closeAllConnections(); s.close(r); });

before(async () => {
  await listen(gwServer, GW_PORT); await listen(elsewhereServer, ELSEWHERE_PORT);
  await start();
  ({ handleV1 } = await import('../../api/v1/index.mjs'));
  ({ twinInventory } = await import('../../api/v1/farm/gateway.mjs'));
  ({ invalidateRevocation } = await import('../../api/v1/middleware/revocation.mjs'));
  await listen(appServer, APP_PORT);
  await db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', ['on', CAPS]);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  [owner, rival] = await Promise.all([login('owner', 'demo-buyer'), login('owner', 'acme-produce')]);
  await own(owner, 'aoi-owner');
  await own(rival, 'aoi-rival');
});
after(async () => { await close(appServer); await stop(); await close(gwServer); await close(elsewhereServer); });
beforeEach(() => {
  gw.calls.length = 0; gw.on = {}; gw.skewS = 0; gw.replayGuard = false; gw.seen.clear(); elsewhere.calls = 0;
  Object.assign(DEADLINES, NORMAL);
  process.env.FARM_RF2 = '1'; process.env.ALPHAGEO_FARM_CLAIM_KEY = KEY;
});

describe('a twin that passes', () => {
  test('gives counts only, for the session\'s customer, signed for that customer', async () => {
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER, { geometry: { type: 'Polygon' }, name: 'Secret field' }));
    const r = await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER });
    assert.deepEqual(r, { ok: true, aoiId: 'aoi-owner', projectId: P_OWNER, inventory: { signals: 1, rasters: 2, orbiters: 1, repeatedRasters: 0 } });
    assert.equal(gw.calls.length, 1);
    assert.deepEqual([gw.calls[0].tenant, gw.calls[0].verdict, gw.calls[0].auth], [owner.tenant, null, 'Bearer relay-rf2-token']);
  });
});

describe('the board\'s attack tests', () => {
  test('tenant A/B crossover: another customer\'s AOI is not found, and the gateway is not asked', async () => {
    assert.deepEqual(await twinInventory(reqOf(rival), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'not_found' });
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-rival', projectId: P_RIVAL }), { ok: false, reason: 'not_found' });
    const r = await call(rival, 'GET', '/farm/gw/twins/aoi-owner');
    assert.deepEqual([r.status, r.json?.error], [404, 'not_found']);
    assert.equal(gw.calls.length, 0);
  });
  test('wrong project: a twin for another project is not used', async () => {
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_RIVAL));
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'wrong_project' });
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', undefined));
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'wrong_project' });
  });
  test('revoked role: a revoked sign-in gets nothing, and the gateway is not asked', async () => {
    const gone = await login('owner', 'demo-buyer');
    const jti = JSON.parse(Buffer.from(gone.token.split('.')[1], 'base64url').toString()).jti;
    assert.ok(jti, 'the sign-in carries a jti');
    await db.query(`INSERT INTO iam.token_revocation (jti, tenant_id, reason, expires_at) VALUES ($1, $2, 'test', now() + interval '1 hour') ON CONFLICT (jti) DO NOTHING`, [jti, gone.tenant]);
    invalidateRevocation(jti);
    const r = await call(gone, 'GET', '/farm/gw/twins/aoi-owner');
    assert.equal(r.status, 401, r.text);
    assert.equal(gw.calls.length, 0);
  });
  test('revoked feature: a customer who may not use gateway scans gets nothing', async () => {
    await db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', ['planned', 'gateway-scan']);
    try {
      assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'not_allowed' });
      assert.equal((await call(owner, 'GET', '/farm/gw/twins/aoi-owner')).status, 403);
      assert.equal(gw.calls.length, 0);
    } finally {
      await db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', ['on', 'gateway-scan']);
    }
  });
  test('expired claim: a gateway whose clock is ten minutes on refuses it, and no data comes back', async () => {
    gw.skewS = 600;
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER));
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'upstream_refused' });
    assert.equal(gw.calls[0].verdict, 'expired');
    const r = await call(owner, 'GET', '/farm/gw/twins/aoi-owner');
    assert.deepEqual([r.status, r.json?.error], [502, 'gateway_not_answering']);
    assert.doesNotMatch(r.text, /aoi-owner|project|claim/);
  });
  test('forged farm: headers, query and ids from the browser do not change whose call it is', async () => {
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER));
    const forged = `v1:${Math.floor(Date.now() / 1000)}:${'0'.repeat(64)}`;
    const r = await call(owner, 'GET', `/farm/gw/twins/aoi-owner?tenant_id=${rival.tenant}`, undefined, { 'x-farm-tenant': rival.tenant, 'x-farm-claim': forged });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([gw.calls[0].tenant, gw.calls[0].verdict], [owner.tenant, null]);
    assert.notEqual(gw.calls[0].claim, forged);
    // An AOI that is not an id at all never reaches the gateway.
    for (const aoiId of ['aoi-owner/../aoi-rival', 'aoi-owner?x=1', 'aoi.owner', '']) {
      assert.deepEqual(await twinInventory(reqOf(owner), { aoiId, projectId: P_OWNER }), { ok: false, reason: 'bad_request' }, aoiId);
    }
    assert.equal(gw.calls.length, 1);
  });
  test('a claim captured for one AOI or customer does not open another', async () => {
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER));
    await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER });
    const { tenant, claim } = gw.calls[0];
    const replay = (path, t = tenant) => fetch(`http://127.0.0.1:${GW_PORT}${path}`, { headers: { authorization: 'Bearer relay-rf2-token', 'x-farm-tenant': t, 'x-farm-claim': claim } });
    assert.equal((await replay('/api/farm/twins/aoi-rival')).status, 401);
    assert.equal((await replay('/api/farm/twins/aoi-owner', rival.tenant)).status, 401);
    assert.deepEqual(gw.calls.slice(1).map((c) => c.verdict), ['bad_signature', 'bad_signature']);
  });
  test('replay: a gateway that refuses a claim it has seen gives the app no data', async () => {
    gw.replayGuard = true;
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER));
    assert.equal((await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER })).ok, true);
    const { tenant, claim } = gw.calls[0];
    const again = await fetch(`http://127.0.0.1:${GW_PORT}/api/farm/twins/aoi-owner`, { headers: { authorization: 'Bearer relay-rf2-token', 'x-farm-tenant': tenant, 'x-farm-claim': claim } });
    assert.equal(again.status, 401);
    assert.equal(gw.calls[1].verdict, 'replayed');
    // When the gateway refuses a call as a replay, the app gets no data from it.
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER));
    const realVerify = gw.replayGuard; gw.replayGuard = true;
    const seenBefore = new Set(gw.seen);
    gw.seen = { has: () => true, add: () => {}, clear: () => {} };   // every claim reads as seen
    try {
      assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'upstream_refused' });
      assert.equal(gw.calls.at(-1).verdict, 'replayed');
    } finally { gw.seen = seenBefore; gw.replayGuard = realVerify; }
  });
  test('missing AOI: one the gateway does not know, and one nobody registered', async () => {
    gw.on['/api/farm/twins/aoi-owner'] = answer(404, { detail: 'unknown aoi_id' });
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'not_found' });
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-never', projectId: P_OWNER }), { ok: false, reason: 'not_found' });
    assert.deepEqual(await twinInventory(reqOf(owner), {}), { ok: false, reason: 'bad_request' });
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner' }), { ok: false, reason: 'bad_request' }, 'no project: never guessed');
    assert.equal(gw.calls.length, 1);
  });
  test('malformed payload: not JSON, the wrong type, too large, or not a twin', async () => {
    const ask = () => twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER });
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, '{"schema":"farm.twin.v1",');
    assert.equal((await ask()).reason, 'malformed');
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER), 'text/html');
    assert.equal((await ask()).reason, 'not_json');
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, JSON.stringify(twin('aoi-owner', P_OWNER, { pad: 'x'.repeat(4_100_000) })));
    assert.equal((await ask()).reason, 'too_large');
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER, { schema: 'farm.signal.v1' }));
    assert.equal((await ask()).reason, 'wrong_schema');
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER, { active: false }));
    assert.equal((await ask()).reason, 'inactive');
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-rival', P_OWNER));
    assert.equal((await ask()).reason, 'wrong_aoi');
  });
  test('empty raster list: counted as none; a list the twin leaves out stays unknown', async () => {
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER, { rasters: [], signals: undefined }));
    const r = await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER });
    assert.deepEqual(r.inventory, { signals: null, rasters: 0, orbiters: 1, repeatedRasters: 0 });
  });
  test('duplicate scene: listed as the gateway lists it, and the repeat is said', async () => {
    gw.on['/api/farm/twins/aoi-owner'] = answer(200, twin('aoi-owner', P_OWNER, { rasters: [{ id: 'scene-1' }, { id: 'scene-1' }, { id: 'scene-2' }] }));
    const r = await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER });
    assert.deepEqual([r.inventory.rasters, r.inventory.repeatedRasters], [3, 1]);
  });
  test('redirect: refused and never followed', async () => {
    for (const status of [301, 302, 307, 308]) {
      gw.on['/api/farm/twins/aoi-owner'] = (_c, res) => { res.writeHead(status, { location: `http://127.0.0.1:${ELSEWHERE_PORT}/api/farm/twins/aoi-owner` }); res.end(); };
      assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'redirect' }, String(status));
    }
    assert.equal(elsewhere.calls, 0, 'the redirect target was never called');
  });
  test('a gateway that never answers is given up on', async () => {
    DEADLINES.callMs = 400;
    gw.on['/api/farm/twins/aoi-owner'] = () => { /* never answers */ };
    const t0 = Date.now();
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'timeout' });
    assert.ok(Date.now() - t0 < 3000);
  });
});

describe('switches', () => {
  test('FARM_RF2 off: nothing, and the gateway is not asked', async () => {
    process.env.FARM_RF2 = '0';
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'off' });
    delete process.env.FARM_RF2;
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'off' });
    assert.equal(gw.calls.length, 0);
  });
  test('no claim key: refused before the gateway, as the kit requires a signed claim', async () => {
    delete process.env.ALPHAGEO_FARM_CLAIM_KEY;
    assert.deepEqual(await twinInventory(reqOf(owner), { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'claim_unconfigured' });
    assert.equal(gw.calls.length, 0);
  });
  test('no customer: refused', async () => {
    assert.deepEqual(await twinInventory({}, { aoiId: 'aoi-owner', projectId: P_OWNER }), { ok: false, reason: 'not_allowed' });
    assert.equal(gw.calls.length, 0);
  });
});
