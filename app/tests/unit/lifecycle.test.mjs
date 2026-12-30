// Server lifecycle rules: readiness, log lines, request ids, and the stop registry.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { migrationGap, isReady, readyReply, tokenMatches } from '../../api/v1/ops/health-rules.mjs';
import { line, accessLine, newRequestId, upstreamIdFrom, withRequest, currentRequestId, currentUpstreamId } from '../../api/v1/lib/log.mjs';
import { wantedMigration } from '../../api/v1/db/migrate.mjs';

const up = (missing = []) => ({ db: 'up', migrations: migrationGap(['1.sql', '2.sql', ...missing], ['1.sql', '2.sql']), stopping: false });

describe('readiness', () => {
  test('counts what this build ships, not what the ledger has extra', () => {
    assert.deepEqual(migrationGap(['a.sql', 'b.sql', 'c.sql'], ['a.sql', 'c.sql', 'old.sql']), { expected: 3, applied: 2, missing: ['b.sql'] });
    assert.deepEqual(migrationGap([], ['x.sql']), { expected: 0, applied: 0, missing: [] });
  });
  test('ready only with the database up, every migration in, and not stopping', () => {
    assert.equal(isReady(up()), true);
    assert.equal(isReady(up(['3.sql'])), false, 'a migration missing');
    assert.equal(isReady({ ...up(), db: 'down', migrations: null }), false, 'database down');
    assert.equal(isReady({ ...up(), stopping: true }), false, 'shutting down');
    assert.equal(isReady({ db: 'up', migrations: null, stopping: false }), false, 'ledger unknown');
  });
  test('the public answer is only ok; the detail needs the token', () => {
    assert.deepEqual(readyReply(up()), { status: 200, body: { ok: true } });
    assert.deepEqual(readyReply({ ...up(), db: 'down', migrations: null }), { status: 503, body: { ok: false } });
    const r = readyReply(up(['3.sql']), { detail: true, extra: { uptime_s: 5 } });
    assert.equal(r.status, 503);
    assert.deepEqual(r.body.detail, { db: 'up', migrations: { expected: 3, applied: 2, missing: ['3.sql'] }, stopping: false, uptime_s: 5 });
  });
  test('a long list of missing migrations is cut short', () => {
    const many = Array.from({ length: 50 }, (_, i) => `${i}.sql`);
    const r = readyReply({ db: 'up', migrations: migrationGap(many, []), stopping: false }, { detail: true });
    assert.equal(r.body.detail.migrations.missing.length, 20);
    assert.equal(r.body.detail.migrations.expected, 50);
  });
  test('the token: no token set, a short one, or a wrong one gives nothing', () => {
    const want = 'a-long-random-token-123';
    assert.equal(tokenMatches(want, want), true);
    assert.equal(tokenMatches('a-long-random-token-124', want), false);
    assert.equal(tokenMatches(undefined, want), false);
    assert.equal(tokenMatches('', want), false);
    assert.equal(tokenMatches(['x'], want), false);
    assert.equal(tokenMatches('short', 'short'), false, 'too short to be a secret');
    assert.equal(tokenMatches('anything', undefined), false, 'not set');
  });
  test('the ledger compared is the one the migrator would apply', () => {
    assert.equal(wantedMigration('400_feat_attention.sql', ['webhooks']), false);
    assert.equal(wantedMigration('340_platform_catalogue.sql', ['webhooks']), true);
  });
});

describe('log lines', () => {
  const now = new Date('2026-12-20T10:00:00Z');
  test('one JSON line with level, source and request id', () => {
    const o = JSON.parse(line('warn', ['[scans] run failed', 'scan.optical', 42], { now, req: 'r-1' }));
    assert.deepEqual(o, { t: '2026-12-20T10:00:00.000Z', level: 'warn', src: 'scans', msg: 'run failed scan.optical 42', req: 'r-1' });
  });
  test('no prefix, no source; no request, no id; newlines stay inside the line', () => {
    const text = line('info', ['plain\nsecond line'], { now });
    assert.equal(text.includes('\n'), false);
    assert.deepEqual(JSON.parse(text), { t: '2026-12-20T10:00:00.000Z', level: 'info', msg: 'plain\nsecond line' });
  });
  test('errors keep their message and a huge message is cut', () => {
    assert.match(JSON.parse(line('error', ['[api] error:', new Error('boom')], { now })).msg, /^error: Error: boom/);
    assert.ok(JSON.parse(line('info', ['x'.repeat(20_000)], { now })).msg.length <= 8001);
  });
  test('the access line never carries the query string', () => {
    const o = JSON.parse(accessLine({ method: 'GET', url: '/api/v1/shared/report?token=SECRET', status: 200, ms: 3.2, req: 'r-2', now }));
    assert.equal(o.path, '/api/v1/shared/report');
    assert.equal(JSON.stringify(o).includes('SECRET'), false);
    assert.deepEqual([o.level, o.status, o.req, o.msg], ['info', 200, 'r-2', 'GET /api/v1/shared/report 200']);
    assert.equal(JSON.parse(accessLine({ method: 'POST', url: '/x', status: 500, ms: 1, now })).level, 'error');
  });
  test('probes that answered well are not written; failing ones are', () => {
    assert.equal(accessLine({ method: 'GET', url: '/readyz', status: 200, ms: 1 }), null);
    assert.equal(accessLine({ method: 'GET', url: '/api/v1/healthz', status: 200, ms: 1 }), null);
    assert.ok(accessLine({ method: 'GET', url: '/readyz', status: 503, ms: 1 }));
  });
  test('the request id is always made here; an inbound one is kept beside it only when it is a plain token', () => {
    assert.match(newRequestId(), /^[0-9a-f-]{36}$/);
    assert.notEqual(newRequestId(), newRequestId());
    assert.equal(upstreamIdFrom('abc-123.DEF:9_x'), 'abc-123.DEF:9_x');
    for (const bad of [undefined, '', 'has space', 'x'.repeat(129), 'a"b', 'ü', ['a']]) {
      assert.equal(upstreamIdFrom(bad), null, String(bad));
    }
  });
  test('the caller\'s id is on the line as `up`, never as `req`', () => {
    const o = JSON.parse(line('info', ['[x] y'], { now, req: 'r-9', up: 'caller-1' }));
    assert.deepEqual([o.req, o.up], ['r-9', 'caller-1']);
    const a = JSON.parse(accessLine({ method: 'GET', url: '/x', status: 200, ms: 1, req: 'r-9', up: 'caller-1', now }));
    assert.deepEqual([a.req, a.up], ['r-9', 'caller-1']);
  });
  test('the request id follows async work', async () => {
    assert.equal(currentRequestId(), null);
    await withRequest('r-3', async () => {
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(currentRequestId(), 'r-3');
      assert.equal(currentUpstreamId(), 'up-3');
    }, 'up-3');
  });
});

