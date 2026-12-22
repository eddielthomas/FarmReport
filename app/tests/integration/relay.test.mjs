// Gateway relay: deadlines, whose customer id goes out, whose AOI and job ids may be read,
// and what the customer is told.
//
// The harness pins the API process to a gateway that does not exist (port 9), so the
// relay is exercised here in this process instead: the real /api/v1 router, real
// sign-in and the test database, with the gateway origin pointed at a stand-in.
import test, { before, after, beforeEach, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';

const harness = await import('./harness.mjs');
const { start, stop, login, fakePort } = harness;
const GW_PORT = fakePort(1); const APP_PORT = fakePort(2);
// After the harness (which sets its own gateway env), before the relay is loaded.
process.env.ALPHAGEO_GATEWAY_ORIGIN = `http://127.0.0.1:${GW_PORT}`;
process.env.ALPHAGEO_HARVEST_TOKEN = 'relay-test-token';
delete process.env.ALPHAGEO_GATEWAY_BASIC;
process.env.EMAIL_DRAIN_DISABLED = '1'; // the API process drains; this one must not
const { DEADLINES, NOT_ANSWERING_MESSAGE, SCAN_UNKNOWN_MESSAGE } = await import('../../api/v1/farm/gateway/rules.mjs');
let handleV1; // loaded once the test database exists
const db = { query: (...a) => harness.db.query(...a) };
const NORMAL = { ...DEADLINES };
const CAPS = ['gateway-scan', 'auto-trace'];

// --- the stand-in gateway ----------------------------------------------------------
// gw.on[path] = (call, res) => …  decides an answer; the default is 200 {ok:true}.
const gw = { calls: [], on: {} };
const gwServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    const call = { method: req.method, path: u.pathname, query: u.searchParams, auth: req.headers.authorization, tenant: req.headers['x-farm-tenant'], claim: req.headers['x-farm-claim'], body: body ? JSON.parse(body) : null };
    gw.calls.push(call);
    const h = gw.on[u.pathname];
    if (h) return h(call, res);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, jobId: 'job-1' }));
  });
});
const answer = (status, body) => (_c, res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };

// --- the app, in this process --------------------------------------------------------
const appServer = http.createServer(async (req, res) => {
  try { if (!(await handleV1(req, res))) { res.writeHead(404); res.end(); } }
  catch (err) { res.writeHead(500); res.end(String(err)); }
});
async function call(who, method, path, body, { rawBody } = {}) {
  const headers = { authorization: `Bearer ${who.token}`, 'x-tenant-id': who.tenant, 'x-access-pass': who.pass };
  if (body !== undefined || rawBody !== undefined) headers['content-type'] = 'application/json';
  const t0 = Date.now();
  const r = await fetch(`http://127.0.0.1:${APP_PORT}/api/v1${path}`, {
    method, headers, body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)), signal: AbortSignal.timeout(15_000),
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* SSE or empty */ }
  return { status: r.status, json, text, ms: Date.now() - t0, type: r.headers.get('content-type') };
}

// The raw path, not normalized by a client (so '..' and %0A reach the router as sent).
function rawGet(who, path) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: APP_PORT, method: 'GET', path: `/api/v1${path}`,
      headers: { authorization: `Bearer ${who.token}`, 'x-tenant-id': who.tenant, 'x-access-pass': who.pass } }, (res) => {
      let text = ''; res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* */ } resolve({ status: res.statusCode, json, text }); });
    });
    r.on('error', reject); r.setTimeout(15_000, () => r.destroy(new Error('timeout'))); r.end();
  });
}

// Make an AOI or job id `who`'s own, the way the app does: the gateway names it in
// its yes to an outline (aoi) or a scan (job).
async function claim(who, kind, id) {
  if (kind === 'aoi') {
    gw.on['/api/aoi/from-geom'] = answer(200, { aoi_id: id });
    const r = await call(who, 'POST', '/farm/gw/aoi/from-geom', { name: 'N', geom_geojson: { type: 'Polygon', coordinates: [] } });
    assert.equal(r.status, 200, r.text);
  } else {
    gw.on['/api/farm/scan'] = answer(202, { jobId: id });
    const r = await call(who, 'POST', '/farm/gw/scan', {});
    assert.equal(r.status, 202, r.text);
  }
  gw.calls.length = 0; gw.on = {};
}

