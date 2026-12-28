// join-server: the older gateway routes in api/server.mjs have deadlines and pass no
// gateway text to the browser; bodies over the limit are answered 413; the public files
// in app/public/ are served; a malformed escape in a gateway id is a 400; and where the
// API listens. See docs/core/join-server.md.
//
// The harness pins its API process to a gateway that does not exist, so a second API
// process is started here, on the same test database, pointed at a stand-in gateway and
// with the relay deadlines shortened (a preload sets DEADLINES in that process).
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

const h = await import('./harness.mjs');
const { start, stop, login, fakePort } = h;
const APP = fileURLToPath(new URL('../..', import.meta.url));
const GW_PORT = fakePort(1); const API_PORT = fakePort(3);
const API = `http://127.0.0.1:${API_PORT}`;
const { NOT_ANSWERING_MESSAGE } = await import('../../api/v1/farm/gateway/rules.mjs');
const { DEV_ONLY } = await import('../../api/v1/lib/hardening.mjs');
const SHORT = { callMs: 600, streamConnectMs: 600, streamIdleMs: 900 };
const SECRET = 'Traceback at /srv/gw/app.py line 12: psycopg2 password=hunter2 host 10.0.0.5:5432';

// --- the stand-in gateway ----------------------------------------------------------
// gw.on[path] = (req, res) => …   No handler: 200 {ok:true}.
const gw = { on: {}, open: new Set(), calls: 0 };
const gwServer = http.createServer((req, res) => {
  gw.calls++;
  gw.open.add(res); res.on('close', () => gw.open.delete(res));
  req.resume();
  req.on('end', () => {
    const path = new URL(req.url, 'http://x').pathname;
    const fn = gw.on[path];
    if (fn) return fn(req, res);
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}');
  });
});
const answer = (status, body) => (_q, res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
const hang = () => () => { /* never answers */ };

// --- a second API process ------------------------------------------------------------
function preload() {
  const rules = pathToFileURL(`${APP}/api/v1/farm/gateway/rules.mjs`).href;
  return `data:text/javascript,${encodeURIComponent(`import { DEADLINES } from ${JSON.stringify(rules)}; Object.assign(DEADLINES, ${JSON.stringify(SHORT)});`)}`;
}
async function boot(env, base, args = []) {
  const child = spawn(process.execPath, [...args, 'api/server.mjs'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`API exited early:\n${log.slice(-3000)}`);
    try { if ((await fetch(`${base}/api/v1/healthz`)).ok) return { child, log: () => log }; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`API did not come up:\n${log.slice(-3000)}`);
}
async function kill(p) {
  if (p?.child && p.child.exitCode === null) { p.child.kill(); await new Promise((r) => { p.child.once('exit', r); setTimeout(r, 5000); }); }
}

// The raw path, not normalized by a client.
function rawReq(base, method, path, { headers = {}, body } = {}) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const r = http.request({ host: u.hostname, port: u.port, method, path, headers }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks); const text = buf.toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, type: res.headers['content-type'], buf, text, json });
      });
    });
    r.on('error', reject); r.setTimeout(15_000, () => r.destroy(new Error('timeout')));
    r.end(body);
  });
}
let admin, owner, api;
const asAdmin = () => ({ authorization: `Bearer ${admin.token}`, 'x-access-pass': admin.pass });
const get = (path) => rawReq(API, 'GET', path, { headers: asAdmin() });
const timed = async (p) => { const t0 = Date.now(); const r = await p; return { ...r, ms: Date.now() - t0 }; };
const noSecret = (text) => { for (const s of ['hunter2', 'Traceback', 'psycopg', '10.0.0.5', 'app.py']) assert.equal(text.includes(s), false, `leaked "${s}": ${text}`); };

