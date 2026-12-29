// EOX tile cache through the real API, with a fake EOX on a local port (docs/core/eox-tile-cache.md).
// The switch is turned on only in this throwaway database.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeEox } from '../fixtures/eox-tiles-fake.mjs';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const DIR = join(APP, 'infra', 'data', `eox-tiles-it-${process.pid}`);
const EOX_PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 1;
process.env.EOX_TILE_UPSTREAM = `http://127.0.0.1:${EOX_PORT}`;
process.env.EOX_TILE_CACHE_DIR = DIR;
process.env.EOX_TILE_FETCH_PER_SEC = '4';
process.env.EOX_TILE_FETCH_CONCURRENCY = '2';
const harness = await import('./harness.mjs');
const { start, stop, login, raw, PORT } = harness;
const db = { query: (...a) => harness.db.query(...a) };

let eox; let ops; let grower; let rival;
const sw = (state) => db.query(`UPDATE platform.capability SET state = $1 WHERE id = 'eox-tile-cache'`, [state]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A tile as the browser asks for it: bytes, not JSON.
async function tile(who, path) {
  const headers = who ? { authorization: `Bearer ${who.token}` } : {};
  const r = await fetch(`http://127.0.0.1:${PORT}/api/v1/farm/tiles/eox/${path}`, { headers, signal: AbortSignal.timeout(20_000) });
  const body = Buffer.from(await r.arrayBuffer());
  return { status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), from: r.headers.get('x-tile-cache'), retryAfter: r.headers.get('retry-after'), body, json: (() => { try { return JSON.parse(body.toString()); } catch { return null; } })() };
}
const eoxPath = (z, x, y) => `/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/${z}/${y}/${x}.jpg`;

