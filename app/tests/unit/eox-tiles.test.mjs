// EOX tile cache (docs/core/eox-tile-cache.md): the rules, the gate to EOX, the disk store
// and the switch. No network: EOX is a function here. The disk store uses a folder under the
// git-ignored app/infra/data, on the repo's own drive.
import test, { describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseTile, tileKey, upstreamUrl, isJpeg, backoffMs, retryAfterMs, judgeUpstream, evictionPlan,
  switchVerdict, packTileCount, tileOf, MAX_ZOOM, LAYER, TILE_CACHE_CONTROL,
} from '../../api/v1/farm/features/eox-tiles/rules.mjs';
import { createGate, singleFlight, Busy } from '../../api/v1/farm/features/eox-tiles/limiter.mjs';
import { createStore } from '../../api/v1/farm/features/eox-tiles/store.mjs';
import { createTileService } from '../../api/v1/farm/features/eox-tiles/service.mjs';
import { readSettings, folderProblem, DEFAULT_DIR } from '../../api/v1/farm/features/eox-tiles/settings.mjs';
import { tinyJpeg } from '../fixtures/eox-tiles-fake.mjs';
import * as basemap from '../../src/crm/components/farm/basemap.ts';
import { followTileCache } from '../../src/crm/features/eox-tiles/follow.ts';

// Loading the platform builds a database pool. Nothing here uses it: these settings point nowhere.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const { default: feature } = await import('../../api/v1/farm/features/eox-tiles/feature.mjs');
const { check } = await import('../../api/v1/farm/features.mjs');

const APP = fileURLToPath(new URL('../../', import.meta.url));
const SCRATCH = join(APP, 'infra', 'data', `eox-tiles-unit-${process.pid}`);
after(() => rm(SCRATCH, { recursive: true, force: true }));
const JPEG = tinyJpeg();
const tick = () => new Promise((r) => setImmediate(r));