before(async () => {
  await start();
  // The gateway routes sit behind their capability, off and in no plan in a new (throwaway) database.
  const CAPS = ['gateway-scan', 'auto-trace'];
  await h.db.query("UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)", [CAPS]);
  await h.db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  await new Promise((r) => gwServer.listen(GW_PORT, '127.0.0.1', r));
  [admin, owner] = await Promise.all([login('admin', 'demo-buyer'), login('owner', 'demo-buyer')]);
  api = await boot({
    ...process.env, PORT: String(API_PORT), MIGRATE_ON_BOOT: '0', EMAIL_DRAIN_DISABLED: '1', SCAN_WORKER: '0', ACCOUNT_ERASER: '0',
    ALPHAGEO_GATEWAY_ORIGIN: `http://127.0.0.1:${GW_PORT}`, ALPHAGEO_HARVEST_BASE: `http://127.0.0.1:${GW_PORT}/api/harvest`,
    ALPHAGEO_HARVEST_TOKEN: 'join-test-token', ALPHAGEO_GATEWAY_BASIC: 'relay-user:relay-pass', API_HOST: '',
  }, API, ['--import', preload()]);
});
after(async () => {
  for (const res of gw.open) res.destroy();
  await kill(api);
  await new Promise((r) => gwServer.close(r));
  await stop();
});

describe('the older gateway routes', () => {
  test('a gateway that never answers is let go at the deadline', async () => {
    gw.on['/api/fluoridegeo/pois-by-bbox'] = hang();
    const r = await timed(get('/api/leaks/by-bbox?west=1&south=1&east=2&north=2'));
    assert.equal(r.status, 504);
    assert.deepEqual(r.json, { success: false, error: 'gateway_not_answering', detail: NOT_ANSWERING_MESSAGE });
    assert.ok(r.ms < 5000, `took ${r.ms} ms`);
  });

  test('a gateway failure says nothing of its insides', async () => {
    gw.on['/api/fluoridegeo/pois-by-bbox'] = answer(500, SECRET);
    const r = await get('/api/leaks/by-bbox?west=1&south=1&east=2&north=2');
    assert.equal(r.status, 502);
    assert.equal(r.json.error, 'gateway_not_answering');
    noSecret(r.text);
    assert.match(api.log(), /leaks relay: gateway answered 500/, 'the log keeps it');
  });

  test('a refusal keeps its status, with our code, not the gateway\'s words or codes', async () => {
    gw.on['/api/fluoridegeo/pois-by-bbox'] = answer(422, { error: 'bbox_too_large', message: `The area is too large. ${SECRET}` });
    const r = await get('/api/leaks/by-bbox?west=1&south=1&east=2&north=2');
    assert.equal(r.status, 422);
    assert.deepEqual(r.json, { success: false, error: 'leaks_rejected' });
    // A code-shaped string can name the gateway's insides; it is never passed on.
    for (const body of [{ detail: 'psycopg2_operationalerror_host_db_internal' }, { error: 'postgres_password_authentication_failed_for_user_rwr' }, { code: 'redis_host_cache_internal' }]) {
      gw.on['/api/fluoridegeo/pois-by-bbox'] = answer(400, body);
      const c = await get('/api/leaks/by-bbox?west=1&south=1&east=2&north=2');
      assert.equal(c.status, 400);
      assert.deepEqual(c.json, { success: false, error: 'leaks_rejected' }, JSON.stringify(body));
    }
  });

  test('one deadline covers the Bearer try and the Basic retry', async () => {
    const seen = [];
    gw.on['/api/fluoridegeo/pois-by-bbox'] = (req, res) => {
      const auth = String(req.headers.authorization ?? '');
      seen.push(auth.split(' ')[0]);
      if (auth.startsWith('Bearer ')) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"detail":"no"}'); }
      // the Basic try never answers
    };
    const r = await timed(get('/api/leaks/by-bbox?west=1&south=1&east=2&north=2'));
    assert.equal(r.status, 504);
    assert.equal(r.json.error, 'gateway_not_answering');
    assert.ok(r.ms < 2 * SHORT.callMs + 1500, `took ${r.ms} ms: two deadlines, not one`);
    assert.deepEqual(seen, ['Bearer', 'Basic']);
    gw.on['/api/fluoridegeo/pois-by-bbox'] = (req, res) => {
      const ok = String(req.headers.authorization ?? '') === `Basic ${Buffer.from('relay-user:relay-pass').toString('base64')}`;
      res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
      res.end(ok ? '{"type":"FeatureCollection","features":[]}' : '{}');
    };
    const yes = await get('/api/leaks/by-bbox?west=1&south=1&east=2&north=2');
    assert.equal(yes.status, 200);
    assert.deepEqual(yes.json, { type: 'FeatureCollection', features: [] });
  });

  test('a yes passes through as it was', async () => {
    gw.on['/api/fluoridegeo/pois-by-bbox'] = answer(200, { type: 'FeatureCollection', features: [] });
    const r = await get('/api/leaks/by-bbox?west=1&south=1&east=2&north=2');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { type: 'FeatureCollection', features: [] });
  });

  test('detections: unreachable text and slow answers are not passed on', async () => {
    gw.on['/api/detections/7'] = hang();
    const slow = await timed(get('/api/detections/7'));
    assert.equal(slow.status, 504);
    assert.ok(slow.ms < 5000);
    gw.on['/api/detections/7'] = answer(503, SECRET);
    const down = await get('/api/detections/7');
    assert.equal(down.status, 502);
    noSecret(down.text);
  });

  test('a change that runs out of time is not called a failure to retry', async () => {
    for (const [method, path] of [['POST', '/api/detections/9/notes'], ['PATCH', '/api/detections/9/review']]) {
      gw.on[path] = hang();
      const r = await timed(rawReq(API, method, path, { headers: { ...asAdmin(), 'content-type': 'application/json' }, body: '{"note":"x"}' }));
      assert.equal(r.status, 504, `${method} ${path}`);
      assert.equal(r.json.error, 'change_status_unknown', `${method} ${path}`);
      assert.ok(r.ms < 5000);
    }
  });

  test('platform administrators only: no call reaches the gateway for anyone else', async () => {
    const asOwner = { authorization: `Bearer ${owner.token}`, 'x-tenant-id': owner.tenant, 'x-access-pass': owner.pass, 'content-type': 'application/json' };
    const before = gw.calls;
    for (const [method, path] of [['GET', '/api/leaks/by-bbox?west=1&south=1&east=2&north=2'], ['GET', '/api/detections/7'], ['PATCH', '/api/detections/7/review'], ['POST', '/api/harvest/refresh']]) {
      const o = await rawReq(API, method, path, { headers: asOwner, body: method === 'GET' ? undefined : '{}' });
      assert.equal(o.status, 403, `owner ${method} ${path}: ${o.text}`);
      const n = await rawReq(API, method, path, { headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
      assert.equal(n.status, 401, `anonymous ${method} ${path}: ${n.text}`);
    }
    assert.equal(gw.calls, before, 'the gateway was called');
  });

  test('a body over 1 MB is answered 413, not cut off', async () => {
    const r = await rawReq(API, 'PATCH', '/api/detections/7/review', {
      headers: { ...asAdmin(), 'content-type': 'application/json' }, body: JSON.stringify({ note: 'x'.repeat(1_200_000) }),
    });
    assert.equal(r.status, 413);
    assert.deepEqual(r.json, { error: 'payload_too_large' });
  });
});