before(async () => {
  await rm(DIR, { recursive: true, force: true });
  eox = await startFakeEox(EOX_PORT);
  await start();
  [ops, grower, rival] = await Promise.all([login('ops', 'demo-buyer'), login('grower', 'demo-buyer'), login('ops', 'acme-produce')]);
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = 'farm-setup'`);
});
after(async () => { await stop(); await eox.close(); await rm(DIR, { recursive: true, force: true }); });
beforeEach(() => { eox.mode = 'ok'; eox.calls.length = 0; eox.agents.length = 0; eox.delayMs = 0; eox.retryAfter = '7'; });

describe('switched off (as shipped)', () => {
  test('the catalogue row is built, hidden from customers, in no plan, and off', async () => {
    const { rows: [k] } = await db.query(`SELECT state, built, visible, calls_outside FROM platform.capability WHERE id = 'eox-tile-cache'`);
    assert.deepEqual(k, { state: 'planned', built: true, visible: false, calls_outside: true });
    const { rows } = await db.query(`SELECT 1 FROM platform.plan_capability WHERE capability_id = 'eox-tile-cache'`);
    assert.equal(rows.length, 0);
  });
  test('status says off, the tile route answers 404, and EOX is never asked', async () => {
    const s = await ops.get('/farm/tiles/eox/status');
    assert.equal(s.status, 200, s.text);
    assert.deepEqual(s.data, { on: false, reason: 'switched_off', tiles: null, maxzoom: 15 });
    const t = await tile(ops, '12/2047/1361.jpg');
    assert.equal(t.status, 404);
    assert.equal(t.json?.error, 'not_offered');
    assert.equal(eox.calls.length, 0);
  });
  test('paused counts as off', async () => {
    await sw('paused');
    assert.equal((await ops.get('/farm/tiles/eox/status')).data.on, false);
    assert.equal((await tile(ops, '12/2047/1361.jpg')).status, 404);
    assert.equal(eox.calls.length, 0);
    await sw('planned');
  });
});

describe('switched on', () => {
  before(() => sw('on'));
  after(() => sw('planned'));

  test('status: on, with our own tile address', async () => {
    const s = await grower.get('/farm/tiles/eox/status');
    assert.equal(s.status, 200, s.text);
    assert.deepEqual(s.data, { on: true, reason: 'on', tiles: '/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg', maxzoom: 15 });
  });
  test('first request: fetched from EOX once (z/y/x there), stored, served as a JPEG', async () => {
    const t = await tile(grower, '12/2047/1361.jpg');
    assert.equal(t.status, 200, t.body.toString());
    assert.deepEqual([t.type, t.from, t.cache], ['image/jpeg', 'miss', 'private, max-age=2592000, immutable']);
    assert.deepEqual(t.body, eox.jpeg);
    assert.deepEqual(eox.calls, [eoxPath(12, 2047, 1361)]);
    assert.deepEqual(eox.agents, ['ReportFarm']);
    assert.deepEqual(await readFile(join(DIR, '12', '2047', '1361.jpg')), eox.jpeg, 'kept on disk');
  });
  test('second request: from our disk, EOX not asked', async () => {
    const t = await tile(ops, '12/2047/1361.jpg');
    assert.deepEqual([t.status, t.from], [200, 'hit']);
    assert.deepEqual(t.body, eox.jpeg);
    assert.equal(eox.calls.length, 0);
  });
  test('another customer gets the same public picture from our copy, still with their own sign-in', async () => {
    const t = await tile(rival, '12/2047/1361.jpg');
    assert.deepEqual([t.status, t.from], [200, 'hit']);
    assert.equal(eox.calls.length, 0);
  });
  test('no sign-in: refused, nothing fetched', async () => {
    assert.equal((await tile(null, '12/2047/1361.jpg')).status, 401);
    assert.equal((await tile(null, '12/1/1.jpg')).status, 401);
    assert.equal((await raw('GET', '/farm/tiles/eox/status')).status, 401);
    assert.equal(eox.calls.length, 0);
  });
  test('twenty people asking for one new tile at once: EOX is asked once', async () => {
    eox.delayMs = 300;
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) => tile(i % 2 ? ops : grower, '13/4100/2700.jpg')));
    assert.ok(all.every((t) => t.status === 200), all.map((t) => t.status).join(','));
    assert.deepEqual(eox.calls, [eoxPath(13, 4100, 2700)]);
  });
  test('many new tiles at once: EOX never gets more than 2 at a time or 4 a second', async () => {
    eox.delayMs = 50;
    const at = []; const orig = eox.calls.push.bind(eox.calls);
    eox.calls.push = (v) => { at.push(Date.now()); return orig(v); };
    const all = await Promise.all(Array.from({ length: 10 }, (_, i) => tile(ops, `14/${9000 + i}/6000.jpg`)));
    eox.calls.push = orig;
    assert.ok(all.every((t) => t.status === 200), all.map((t) => t.status).join(','));
    assert.equal(eox.calls.length, 10);
    for (const t of at) assert.ok(at.filter((u) => u > t - 950 && u <= t).length <= 4, 'four a second at most');
    assert.ok(at.at(-1) - at[0] >= 2000, 'ten tiles at four a second take over two seconds');
  });
  test('anything but one tile of this layer: 404, EOX not asked', async () => {
    for (const p of ['16/0/0.jpg', '15/32768/0.jpg', '1/2/0.jpg', '01/0/0.jpg', '1/0/0.png', '1/0/abc.jpg', '-1/0/0.jpg', '1/0/0',
      '1/0/0/0.jpg', 'x/0/0.jpg', '1/0/0.jpg.jpg']) {
      const t = await tile(ops, p);
      assert.equal(t.status, 404, p);
    }
    for (const p of ['/farm/tiles/eox', '/farm/tiles/usgs/1/0/0.jpg', '/farm/tiles/eox/http:%2F%2Fevil.example%2Fx/0/0.jpg']) {
      assert.equal((await ops.get(p)).status, 404, p);
    }
    assert.equal(eox.calls.length, 0);
  });
  test('EOX has no such tile: 404, and not asked again soon', async () => {
    eox.mode = 'missing';
    assert.equal((await tile(ops, '15/1/1.jpg')).status, 404);
    assert.equal((await tile(ops, '15/1/1.jpg')).status, 404);
    assert.equal(eox.calls.length, 1);
  });
  test('EOX says slow down (429): we stop asking, answer 503 with its wait, and cached tiles keep working', async () => {
    eox.mode = 'slow-down'; eox.retryAfter = '3';
    const t = await tile(ops, '10/500/300.jpg');
    assert.deepEqual([t.status, t.json?.error, t.retryAfter], [503, 'upstream_refused', '3']);
    const u = await tile(ops, '10/501/300.jpg');
    assert.deepEqual([u.status, u.json?.error], [503, 'upstream_backoff']);
    assert.ok(Number(u.retryAfter) >= 1 && Number(u.retryAfter) <= 3, u.retryAfter);
    assert.equal(eox.calls.length, 1, 'the second tile was not even asked for');
    assert.equal((await tile(ops, '12/2047/1361.jpg')).status, 200, 'what we have is still served');
    eox.mode = 'ok';
    await wait(3100);
    const v = await tile(ops, '10/500/300.jpg');
    assert.deepEqual([v.status, v.from], [200, 'miss'], 'after the wait, EOX is asked again');
  });
  test('EOX failing (503) or sending a web page: backed off, nothing stored', async () => {
    eox.mode = 'down';
    const t = await tile(ops, '10/600/300.jpg');
    assert.deepEqual([t.status, t.json?.error, t.retryAfter], [503, 'upstream_failed', '2']);
    await wait(2100);
    eox.mode = 'html';
    const u = await tile(ops, '10/601/300.jpg');
    assert.deepEqual([u.status, u.json?.error], [503, 'upstream_failed']);
    await assert.rejects(readFile(join(DIR, '10', '601', '300.jpg')), { code: 'ENOENT' });
    await wait(4100);   // the second failure in a row waits 4 s
    eox.mode = 'ok';
    assert.equal((await tile(ops, '10/601/300.jpg')).status, 200);
  });
  test('asking twice changes nothing', async () => {
    const a = await tile(ops, '12/2047/1361.jpg'); const b = await tile(ops, '12/2047/1361.jpg');
    assert.deepEqual(a.body, b.body);
    assert.equal(eox.calls.length, 0);
  });
});

describe('testing: chosen accounts only', () => {
  before(() => sw('testing'));
  after(async () => { await sw('planned'); await db.query(`DELETE FROM platform.capability_tester WHERE capability_id = 'eox-tile-cache'`); });
  test('a tester account gets it; another does not', async () => {
    await db.query(`INSERT INTO platform.capability_tester (capability_id, tenant_id) VALUES ('eox-tile-cache', $1)`, [ops.tenant]);
    assert.equal((await ops.get('/farm/tiles/eox/status')).data.on, true);
    assert.equal((await tile(ops, '12/2047/1361.jpg')).status, 200);
    const r = await rival.get('/farm/tiles/eox/status');
    assert.deepEqual([r.data.on, r.data.reason], [false, 'testing']);
    assert.equal((await tile(rival, '12/2047/1361.jpg')).status, 404);
  });
});

describe('switched off again', () => {
  test('even tiles we hold are not offered, and status says off', async () => {
    await sw('on');
    assert.equal((await tile(ops, '12/2047/1361.jpg')).status, 200);
    await sw('planned');
    assert.equal((await tile(ops, '12/2047/1361.jpg')).status, 404);
    assert.equal((await ops.get('/farm/tiles/eox/status')).data.on, false);
    assert.equal(eox.calls.length, 0);
  });
});