let owner; let viewer; let rival;
const OTHER = '22222222-2222-2222-2222-222222222222';
const listen = (s, p) => new Promise((r) => { s.listen(p, '127.0.0.1', r); });
const close = (s) => new Promise((r) => { s.closeAllConnections(); s.close(r); });

before(async () => {
  await listen(gwServer, GW_PORT);
  await start();
  ({ handleV1 } = await import('../../api/v1/index.mjs'));
  await listen(appServer, APP_PORT);
  await db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', ['on', CAPS]);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  [owner, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  await claim(owner, 'aoi', 'aoi-1');
  await claim(rival, 'aoi', 'aoi-2');
});
after(async () => { await close(appServer); await stop(); await close(gwServer); });
beforeEach(() => { gw.calls.length = 0; gw.on = {}; Object.assign(DEADLINES, NORMAL); });

describe('whose customer id the gateway sees', () => {
  test('a scan carries the signed-in customer, even when the body names another', async () => {
    const r = await call(owner, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-1', signals: ['ndvi'], tenant_id: OTHER, tenantId: OTHER });
    assert.equal(r.status, 200, r.text);
    assert.equal(gw.calls.length, 1);
    assert.deepEqual(gw.calls[0].body, { aoi_id: 'aoi-1', signals: ['ndvi'], tenant_id: owner.tenant });
    assert.equal(gw.calls[0].auth, 'Bearer relay-test-token');
  });
  test('another customer\'s scan carries their own id', async () => {
    await call(rival, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-2', tenant_id: owner.tenant });
    assert.equal(gw.calls[0].body.tenant_id, rival.tenant);
    assert.notEqual(rival.tenant, owner.tenant);
  });
  test('outline and vision bodies lose any customer id', async () => {
    gw.on['/api/aoi/from-geom'] = answer(200, { aoi_id: 'a9' });
    const a = await call(owner, 'POST', '/farm/gw/aoi/from-geom', { name: 'North', geom_geojson: { type: 'Polygon', coordinates: [] }, tenant_id: OTHER });
    assert.equal(a.status, 200, a.text);
    assert.deepEqual(a.json, { aoi_id: 'a9' });
    const v = await call(owner, 'POST', '/farm/gw/vision/delineate', { point: { lat: 41.6, lon: -93.6 }, tenantId: OTHER });
    assert.equal(v.status, 200, v.text);
    assert.deepEqual(gw.calls.map((c) => c.body), [{ name: 'North', geom_geojson: { type: 'Polygon', coordinates: [] } }, { point: { lat: 41.6, lon: -93.6 } }]);
  });
  test('a query string loses any customer id', async () => {
    const r = await call(owner, 'GET', `/farm/gw/signals-by-bbox?bbox=-93.7,41.5,-93.6,41.6&tenant_id=${OTHER}&limit=5`);
    assert.equal(r.status, 200, r.text);
    assert.equal(gw.calls[0].query.get('tenant_id'), null);
    assert.equal(gw.calls[0].query.get('bbox'), '-93.7,41.5,-93.6,41.6');
    assert.equal(gw.calls[0].query.get('limit'), '5');
  });
});

describe('the signed customer claim', () => {
  const KEY = 'relay-claim-key';
  const sign = (tenant, method, path, ts) =>
    createHmac('sha256', KEY).update(['v1', ts, tenant, method, path].join('\n')).digest('hex');
  const check = (c, method, path) => {
    const [v, ts, mac] = String(c.claim).split(':');
    assert.equal(v, 'v1');
    assert.ok(Math.abs(Number(ts) - Date.now() / 1000) < 5, 'fresh timestamp');
    assert.equal(mac, sign(c.tenant, method, path, ts));
  };
  afterEach(() => { delete process.env.ALPHAGEO_FARM_CLAIM_KEY; });

  test('no key: no claim headers go out', async () => {
    delete process.env.ALPHAGEO_FARM_CLAIM_KEY;
    await call(owner, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-1' });
    assert.equal(gw.calls[0].tenant, undefined);
    assert.equal(gw.calls[0].claim, undefined);
  });
  test('with a key: scan, job, twin, signals and events are signed for the session\'s customer', async () => {
    process.env.ALPHAGEO_FARM_CLAIM_KEY = KEY;
    const s = await call(owner, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-1', tenant_id: OTHER });
    assert.equal(s.status, 200, s.text);
    assert.equal(gw.calls[0].tenant, owner.tenant);
    check(gw.calls[0], 'POST', '/api/farm/scan');
    const j = await call(owner, 'GET', '/farm/gw/jobs/job-1');
    assert.equal(j.status, 200, j.text);
    check(gw.calls[1], 'GET', '/api/farm/jobs/job-1');
    const t = await call(owner, 'GET', '/farm/gw/twins/aoi-1');
    assert.equal(t.status, 200, t.text);
    check(gw.calls[2], 'GET', '/api/farm/twins/aoi-1');
    const g = await call(owner, 'GET', '/farm/gw/signals-by-bbox?bbox=-93.7,41.5,-93.6,41.6&project_id=farm:someone-else');
    assert.equal(g.status, 200, g.text);
    assert.equal(gw.calls[3].query.get('project_id'), null);
    check(gw.calls[3], 'GET', '/api/farm/signals-by-bbox');
    gw.on['/api/farm/jobs/job-1/events'] = (_c, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('event: farm.complete\ndata: {}\n\n'); };
    const e = await call(owner, 'GET', '/farm/gw/jobs/job-1/events');
    assert.equal(e.status, 200, e.text);
    check(gw.calls[4], 'GET', '/api/farm/jobs/job-1/events');
  });
  test('with a key: routes outside /api/farm/ carry no claim', async () => {
    process.env.ALPHAGEO_FARM_CLAIM_KEY = KEY;
    await call(owner, 'POST', '/farm/gw/aoi/from-geom', { name: 'North', geom_geojson: { type: 'Polygon', coordinates: [] } });
    assert.equal(gw.calls[0].claim, undefined);
    assert.equal(gw.calls[0].tenant, undefined);
  });
  test('the gateway refusing our claim is "not answering", never a success', async () => {
    process.env.ALPHAGEO_FARM_CLAIM_KEY = KEY;
    gw.on['/api/farm/jobs/job-1'] = answer(401, { detail: 'invalid X-Farm-Claim' });
    const r = await call(owner, 'GET', '/farm/gw/jobs/job-1');
    assert.equal(r.status, 502, r.text);   // our credentials, not the customer's: "not answering"
    assert.match(r.text, /gateway_not_answering/);
    assert.doesNotMatch(r.text, /relay-claim-key/);
  });
});

describe('what the customer is told', () => {
  test('a 4xx passes through with its status and the gateway\'s code', async () => {
    gw.on['/api/farm/signals-by-bbox'] = answer(422, { error: 'bbox_too_large', message: 'The area is larger than 0.25 degrees.' });
    const r = await call(owner, 'GET', '/farm/gw/signals-by-bbox?bbox=-95,40,-93,42');
    assert.equal(r.status, 422);
    assert.deepEqual(r.json, { success: false, error: 'bbox_too_large', detail: 'The area is larger than 0.25 degrees.' });
  });
  test('a 404 for a job is a 404', async () => {
    await claim(owner, 'job', 'nope');
    gw.on['/api/farm/jobs/nope'] = answer(404, { detail: 'job_not_found' });
    const r = await call(owner, 'GET', '/farm/gw/jobs/nope');
    assert.deepEqual([r.status, r.json.error], [404, 'job_not_found']);
  });
  test('vision not deployed yet is still said plainly', async () => {
    gw.on['/api/vision/segment'] = answer(404, '<html>nginx</html>');
    const r = await call(owner, 'POST', '/farm/gw/vision/segment', { source: { bbox: [0, 0, 1, 1] } });
    assert.deepEqual([r.status, r.json.error], [404, 'vision_not_available']);
  });
  test('a 202 "accepted, still working" keeps its status', async () => {
    gw.on['/api/vision/segment'] = answer(202, { jobId: 'vj1' });
    const r = await call(owner, 'POST', '/farm/gw/vision/segment', { source: { bbox: [0, 0, 1, 1] } });
    assert.deepEqual([r.status, r.json], [202, { jobId: 'vj1' }]);
  });
  test('a 4xx whose words show the gateway\'s insides is passed on without them', async () => {
    gw.on['/api/farm/scan'] = answer(400, { error: '10.0.0.5:5432', detail: 'could not connect to server at 10.1.2.3:5432 password=hunter2; Traceback /srv/app/x.py' });
    const r = await call(owner, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-1' });
    assert.deepEqual([r.status, r.json], [400, { success: false, error: 'farm_scan_rejected' }]);
    assert.doesNotMatch(r.text, /10\.|hunter2|Traceback|srv/);
  });
  test('a 5xx becomes "not answering", with no internals', async () => {
    gw.on['/api/farm/scan'] = answer(500, { error: 'Traceback (most recent call last): psycopg2 10.1.2.3:5432 token=abc' });
    const r = await call(owner, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-1' });
    assert.equal(r.status, 502);
    assert.deepEqual(r.json, { success: false, error: 'gateway_not_answering', detail: NOT_ANSWERING_MESSAGE });
    assert.doesNotMatch(r.text, /Traceback|psycopg|10\.1\.2\.3|token|127\.0\.0\.1/);
  });
  test('the gateway refusing our server\'s token does not sign the customer out', async () => {
    await claim(owner, 'aoi', 'a1');
    gw.on['/api/farm/twins/a1'] = answer(401, { error: 'bad_token' });
    const r = await call(owner, 'GET', '/farm/gw/twins/a1');
    assert.deepEqual([r.status, r.json.error], [502, 'gateway_not_answering']);
  });
});

describe('deadlines', () => {
  test('a gateway that never answers is given up on', async () => {
    await claim(owner, 'aoi', 'slow');
    DEADLINES.callMs = 400;
    gw.on['/api/farm/twins/slow'] = () => { /* never answers */ };
    const r = await call(owner, 'GET', '/farm/gw/twins/slow');
    assert.equal(r.status, 504, r.text);
    assert.deepEqual(r.json, { success: false, error: 'gateway_not_answering', detail: NOT_ANSWERING_MESSAGE });
    assert.ok(r.ms < 3000, `took ${r.ms} ms`);
  });
  test('a scan that runs out of time is not called failed: it may have started', async () => {
    DEADLINES.callMs = 400;
    gw.on['/api/farm/scan'] = () => { /* never answers */ };
    const r = await call(owner, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-1' });
    assert.deepEqual([r.status, r.json], [504, { success: false, error: 'scan_status_unknown', detail: SCAN_UNKNOWN_MESSAGE }]);
    assert.equal(gw.calls.length, 1); // and it is not sent twice
  });
  test('an answer that starts but never finishes is given up on too', async () => {
    DEADLINES.callMs = 400;
    gw.on['/api/gis/parcel'] = (_c, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"ok":'); };
    const r = await call(owner, 'GET', '/farm/gw/parcel?lat=41.6&lon=-93.6');
    assert.equal(r.status, 504, r.text);
    assert.ok(r.ms < 3000, `took ${r.ms} ms`);
  });
  test('a progress stream that never opens is given up on', async () => {
    await claim(owner, 'job', 'j1');
    DEADLINES.streamConnectMs = 400;
    gw.on['/api/farm/jobs/j1/events'] = () => { /* never answers */ };
    const r = await call(owner, 'GET', '/farm/gw/jobs/j1/events');
    assert.deepEqual([r.status, r.json?.error], [504, 'gateway_not_answering']);
  });
  test('a progress stream the gateway refuses ends the scan with one farm.error event', async () => {
    await claim(owner, 'job', 'j2');
    gw.on['/api/farm/jobs/j2/events'] = answer(404, { error: 'unknown_job', detail: 'Job j2 not found in redis://:pw@10.0.0.9:6379' });
    const r = await call(owner, 'GET', '/farm/gw/jobs/j2/events');
    assert.equal(r.status, 200);
    assert.match(r.type, /text\/event-stream/);
    assert.equal(r.text, `event: farm.error\ndata: ${JSON.stringify({ type: 'error', error: 'unknown_job', message: 'The scanning service has no record of this scan.', status: 404 })}\n\n`);
  });
  test('a progress stream the gateway cannot serve now is a failure to retry, not an end', async () => {
    await claim(owner, 'job', 'j2b');
    gw.on['/api/farm/jobs/j2b/events'] = answer(503, { error: 'Traceback 10.0.0.9' });
    const r = await call(owner, 'GET', '/farm/gw/jobs/j2b/events');
    assert.deepEqual([r.status, r.json?.error], [502, 'gateway_not_answering']);
  });
  test('a progress stream that goes silent ends quietly, without calling the scan failed', async () => {
    await claim(owner, 'job', 'j3');
    DEADLINES.streamIdleMs = 400;
    gw.on['/api/farm/jobs/j3/events'] = (_c, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: farm.progress\ndata: {"pct":10}\n\n');
    };
    const r = await call(owner, 'GET', '/farm/gw/jobs/j3/events');
    assert.equal(r.status, 200);
    assert.match(r.type, /text\/event-stream/);
    assert.match(r.text, /event: farm\.progress\ndata: \{"pct":10\}/);
    // The browser's scan runner treats any farm.error as the end of the scan; a quiet
    // gateway is not that, so the stream just ends and the runner checks and reconnects.
    assert.doesNotMatch(r.text, /event: farm\.error/);
    assert.match(r.text, /^: the scanning service went quiet/m);
    assert.doesNotMatch(r.text, /not answering/);
    assert.ok(r.ms < 3000, `took ${r.ms} ms`);
  });
  test('a progress stream that breaks off ends quietly too, but the gateway\'s own farm.error passes through', async () => {
    await claim(owner, 'job', 'j5');
    gw.on['/api/farm/jobs/j5/events'] = (_c, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: farm.progress\ndata: {"pct":10}\n\n');
      setTimeout(() => res.destroy(), 50);
    };
    const a = await call(owner, 'GET', '/farm/gw/jobs/j5/events');
    assert.match(a.text, /farm\.progress/);
    assert.doesNotMatch(a.text, /event: farm\.error/);
    await claim(owner, 'job', 'j6');
    gw.on['/api/farm/jobs/j6/events'] = (_c, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('event: farm.error\ndata: {"type":"error","message":"No clear images for this area."}\n\n');
    };
    const b = await call(owner, 'GET', '/farm/gw/jobs/j6/events');
    assert.match(b.text, /event: farm\.error\ndata: \{"type":"error","message":"No clear images for this area\."\}/);
  });
  test('a progress stream that finishes is passed through whole', async () => {
    await claim(owner, 'job', 'j4');
    gw.on['/api/farm/jobs/j4/events'] = (_c, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('event: farm.progress\ndata: {"pct":50}\n\nevent: farm.complete\ndata: {"pct":100}\n\n');
    };
    const r = await call(owner, 'GET', '/farm/gw/jobs/j4/events');
    assert.match(r.text, /farm\.complete/);
    assert.doesNotMatch(r.text, /farm\.error/);
  });
});

describe('who may ask, and what is refused', () => {
  test('a viewer cannot start a scan, and the gateway is not called', async () => {
    const r = await call(viewer, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-1' });
    assert.equal(r.status, 403, r.text);
    assert.equal(gw.calls.length, 0);
  });
  test('a body that is not a JSON object is refused before the gateway', async () => {
    const a = await call(owner, 'POST', '/farm/gw/scan', undefined, { rawBody: '{not json' });
    const b = await call(owner, 'POST', '/farm/gw/scan', ['x']);
    assert.deepEqual([a.status, a.json.error, b.status, b.json.error], [400, 'invalid_json', 400, 'body_must_be_json_object']);
    assert.equal(gw.calls.length, 0);
  });
  test('a pin off the globe is refused', async () => {
    const r = await call(owner, 'GET', '/farm/gw/parcel?lat=95&lon=10');
    assert.equal(r.status, 400);
    assert.equal(gw.calls.length, 0);
  });
  test('not switched on means refused and nothing fetched', async () => {
    await db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', ['planned', CAPS]);
    try {
      const r = await call(owner, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-1' });
      assert.deepEqual([r.status, r.json?.error], [403, 'feature_not_available'], r.text);
      assert.equal(gw.calls.length, 0);
    } finally {
      await db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', ['on', CAPS]);
    }
  });
});

describe('whose AOI and job ids may be read', () => {
  test('another customer gets 404 for an AOI or job they did not start, and the gateway is not asked', async () => {
    await claim(owner, 'job', 'owner-job');
    for (const p of ['/farm/gw/twins/aoi-1', '/farm/gw/jobs/owner-job', '/farm/gw/jobs/owner-job/events']) {
      const r = await call(rival, 'GET', p);
      assert.deepEqual([r.status, r.json?.error], [404, 'not_found'], p);
    }
    const s = await call(rival, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-1' });
    assert.deepEqual([s.status, s.json?.error], [404, 'not_found']);
    const t = await call(rival, 'POST', '/farm/gw/scan', { aoiId: 'aoi-1' });
    assert.equal(t.status, 404);
    assert.equal(gw.calls.length, 0);
  });
  test('an id nobody started is 404 for everyone', async () => {
    for (const p of ['/farm/gw/twins/never', '/farm/gw/jobs/never', '/farm/gw/jobs/never/events']) {
      assert.equal((await call(owner, 'GET', p)).status, 404, p);
    }
    assert.equal(gw.calls.length, 0);
  });
  test('the customer who started it can read it, and a viewer in the same account too', async () => {
    await claim(owner, 'job', 'mine-1');
    gw.on['/api/farm/jobs/mine-1'] = answer(200, { jobId: 'mine-1', producers: {} });
    assert.equal((await call(owner, 'GET', '/farm/gw/jobs/mine-1')).status, 200);
    assert.equal((await call(viewer, 'GET', '/farm/gw/jobs/mine-1')).status, 200);
    assert.equal((await call(owner, 'GET', '/farm/gw/twins/aoi-1')).status, 200);
  });
  test('a job named in a vision answer is the asker\'s', async () => {
    gw.on['/api/vision/segment'] = answer(202, { jobId: 'vision-job' });
    await call(owner, 'POST', '/farm/gw/vision/segment', { source: { bbox: [0, 0, 1, 1] } });
    assert.equal((await call(owner, 'GET', '/farm/gw/jobs/vision-job')).status, 200);
    assert.equal((await call(rival, 'GET', '/farm/gw/jobs/vision-job')).status, 404);
  });
  test('a person limited to one supplier cannot read what someone else in the account started', async () => {
    await claim(owner, 'job', 'whole-account-job');
    const { rows: [s] } = await db.query('SELECT id FROM farm.supplier WHERE tenant_id = $1 LIMIT 1', [owner.tenant]);
    await db.query('UPDATE iam.user_profile SET supplier_id = $1 WHERE id = $2', [s.id, viewer.id]);
    try {
      assert.equal((await call(viewer, 'GET', '/farm/gw/jobs/whole-account-job')).status, 404);
    } finally {
      await db.query('UPDATE iam.user_profile SET supplier_id = NULL WHERE id = $1', [viewer.id]);
    }
  });
  test('an id that is not an id is refused before anything else, including path steps and line breaks', async () => {
    for (const p of ['/farm/gw/jobs/../events', '/farm/gw/twins/..', '/farm/gw/twins/%2E%2E', '/farm/gw/jobs/a%0A%0Aevent%3A%20farm.complete%0A%0A/events', '/farm/gw/jobs/a%20b']) {
      const r = await rawGet(owner, p);
      assert.ok(r.status === 400 || r.status === 404, `${p}: ${r.status} ${r.text}`);
      assert.doesNotMatch(r.text, /farm\.complete/);
    }
    // '..' is dropped by the router's own URL parsing before the relay; what reaches it is checked here.
    assert.deepEqual((await rawGet(owner, '/farm/gw/twins/a%20b')).json?.error, 'invalid_id');
    assert.deepEqual((await rawGet(owner, '/farm/gw/jobs/a%0Aevent%3A%20farm.complete/events')).json?.error, 'invalid_id');
    assert.equal(gw.calls.length, 0);
  });
  test('with the owner table in place, ownership survives a restart and is written there', async () => {
    const sql = await readFile(new URL('../../api/v1/farm/gateway/gateway_ref.sql', import.meta.url), 'utf8');
    await db.query(sql);
    await db.query(sql); // safe to run twice
    // A record this process never saw (as after a restart): only the table knows it.
    await db.query(`INSERT INTO farm.gateway_ref (tenant_id, kind, ref) VALUES ($1, 'aoi', 'from-before')`, [owner.tenant]);
    assert.equal((await call(owner, 'GET', '/farm/gw/twins/from-before')).status, 200);
    assert.equal((await call(rival, 'GET', '/farm/gw/twins/from-before')).status, 404);
    await claim(rival, 'job', 'rival-job');
    const { rows } = await db.query(`SELECT tenant_id::text AS t FROM farm.gateway_ref WHERE kind = 'job' AND ref = 'rival-job'`);
    assert.deepEqual(rows, [{ t: rival.tenant }]);
  });
});

describe('who may make the gateway work', () => {
  test('a viewer cannot run vision, and the gateway is not called', async () => {
    const r = await call(viewer, 'POST', '/farm/gw/vision/segment', { source: { bbox: [0, 0, 1, 1] } });
    assert.equal(r.status, 403, r.text);
    assert.equal(gw.calls.length, 0);
  });
  test('an oversized body is refused before the gateway', async () => {
    const r = await call(owner, 'POST', '/farm/gw/scan', { aoi_id: 'aoi-1', pad: 'x'.repeat(300 * 1024) }).catch((e) => ({ status: 'closed', e }));
    assert.ok(r.status === 400 || r.status === 'closed', String(r.status));
    assert.equal(gw.calls.length, 0);
  });
});