describe('tile addresses: strict', () => {
  test('good ones', () => {
    assert.deepEqual(parseTile('0', '0', '0.jpg'), { z: 0, x: 0, y: 0 });
    assert.deepEqual(parseTile('14', '8123', '5397.jpg'), { z: 14, x: 8123, y: 5397 });
    assert.deepEqual(parseTile('15', '32767', '32767.jpg'), { z: 15, x: 32767, y: 32767 });
  });
  test('zoom 0 to 15 only', () => {
    assert.equal(MAX_ZOOM, 15);
    assert.equal(parseTile('16', '0', '0.jpg'), null);
    assert.equal(parseTile('99', '0', '0.jpg'), null);
  });
  test('inside the grid for that zoom', () => {
    assert.equal(parseTile('1', '2', '0.jpg'), null);
    assert.equal(parseTile('1', '0', '2.jpg'), null);
    assert.equal(parseTile('15', '32768', '0.jpg'), null);
  });
  test('plain decimal integers, nothing else', () => {
    for (const [z, x, y] of [
      ['-1', '0', '0.jpg'], ['01', '0', '0.jpg'], ['1', '00', '0.jpg'], ['1', '0', '01.jpg'], ['1.0', '0', '0.jpg'],
      ['1', '0x1', '0.jpg'], ['1', '1e1', '0.jpg'], [' 1', '0', '0.jpg'], ['1', '0', '0.png'], ['1', '0', '0'],
      ['1', '0', '0.jpg.jpg'], ['1', '0', '..%2f.jpg'], ['1', '', '0.jpg'], ['', '0', '0.jpg'], ['1', '0', '.jpg'],
      ['1', '0', '0.JPG'], ['1', '+1', '0.jpg'], ['1', '0', '0.jpeg'], ['1', '0', '0.jpg?x=1'],
    ]) assert.equal(parseTile(z, x, y), null, `${z}/${x}/${y}`);
    assert.equal(parseTile(1, 0, '0.jpg'), null, 'strings only');
    assert.equal(parseTile('1', '0', null), null);
  });
  test('the disk key and the EOX address (EOX order is z/y/x)', () => {
    const t = { z: 14, x: 8123, y: 5397 };
    assert.equal(tileKey(t), '14/8123/5397.jpg');
    assert.equal(upstreamUrl('https://tiles.maps.eox.at', t), 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/14/5397/8123.jpg');
    assert.equal(upstreamUrl('http://127.0.0.1:9/', t), 'http://127.0.0.1:9/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/14/5397/8123.jpg');
  });
  test('the same layer and address as the web maps use', () => {
    assert.equal(LAYER, basemap.IMAGERY_LAYER);
    assert.equal(upstreamUrl(basemap.IMAGERY_HOST, { z: 14, x: 8123, y: 5397 }), basemap.imageryTileUrl(14, 8123, 5397));
    assert.equal(MAX_ZOOM, basemap.IMAGERY_MAXZOOM);
  });
});

describe('what EOX answered', () => {
  test('only a real JPEG of sensible size is a tile', () => {
    assert.equal(isJpeg(JPEG), true);
    assert.equal(isJpeg(Buffer.from('<html>')), false);
    assert.equal(isJpeg(Buffer.alloc(0)), false);
    assert.equal(isJpeg(null), false);
    assert.equal(isJpeg(Buffer.concat([JPEG, Buffer.alloc(600 * 1024)])), false, 'too big');
  });
  test('verdicts', () => {
    assert.equal(judgeUpstream(200, JPEG), 'tile');
    assert.equal(judgeUpstream(200, Buffer.from('<html>')), 'failed');
    assert.equal(judgeUpstream(404, null), 'missing');
    assert.equal(judgeUpstream(429, null), 'refused');
    for (const s of [0, 500, 502, 503, 403, 301]) assert.equal(judgeUpstream(s, null), 'failed', String(s));
  });
  test('backoff doubles from 2 s to at most 5 minutes', () => {
    assert.deepEqual([1, 2, 3, 4].map((n) => backoffMs(n)), [2000, 4000, 8000, 16000]);
    assert.equal(backoffMs(30), 300_000);
    assert.equal(backoffMs(1e9), 300_000);
  });
  test('Retry-After is honoured, within 2 s and 5 minutes', () => {
    assert.equal(backoffMs(1, '30'), 30_000);
    assert.equal(backoffMs(5, '1'), 2000);
    assert.equal(backoffMs(1, '86400'), 300_000);
    const now = Date.parse('2026-12-29T12:00:00Z');
    assert.equal(retryAfterMs('Tue, 29 Dec 2026 12:01:00 GMT', now), 60_000);
    assert.equal(retryAfterMs('soon'), null);
    assert.equal(backoffMs(3, 'soon'), 8000, 'not understood: our own doubling');
  });
  test('tiles are kept by browsers, privately, for 30 days', () => {
    assert.equal(TILE_CACHE_CONTROL, 'private, max-age=2592000, immutable');
  });
});

describe('eviction: oldest stored first', () => {
  const f = (key, size, mtimeMs) => ({ key, size, mtimeMs });
  test('under the cap: nothing goes', () => {
    assert.deepEqual(evictionPlan([f('a', 10, 1), f('b', 10, 2)], 20), { remove: [], freed: 0, left: 20 });
  });
  test('over the cap: the oldest go until it fits', () => {
    const files = [f('new', 10, 300), f('old', 10, 100), f('mid', 10, 200), f('older', 10, 50)];
    assert.deepEqual(evictionPlan(files, 25), { remove: ['older', 'old'], freed: 20, left: 20 });
  });
  test('same age: by name, so the choice is repeatable', () => {
    assert.deepEqual(evictionPlan([f('b', 10, 1), f('a', 10, 1)], 10).remove, ['a']);
  });
  test('everything if it must', () => {
    assert.deepEqual(evictionPlan([f('a', 10, 1), f('b', 10, 2)], 0).remove, ['a', 'b']);
  });
});

describe('the switch', () => {
  const v = (o) => switchVerdict({ account: 'active', ...o });
  test('off unless the owner switched it on', () => {
    for (const state of [null, 'planned', 'paused', 'retired']) assert.equal(v({ state }).on, false, String(state));
    assert.deepEqual(v({ state: 'on' }), { on: true, reason: 'on' });
  });
  test('testing: chosen accounts and staff only', () => {
    assert.equal(v({ state: 'testing' }).on, false);
    assert.equal(v({ state: 'testing', tester: true }).on, true);
    assert.equal(v({ state: 'testing', operator: true, account: null }).on, true);
  });
  test('no new outside work for an unchecked trial or an ended account: their maps stay on EOX', () => {
    assert.deepEqual(v({ state: 'on', account: 'trial', card: false }), { on: false, reason: 'card_check_required' });
    assert.equal(v({ state: 'on', account: 'trial', card: true }).on, true);
    for (const account of ['trial_ended', 'lapsed', 'closed', null]) assert.equal(v({ state: 'on', account }).on, false, String(account));
    assert.equal(v({ state: 'on', account: 'past_due' }).on, true);
  });
  test('a refused cache folder keeps it off', () => {
    assert.deepEqual(v({ state: 'on', folderRefused: true }), { on: false, reason: 'cache_folder_refused' });
  });
});

describe('the gate to EOX', () => {
  // A clock the test moves by hand; timers fire when it passes them.
  function clock() {
    let t = 1_000_000; const timers = [];
    return {
      now: () => t,
      setTimer: (fn, ms) => { const h = { at: t + ms, fn, done: false }; timers.push(h); return h; },
      async advance(ms) {
        const end = t + ms;
        for (;;) {
          const due = timers.filter((h) => !h.done && h.at <= end).sort((a, b) => a.at - b.at)[0];
          if (!due) break;
          t = due.at; due.done = true; due.fn(); await tick(); await tick();
        }
        t = end; await tick();
      },
    };
  }
  test('never more than `concurrency` at once', async () => {
    const c = clock();
    const gate = createGate({ concurrency: 2, perSecond: 100, now: c.now, setTimer: c.setTimer });
    let open = 0; let most = 0; const release = [];
    const job = () => new Promise((r) => { open++; most = Math.max(most, open); release.push(() => { open--; r(); }); });
    const all = Array.from({ length: 6 }, () => gate.run(job));
    await tick();
    assert.equal(open, 2); assert.equal(gate.queued, 4);
    while (release.length || open) { release.shift()?.(); await tick(); await tick(); await c.advance(30); }
    await Promise.all(all);
    assert.equal(most, 2);
  });
  test('never more than `perSecond` started in a second', async () => {
    const c = clock();
    const gate = createGate({ concurrency: 10, perSecond: 3, now: c.now, setTimer: c.setTimer, maxWaitMs: 60_000 });
    const startedAt = [];
    const all = Array.from({ length: 7 }, () => gate.run(async () => { startedAt.push(c.now()); }));
    await tick();
    assert.equal(startedAt.length, 3);
    await c.advance(999); assert.equal(startedAt.length, 3, 'still the same second');
    await c.advance(1); assert.equal(startedAt.length, 6);
    await c.advance(1000); assert.equal(startedAt.length, 7);
    await Promise.all(all);
    for (const t of startedAt) assert.ok(startedAt.filter((u) => u > t - 1000 && u <= t).length <= 3);
  });
  test('after a refusal: nobody asks EOX until the backoff passes, and callers hear how long', async () => {
    const c = clock();
    const gate = createGate({ now: c.now, setTimer: c.setTimer });
    assert.equal(gate.backOff(), 2000);
    let ran = 0;
    await assert.rejects(gate.run(async () => { ran++; }), (e) => e instanceof Busy && e.reason === 'upstream_backoff' && e.retryAfterMs === 2000);
    await c.advance(1500);
    await assert.rejects(gate.run(async () => { ran++; }), (e) => e.retryAfterMs === 500);
    assert.equal(ran, 0);
    await c.advance(500);
    await gate.run(async () => { ran++; });
    assert.equal(ran, 1);
  });
  test('refusals in a row double the wait; a success starts again', async () => {
    const c = clock();
    const gate = createGate({ now: c.now, setTimer: c.setTimer });
    assert.equal(gate.backOff(), 2000); await c.advance(2000);
    assert.equal(gate.backOff(), 4000); await c.advance(4000);
    assert.equal(gate.backOff('20'), 20_000, 'EOX said 20 s'); await c.advance(20_000);
    gate.succeeded();
    assert.equal(gate.backOff(), 2000);
  });
  test('a refusal turns away those already waiting instead of sending them later in a burst', async () => {
    const c = clock();
    const gate = createGate({ concurrency: 1, perSecond: 100, now: c.now, setTimer: c.setTimer });
    let finish; const first = gate.run(() => new Promise((r) => { finish = r; }));
    const waiting = gate.run(async () => 'should not run');
    await tick();
    gate.backOff('9');
    await assert.rejects(waiting, (e) => e.reason === 'upstream_backoff' && e.retryAfterMs === 9000);
    finish(); await first;
  });
  test('a full queue and a long wait are refused, not piled up', async () => {
    const c = clock();
    const gate = createGate({ concurrency: 1, perSecond: 100, maxQueue: 2, maxWaitMs: 5000, now: c.now, setTimer: c.setTimer });
    let finish; const first = gate.run(() => new Promise((r) => { finish = r; }));
    await tick();
    const caught = (p) => p.then(() => null, (e) => e);
    const a = caught(gate.run(async () => 'a')); const b = caught(gate.run(async () => 'b'));
    await assert.rejects(gate.run(async () => 'c'), (e) => e.reason === 'upstream_queue_full');
    await c.advance(6000);
    assert.equal((await a)?.reason, 'upstream_queue_timeout');
    assert.equal((await b)?.reason, 'upstream_queue_timeout');
    finish(); await first;
  });
});

describe('single flight', () => {
  test('one call per key while it is out; a new one after', async () => {
    const sf = singleFlight();
    let calls = 0; let finish;
    const fn = () => { calls++; return new Promise((r) => { finish = r; }); };
    const ps = [sf.do('k', fn), sf.do('k', fn), sf.do('k', fn)];
    const other = sf.do('j', async () => 'j');
    await tick();
    assert.equal(calls, 1); assert.equal(sf.size, 1);
    finish('v');
    assert.deepEqual(await Promise.all(ps), ['v', 'v', 'v']);
    assert.equal(await other, 'j');
    assert.equal(sf.size, 0);
    sf.do('k', fn); await tick();
    assert.equal(calls, 2);
    finish('w');
  });
  test('a failure reaches every waiter and is not kept', async () => {
    const sf = singleFlight();
    const boom = () => Promise.reject(new Error('boom'));
    const r = await Promise.allSettled([sf.do('k', boom), sf.do('k', boom)]);
    assert.deepEqual(r.map((x) => x.status), ['rejected', 'rejected']);
    assert.equal(await sf.do('k', async () => 'fine'), 'fine');
  });
});

describe('the disk store', () => {
  test('stores, serves, and refuses keys that are not tiles', async () => {
    const dir = join(SCRATCH, 'store-a');
    const store = createStore({ dir, maxBytes: 1e9 });
    assert.equal(await store.get('3/1/2.jpg'), null);
    await store.put('3/1/2.jpg', JPEG);
    assert.deepEqual(await store.get('3/1/2.jpg'), JPEG);
    assert.equal(store.total, JPEG.length);
    await store.put('3/1/2.jpg', JPEG);
    assert.equal(store.total, JPEG.length, 'replacing a tile does not count it twice');
    for (const bad of ['../x.jpg', '3/1/../../../x.jpg', '3/1/2.png', '/etc/passwd', '3\\1\\2.jpg']) {
      await assert.rejects(store.get(bad), /bad tile key/, bad);
      await assert.rejects(store.put(bad, JPEG), /bad tile key/, bad);
    }
    assert.deepEqual((await readdir(join(dir, '3', '1'))).sort(), ['2.jpg'], 'no temporary file left behind');
  });
  test('over the cap: the oldest stored go first, down to 90%', async () => {
    const dir = join(SCRATCH, 'store-b');
    const size = JPEG.length;
    const store = createStore({ dir, maxBytes: size * 10 });
    for (let i = 0; i < 10; i++) {
      await store.put(`5/${i}/0.jpg`, JPEG);
      const t = new Date(Date.UTC(2026, 0, 1, 0, i));
      await utimes(join(dir, '5', String(i), '0.jpg'), t, t);   // tile i stored i minutes in
    }
    assert.equal(store.total, size * 10);
    await store.put('5/10/0.jpg', JPEG);   // 11 tiles: over the cap
    await (store.evicting ?? Promise.resolve());
    const left = [];
    for (let i = 0; i <= 10; i++) if (await store.get(`5/${i}/0.jpg`)) left.push(i);
    assert.deepEqual(left, [2, 3, 4, 5, 6, 7, 8, 9, 10], 'the two oldest went; 9 tiles is 90% of 10');
    assert.equal(store.total, size * 9);
  });
  test('the size is counted from what is already on disk, and crash leftovers are cleared', async () => {
    const dir = join(SCRATCH, 'store-c');
    await mkdir(join(dir, '2', '1'), { recursive: true });
    await writeFile(join(dir, '2', '1', '1.jpg'), JPEG);
    await writeFile(join(dir, '2', '1', '0.jpg.part-1-1'), 'half');
    await writeFile(join(dir, 'notes.txt'), 'not a tile');
    const store = createStore({ dir, maxBytes: 1e9 });
    await store.count();
    assert.equal(store.total, JPEG.length);
    assert.deepEqual((await readdir(join(dir, '2', '1'))).sort(), ['1.jpg']);
    assert.ok(await stat(join(dir, 'notes.txt')), 'other files are left alone');
  });
});

describe('a tile through the service', () => {
  function fakeEox() {
    const eox = { calls: 0, answer: { status: 200, body: JPEG, retryAfter: null }, hold: null };
    eox.fetchTile = async (base, t) => {
      eox.calls++; eox.last = upstreamUrl(base, t);
      if (eox.hold) await eox.hold;
      return eox.answer;
    };
    return eox;
  }
  const make = (name, eox) => createTileService({
    store: createStore({ dir: join(SCRATCH, name), maxBytes: 1e9 }),
    gate: createGate({ concurrency: 2, perSecond: 4 }),
    fetchTile: eox.fetchTile, upstream: 'http://eox.invalid', log: { warn() {} },
  });
  const T = { z: 12, x: 2047, y: 1361 };

  test('first: from EOX and stored; then from the disk with no EOX call', async () => {
    const eox = fakeEox(); const svc = make('svc-a', eox);
    const a = await svc.get(T);
    assert.deepEqual([a.status, a.from, eox.calls], [200, 'eox', 1]);
    assert.equal(eox.last, 'http://eox.invalid/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/12/1361/2047.jpg');
    const b = await svc.get(T);
    assert.deepEqual([b.status, b.from, eox.calls], [200, 'cache', 1]);
    assert.deepEqual(b.body, JPEG);
  });
  test('many asking for one new tile at once: EOX is asked once', async () => {
    const eox = fakeEox(); const svc = make('svc-b', eox);
    let open; eox.hold = new Promise((r) => { open = r; });
    const all = Array.from({ length: 20 }, () => svc.get(T));
    await tick(); await tick();
    open();
    const r = await Promise.all(all);
    assert.equal(eox.calls, 1);
    assert.ok(r.every((x) => x.status === 200));
  });
  test('EOX has no such tile: 404, remembered, not asked again within the hour', async () => {
    const eox = fakeEox(); eox.answer = { status: 404, body: null, retryAfter: null };
    const svc = make('svc-c', eox);
    assert.equal((await svc.get(T)).status, 404);
    assert.equal((await svc.get(T)).status, 404);
    assert.equal(eox.calls, 1);
  });
  test('429: Busy with EOX\'s wait, nothing stored, and the next tile is not even asked for', async () => {
    const eox = fakeEox(); eox.answer = { status: 429, body: null, retryAfter: '12' };
    const svc = make('svc-d', eox);
    await assert.rejects(svc.get(T), (e) => e instanceof Busy && e.reason === 'upstream_refused' && e.retryAfterMs === 12_000);
    await assert.rejects(svc.get({ z: 12, x: 1, y: 1 }), (e) => e.reason === 'upstream_backoff');
    assert.equal(eox.calls, 1);
    assert.equal(await svc.store.get(tileKey(T)), null);
  });
  test('5xx or a web page instead of a picture: Busy, backed off, nothing stored', async () => {
    for (const answer of [{ status: 503, body: null }, { status: 200, body: Buffer.from('<html>busy</html>') }, { status: 0, body: null }]) {
      const eox = fakeEox(); eox.answer = { retryAfter: null, ...answer };
      const svc = make(`svc-e-${answer.status}`, eox);
      await assert.rejects(svc.get(T), (e) => e.reason === 'upstream_failed' && e.retryAfterMs === 2000);
      assert.equal(await svc.store.get(tileKey(T)), null);
    }
  });
});

describe('settings', () => {
  test('defaults: the git-ignored data folder beside the code, 2 GB, 4 a second, 2 at once, EOX itself', () => {
    const s = readSettings({});
    assert.equal(s.dir, DEFAULT_DIR);
    assert.equal(DEFAULT_DIR, join(APP, 'infra', 'data', 'eox-tiles'));
    assert.deepEqual([s.maxBytes, s.perSecond, s.concurrency, s.upstream], [2048 * 1024 * 1024, 4, 2, 'https://tiles.maps.eox.at']);
  });
  test('the stand-in address is for development only: a server can only ever ask EOX', () => {
    assert.equal(readSettings({ NODE_ENV: 'development', EOX_TILE_UPSTREAM: 'http://127.0.0.1:5601' }).upstream, 'http://127.0.0.1:5601');
    for (const NODE_ENV of ['production', undefined, 'test']) assert.equal(readSettings({ NODE_ENV, EOX_TILE_UPSTREAM: 'http://evil.example' }).upstream, 'https://tiles.maps.eox.at', String(NODE_ENV));
  });
  test('bad numbers fall back to the defaults; limits are kept small', () => {
    const s = readSettings({ EOX_TILE_CACHE_MAX_MB: 'lots', EOX_TILE_FETCH_PER_SEC: '500', EOX_TILE_FETCH_CONCURRENCY: '0' });
    assert.deepEqual([s.maxBytes, s.perSecond, s.concurrency], [2048 * 1024 * 1024, 4, 2]);
    assert.equal(readSettings({ EOX_TILE_CACHE_MAX_MB: '10' }).maxBytes, 10 * 1024 * 1024);
  });
  test('the folder is checked by writing to it: made when missing, refused when it cannot be written', async () => {
    const base = join(APP, 'infra', 'data', `eox-probe-test-${process.pid}`);
    try {
      const fresh = join(base, 'a', 'b');
      assert.equal(folderProblem(fresh), null);
      assert.deepEqual(await readdir(fresh), [], 'the probe file is removed again');
      // A path under a plain file can never be a folder, on every system and for every user.
      await writeFile(join(base, 'file'), 'x');
      const why = folderProblem(join(base, 'file', 'tiles'));
      assert.match(why, /EOX_TILE_CACHE_DIR .* cannot be written to \((ENOTDIR|EEXIST)\): the tile cache stays off/);
    } finally { await rm(base, { recursive: true, force: true }); }
  });
  test('on a Windows laptop, never the C: drive', { skip: process.platform !== 'win32' }, () => {
    assert.match(readSettings({ NODE_ENV: 'development', EOX_TILE_CACHE_DIR: 'C:\\tiles' }).refused, /C:/);
    assert.equal(readSettings({ NODE_ENV: 'development', EOX_TILE_CACHE_DIR: 'D:\\tiles' }).refused, null);
    assert.doesNotMatch(DEFAULT_DIR, /^c:/i, 'the default sits with the repo, which is not on C:');
  });
});

describe('routes: only this layer, only numbers', () => {
  const f = check('eox-tiles', feature);
  const route = (path) => f.routes.find((r) => r.re.test(path));
  test('both routes need a sign-in and someone who can see farms', () => {
    for (const r of f.routes) assert.deepEqual([r.method, r.capability, r.needs, r.reading], ['GET', 'farm-setup', 'view', true]);
  });
  test('paths that are not one tile of this layer match nothing', () => {
    assert.ok(route('/farm/tiles/eox/14/8123/5397.jpg'));
    assert.ok(route('/farm/tiles/eox/status'));
    for (const p of [
      '/farm/tiles/eox/14/8123', '/farm/tiles/eox/14/8123/5397/1.jpg', '/farm/tiles/other/14/8123/5397.jpg',
      '/farm/tiles/eox/https:/evil.example/x.jpg', '/farm/tiles/eox/14/8123/..%2F..%2Fx.jpg', '/farm/tiles/eox',
      '/farm/tiles/usgs/14/8123/5397.jpg', '/farm/tiles/eox/s2cloudless-2020/14/8123/5397.jpg',
    ]) {
      const r = route(p);
      if (!r) continue;
      // Matched the three-part pattern: the handler's strict check must still refuse it.
      const m = r.re.exec(p); const parts = r.names.map((_, i) => m[i + 1]);
      assert.equal(r.path, '/farm/tiles/eox/:z(slug)/:x(slug)/:y(slug)', p);
      assert.equal(parseTile(...parts), null, p);
    }
  });
});

describe('the web maps follow the switch', () => {
  after(() => basemap.setImageryCache(null));
  const origin = 'https://app.report.farm';
  const answer = (data, ok = true) => async () => ({ ok, json: async () => ({ success: true, data }) });

  test('off: EOX directly, exactly as before', () => {
    basemap.setImageryCache(null);
    assert.equal(basemap.imageryTiles(), basemap.IMAGERY_TILES);
    assert.equal(basemap.imageryRasterSource().tiles[0], basemap.IMAGERY_TILES);
  });
  test('on: every EOX tile from our own origin, same zoom range and credit', async () => {
    assert.equal(await followTileCache({ bearer: false }, origin, answer({ on: true, tiles: '/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg' })), true);
    assert.equal(basemap.imageryTiles(), `${origin}/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg`);
    assert.equal(basemap.imageryTileUrl(14, 8123, 5397), `${origin}/api/v1/farm/tiles/eox/14/8123/5397.jpg`, 'our order is z/x/y');
    const s = basemap.imageryRasterSource();
    assert.deepEqual(s, { type: 'raster', tiles: [`${origin}/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg`], tileSize: 256, maxzoom: 15, attribution: basemap.IMAGERY_ATTRIBUTION });
    assert.match(s.attribution, /EOX/); assert.match(s.attribution, /CC BY 4\.0/);
    assert.equal(basemap.eoxLayerId({ layers: [{ id: 'sat', type: 'raster', source: 'imagery' }], sources: { imagery: { tiles: s.tiles } } }), 'sat', 'the US layer still finds the EOX layer');
  });
  test('a style made before the answer still follows it (tiles are read late)', () => {
    basemap.setImageryCache(null);
    const early = basemap.imageryRasterSource();
    basemap.setImageryCache(`${origin}/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg`);
    assert.equal(early.tiles[0], `${origin}/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg`);
    assert.equal(JSON.parse(JSON.stringify(early)).tiles[0], `${origin}/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg`);
  });
  test('switched off, refused, failed, odd answers or a development sign-in: back to EOX', async () => {
    const cases = [
      [{ bearer: false }, answer({ on: false, tiles: null })],
      [{ bearer: false }, answer({ on: true, tiles: '/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg' }, false)],
      [{ bearer: false }, async () => { throw new Error('offline'); }],
      [{ bearer: false }, answer({ on: true, tiles: 'https://evil.example/{z}/{x}/{y}.jpg' })],
      [{ bearer: false }, answer({ on: true, tiles: '/api/v1/other/{z}/{x}/{y}.jpg' })],
      [{ bearer: false }, async () => ({ ok: true, json: async () => null })],
      [{ bearer: true }, answer({ on: true, tiles: '/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg' })],
    ];
    for (const [who, get] of cases) {
      basemap.setImageryCache(`${origin}/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg`);
      assert.equal(await followTileCache(who, origin, get), false);
      assert.equal(basemap.imageryTiles(), basemap.IMAGERY_TILES);
    }
  });
  test('only our own cache path can be set', () => {
    for (const t of ['https://evil.example/{z}/{x}/{y}.jpg', '/api/v1/farm/tiles/eox/{z}/{y}/{x}.jpg', 'javascript:alert(1)', '']) {
      assert.equal(basemap.setImageryCache(t), false, t);
      assert.equal(basemap.imageryTiles(), basemap.IMAGERY_TILES);
    }
  });
});

describe('offline packs (design): tile counts', () => {
  test('a 1 km square farm at z12-15 is tens of tiles', () => {
    // About 1 km across near 41.6 N (Iowa).
    const n = packTileCount([-93.62, 41.59, -93.608, 41.599]);
    assert.ok(n >= 4 && n <= 60, String(n));
  });
  test('tile arithmetic matches the 3D view and the web grid', () => {
    assert.deepEqual(tileOf(0, 0, 1), { x: 1, y: 1 });
    assert.deepEqual(tileOf(-180, 85.06, 3), { x: 0, y: 0 });
    assert.deepEqual(tileOf(180, -85.06, 3), { x: 7, y: 7 });
  });
});