describe('the harvest relay', () => {
  const refresh = () => rawReq(API, 'POST', '/api/harvest/refresh', { headers: { ...asAdmin(), 'content-type': 'application/json' }, body: '{}' });
  const startJob = async (remote) => {
    gw.on['/api/harvest/refresh'] = answer(200, { job_id: remote });
    const r = await refresh();
    assert.equal(r.status, 202, r.text);
    return r.json.jobId;
  };

  test('a start that runs out of time is not called a failure to retry', async () => {
    gw.on['/api/harvest/refresh'] = hang();
    const r = await timed(refresh());
    assert.equal(r.status, 504);
    assert.equal(r.json.error, 'scan_status_unknown');
    if (r.json.detail) assert.match(r.json.detail, /harvest/, 'in harvest words: the dashboard has no scans list');
    assert.ok(r.ms < 5000);
  });

  test('a failed start says nothing of the gateway\'s insides', async () => {
    gw.on['/api/harvest/refresh'] = answer(500, SECRET);
    const r = await refresh();
    assert.equal(r.status, 502);
    noSecret(r.text);
  });

  test('a stream whose gateway never starts answering ends, without an error event', async () => {
    const id = await startJob('quiet-1');
    gw.on['/api/harvest/jobs/quiet-1/events'] = hang();
    const r = await timed(get(`/api/harvest/jobs/${id}/events`));
    assert.equal(r.status, 200);
    assert.ok(r.ms < 5000, `took ${r.ms} ms`);
    assert.equal(r.text.includes('event: harvest.error'), false, r.text);
    assert.match(r.text, /went quiet/);
  });

  test('a stream that goes silent is let go, without an error event', async () => {
    const id = await startJob('quiet-2');
    gw.on['/api/harvest/jobs/quiet-2/events'] = (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ stage: 'kmz', done: 1, total: 4 })}\n\n`);
    };
    const r = await timed(get(`/api/harvest/jobs/${id}/events`));
    assert.ok(r.ms < 5000, `took ${r.ms} ms`);
    assert.match(r.text, /event: harvest\.progress\ndata: {"pct":25,"stage":"kmz"}/);
    assert.equal(r.text.includes('event: harvest.error'), false, r.text);
  });

  test('an error tick carries our words, not the gateway\'s internals', async () => {
    const id = await startJob('bad-1');
    gw.on['/api/harvest/jobs/bad-1/events'] = (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ type: 'error', message: SECRET })}\n\n`);
    };
    const r = await get(`/api/harvest/jobs/${id}/events`);
    assert.match(r.text, /event: harvest\.error\ndata: {"message":"The harvest did not finish\."}/);
    noSecret(r.text);
  });

  test('a complete event carries only the numbers of the summary', async () => {
    const id = await startJob('done-1');
    gw.on['/api/harvest/jobs/done-1/events'] = (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ type: 'complete', duration_ms: 1200, summary: { error: SECRET, kmz: 3, Bad_Key: 1, nested: { x: SECRET }, nan: 'NaN' } })}\n\n`);
    };
    const r = await get(`/api/harvest/jobs/${id}/events`);
    assert.match(r.text, /event: harvest\.complete\ndata: {"duration_ms":1200,"summary":{"kmz":3}}/);
    noSecret(r.text);
  });

  test('a stream the gateway cannot serve now ends without an error event or its status', async () => {
    const id = await startJob('busy-1');
    gw.on['/api/harvest/jobs/busy-1/events'] = answer(503, SECRET);
    const r = await get(`/api/harvest/jobs/${id}/events`);
    assert.equal(r.text.includes('event: harvest.error'), false, r.text);
    assert.equal(r.text.includes('503'), false, r.text);
    noSecret(r.text);
  });

  test('a stream the gateway refuses ends with our own words', async () => {
    const id = await startJob('gone-1');
    gw.on['/api/harvest/jobs/gone-1/events'] = answer(404, { error: 'psycopg2_no_such_job', message: SECRET });
    const r = await get(`/api/harvest/jobs/${id}/events`);
    assert.match(r.text, /event: harvest\.error\ndata: {"message":"The harvest service has no record of this harvest\."}/);
    assert.equal(r.text.includes('404'), false, r.text);
    noSecret(r.text);
  });

  test('a plain sentence from the gateway is still shown', async () => {
    const id = await startJob('fine-1');
    gw.on['/api/harvest/jobs/fine-1/events'] = (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ type: 'error', message: 'No imagery for this area yet.' })}\n\n`);
    };
    const r = await get(`/api/harvest/jobs/${id}/events`);
    assert.match(r.text, /"message":"No imagery for this area yet\."/);
  });
});