// The registry is one per process, and shutdown happens once: these run in order.
describe('stop registry', async () => {
  const { repeat, onStop, shutdown, isStopping } = await import('../../api/v1/ops/lifecycle.mjs');

  test('a loop never runs two ticks at once', async () => {
    let n = 0; let release;
    const loop = repeat('test-overlap', () => { n++; return new Promise((r) => { release = r; }); }, 60_000, { firstInMs: null });
    const soon = () => new Promise((r) => setImmediate(r));
    const a = loop.run(); const b = loop.run();
    assert.equal(a, b);
    await soon();
    assert.equal(n, 1);
    release(); await a;
    const c = loop.run(); await soon();
    assert.equal(n, 2);
    release(); await c;
  });

  test('shutdown waits for work under way, stops loops, then closes; a stuck request is cut at the deadline', async () => {
    const order = [];
    let ticks = 0;
    repeat('test-loop', async () => { ticks++; await new Promise((r) => setTimeout(r, 300)); order.push('tick done'); }, 50, { firstInMs: 0 });
    await new Promise((r) => setTimeout(r, 20));   // the first tick is under way
    onStop('test-thing', async () => { order.push('thing stopped'); });

    const server = http.createServer((req, res) => {
      if (req.url === '/slow') { setTimeout(() => res.end('done'), 300); return; }
      if (req.url === '/stuck') { res.write('…'); return; }   // never ends
      res.end('ok');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    await (await fetch(`${base}/fast`)).text();   // leaves a kept-alive idle connection
    const slow = fetch(`${base}/slow`).then((r) => r.text());
    const stuck = fetch(`${base}/stuck`).then((r) => r.text()).catch(() => 'cut');
    await new Promise((r) => setTimeout(r, 50));

    const t0 = Date.now();
    const out = await shutdown({ server, graceMs: 1_500, closers: [() => { order.push('closed'); }] });
    assert.equal(isStopping(), true);
    assert.equal(await slow, 'done', 'a request under way finishes');
    assert.equal(await stuck, 'cut', 'a request that never ends is cut at the deadline');
    assert.equal(out.timedOut, true);
    assert.deepEqual(out.waiting, [], 'every stop finished');
    assert.ok(Date.now() - t0 < 4_000);
    assert.deepEqual(order.slice(-1), ['closed'], 'closers run last');
    assert.ok(order.indexOf('tick done') < order.indexOf('closed'), 'the tick under way was awaited');
    const before = ticks;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(ticks, before, 'no tick after stopping');
    await assert.rejects(fetch(`${base}/fast`, { signal: AbortSignal.timeout(1000) }), 'no new connections');
    assert.equal(await shutdown(), out, 'a second call gets the same shutdown');
  });
});

describe('readiness: the file store', () => {
  test('a store that is set up must answer; one that is not used is not asked', () => {
    assert.equal(isReady({ ...up(), s3: 'up' }), true);
    assert.equal(isReady({ ...up(), s3: 'not_used' }), true);
    assert.equal(isReady({ ...up(), s3: 'down' }), false);
    assert.deepEqual(readyReply({ ...up(), s3: 'down' }), { status: 503, body: { ok: false } }, 'no detail without the token');
    assert.equal(readyReply({ ...up(), s3: 'down' }, { detail: true }).body.detail.s3, 'down');
    assert.equal('s3' in readyReply(up(), { detail: true }).body.detail, false, 'older callers unchanged');
  });
});