describe('the v1 router', () => {
  test('a malformed escape in a gateway id is a 400, not a 500', async () => {
    const as = { authorization: `Bearer ${owner.token}`, 'x-tenant-id': owner.tenant, 'x-access-pass': owner.pass };
    for (const p of ['/api/v1/farm/gw/twins/%E0%A4%A', '/api/v1/farm/gw/jobs/%E0%A4%A', '/api/v1/farm/gw/jobs/%E0%A4%A/events']) {
      const r = await rawReq(API, 'GET', p, { headers: as });
      assert.equal(r.status, 400, `${p}: ${r.text}`);
      assert.deepEqual(r.json, { success: false, error: 'invalid_id' }, p);
    }
  });

  test('a body over the limit is answered 413 before the connection closes', async () => {
    const r = await rawReq(API, 'POST', '/api/v1/farm/farms', {
      headers: { authorization: `Bearer ${owner.token}`, 'x-tenant-id': owner.tenant, 'x-access-pass': owner.pass, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x'.repeat(5.5 * 1024 * 1024) }),
    });
    assert.equal(r.status, 413);
    assert.deepEqual(r.json, { success: false, error: 'payload_too_large' });
  });
});

describe('public files', () => {
  test('files in app/public are served at the root', async () => {
    for (const [p, type] of [['/llms.txt', /text\/plain/], ['/llms-full.txt', /text\/plain/], ['/sitemap.xml', /xml/], ['/sitemap-images.xml', /xml/], ['/robots.txt', /text\/plain/], ['/brand/og-home.png', /image\/png/]]) {
      const r = await rawReq(API, 'GET', p);
      assert.equal(r.status, 200, p);
      assert.match(r.type, type, p);
    }
    const png = await rawReq(API, 'GET', '/brand/og-home.png');
    assert.deepEqual([...png.buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  });

  test('nothing outside them is reachable', async () => {
    for (const p of ['/og/none.png', '/brand/..%2F..%2Fapi%2Fserver.mjs', '/brand/%2e%2e/%2e%2e/api/server.mjs', '/marketing-videos.js', '/media/']) {
      const r = await rawReq(API, 'GET', p);
      assert.ok([401, 403, 404].includes(r.status), `${p}: ${r.status}`);
      assert.equal(r.text.includes('createServer'), false, p);
    }
  });
});

describe('where the API listens', () => {
  const lanAddress = () => Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
  const reaches = (host, port) => fetch(`http://${host}:${port}/api/v1/healthz`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
  const productionEnv = (over) => {
    const env = {
      ...process.env, NODE_ENV: 'production', RWR_VERTICAL: 'farm', APP_ORIGIN: 'https://app.example.test',
      OIDC_ISSUER_URL: 'https://auth.example.test/realms/report-farm', OIDC_CLIENT_ID: 'report-farm', OIDC_CLIENT_SECRET: 'secret',
      TURNSTILE_SECRET_KEY: 'x',
      // Required in production (lib/settings-catalogue.mjs); stand-ins, not secrets.
      JWT_SECRET: 'j'.repeat(40), RWR_LOCAL_KEK: Buffer.alloc(32, 7).toString('base64'), MIGRATE_ON_BOOT: '0', EMAIL_DRAIN_DISABLED: '1', PGPORT: String(fakePort(9)), API_HOST: '', ...over,
    };
    for (const k of [...Object.keys(DEV_ONLY), 'CORS_ORIGIN']) if (!(k in over)) delete env[k];
    return env;
  };

  test('development: this machine only', async (t) => {
    assert.match(api.log(), /listening http:\/\/127\.0\.0\.1:\d+(?!\d| \(every)/, 'listens on 127.0.0.1');
    const lan = lanAddress();
    if (!lan) return t.skip('no network address on this machine to try');
    assert.equal(await reaches('127.0.0.1', API_PORT), true);
    assert.equal(await reaches(lan, API_PORT), false);
  });

  test('production: every interface, unless API_HOST says otherwise', async (t) => {
    const lan = lanAddress();
    if (!lan) return t.skip('no network address on this machine to try');
    const port = fakePort(4);
    let p = await boot(productionEnv({ PORT: String(port) }), `http://127.0.0.1:${port}`);
    try { assert.equal(await reaches(lan, port), true, p.log().slice(-2000)); } finally { await kill(p); }
    p = await boot(productionEnv({ PORT: String(port), API_HOST: '127.0.0.1' }), `http://127.0.0.1:${port}`);
    try {
      assert.equal(await reaches('127.0.0.1', port), true);
      assert.equal(await reaches(lan, port), false);
    } finally { await kill(p); }
  });
});
