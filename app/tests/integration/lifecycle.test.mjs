// Server lifecycle: readiness that means something, migrations that take turns and stop
// the boot when they fail, log lines and request ids, and a shutdown that closes the
// scans this process was running and gives their credits back.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const MARK = join(tmpdir(), `lifecycle-reader-${process.pid}`);
const TOKEN = 'lifecycle-test-health-token';
process.env.EMAIL_DRAIN_DISABLED = '1';
process.env.HEALTH_TOKEN = TOKEN;
process.env.PYTHON_BIN = process.execPath;
process.env.CROP_READER_SCRIPT = fileURLToPath(new URL('../fixtures/lifecycle-hang-reader.mjs', import.meta.url));
process.env.LIFECYCLE_READER_MARK = MARK;
const harness = await import('./harness.mjs');
const { start, stop, login, raw, serverLog, PORT, fakePort } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORIGIN = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CACHE_MS = 2_100;   // ops/health.mjs keeps an answer two seconds

let demo; let farm;
before(async () => {
  rmSync(MARK, { force: true });
  await start();
  demo = await login('ops', 'demo-buyer');
  farm = (await db.query('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [demo.tenant])).rows[0].id;
});
after(async () => { await stop(); rmSync(MARK, { force: true }); });

const ready = (path, headers = {}) => fetch(ORIGIN + path, { headers }).then(async (r) => ({ status: r.status, body: await r.json(), id: r.headers.get('x-request-id') }));

describe('readiness', () => {
  test('both paths say ready, and say nothing else to a stranger', async () => {
    for (const path of ['/readyz', '/api/v1/readyz']) {
      const r = await ready(path);
      assert.equal(r.status, 200, path);
      assert.deepEqual(r.body, { ok: true }, path);
    }
  });
  test('with the health token: database, migrations, counts', async () => {
    const files = (await import('../../api/v1/db/migrate.mjs')).shippedMigrations;
    const shipped = await files();
    for (const path of ['/readyz', '/api/v1/readyz']) {
      const r = await ready(path, { 'x-health-token': TOKEN });
      assert.equal(r.status, 200);
      assert.equal(r.body.detail.db, 'up');
      assert.deepEqual(r.body.detail.migrations, { expected: shipped.length, applied: shipped.length, missing: [] });
      assert.equal(r.body.detail.stopping, false);
      assert.deepEqual(r.body.detail.features_left_out, []);
      assert.ok(r.body.detail.requests.total > 0);
      assert.equal(typeof r.body.detail.uptime_s, 'number');
    }
    assert.deepEqual((await ready('/readyz', { 'x-health-token': `${TOKEN}x` })).body, { ok: true }, 'a wrong token gets no detail');
  });
  test('a migration missing from the ledger: not ready, and the detail names it', async () => {
    const { rows: [last] } = await db.query('SELECT filename, applied_at FROM public._migrations ORDER BY filename DESC LIMIT 1');
    await db.query('DELETE FROM public._migrations WHERE filename = $1', [last.filename]);
    try {
      await sleep(CACHE_MS);
      const pub = await ready('/api/v1/readyz');
      assert.deepEqual([pub.status, pub.body], [503, { ok: false }]);
      const r = await ready('/readyz', { 'x-health-token': TOKEN });
      assert.equal(r.status, 503);
      assert.deepEqual(r.body.detail.migrations.missing, [last.filename]);
    } finally {
      await db.query('INSERT INTO public._migrations (filename, applied_at) VALUES ($1, $2)', [last.filename, last.applied_at]);
    }
    await sleep(CACHE_MS);
    assert.equal((await ready('/readyz')).status, 200);
  });
});

describe('request ids and log lines', () => {
  test('the request id is always made by the server, on both kinds of route, whatever the caller sends', async () => {
    for (const path of ['/healthz', '/api/v1/healthz', '/api/v1/vertical']) {
      const r = await fetch(ORIGIN + path, { headers: { 'x-request-id': 'probe-abc.123' } });
      assert.match(r.headers.get('x-request-id'), /^[0-9a-f-]{36}$/, path);
    }
    const r = await fetch(`${ORIGIN}/api/v1/healthz`, { headers: { 'x-request-id': 'not ok"' } });
    assert.match(r.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
  });
  test('every line is JSON with a level; a request has one access line with both ids and no query string', async () => {
    const reply = await fetch(`${ORIGIN}/api/v1/shared/report?token=SECRETQUERYTOKEN`, { headers: { 'x-request-id': 'lifecycle-log-1' } });
    const id = reply.headers.get('x-request-id');
    await sleep(300);
    const lines = serverLog().split('\n').filter(Boolean);
    const parsed = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } });
    const notJson = lines.filter((_, i) => !parsed[i]);
    assert.deepEqual(notJson, [], 'every line is JSON');
    for (const o of parsed) assert.ok(['debug', 'info', 'warn', 'error'].includes(o.level), JSON.stringify(o));
    const access = parsed.filter((o) => o.src === 'http' && o.up === 'lifecycle-log-1');
    assert.equal(access.length, 1);
    assert.equal(access[0].req, id, 'the server id is the one sent back');
    assert.equal(access[0].path, '/api/v1/shared/report');
    assert.equal(serverLog().includes('SECRETQUERYTOKEN'), false);
    assert.ok(parsed.some((o) => o.src === 'api' && /listening/.test(o.msg)), 'the bracket prefix becomes src');
  });
});

describe('migrations', () => {
  test('two at once take turns: the second waits for the lock', async () => {
    const { runMigrations } = await import('../../api/v1/db/migrate.mjs');
    const holder = new pg.Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT), user: process.env.PGUSER, password: process.env.PGPASSWORD, database: process.env.PGDATABASE });
    await holder.connect();
    try {
      await holder.query(`SELECT pg_advisory_lock(hashtextextended('farm:migrate', 0))`);
      let done = false;
      const run = runMigrations(harness.db, { log: () => {} }).then(() => { done = true; });
      await sleep(700);
      assert.equal(done, false, 'waits while another process migrates');
      await holder.query(`SELECT pg_advisory_unlock(hashtextextended('farm:migrate', 0))`);
      await run;
      assert.equal(done, true);
    } finally { await holder.end(); }
  });

  // Second API processes, each on a database of its own made here.
  const admin = () => new pg.Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT), user: process.env.PGUSER, password: process.env.PGPASSWORD, database: 'postgres' });
  const made = [];
  const freshDb = async (suffix, sql = null) => {
    const name = `${process.env.PGDATABASE}_${suffix}`;
    const a = admin(); await a.connect();
    try {
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.query(`CREATE DATABASE ${name}`);
    } finally { await a.end(); }
    made.push(name);
    if (sql) {
      const c = new pg.Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT), user: process.env.PGUSER, password: process.env.PGPASSWORD, database: name });
      await c.connect();
      try { await c.query(sql); } finally { await c.end(); }
    }
    return name;
  };
  after(async () => {
    const a = admin(); await a.connect();
    try { for (const n of made) await a.query(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`); } finally { await a.end(); }
  });
  const boot = (env) => {
    const child = spawn(process.execPath, ['api/server.mjs'], {
      cwd: APP, env: { ...process.env, PORT: String(fakePort(1)), ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    return { child, log: () => log };
  };
  const exitCode = (p) => new Promise((r) => { p.child.once('exit', r); setTimeout(() => r('still running'), 30_000); });
  test('a migration the database rejects stops the boot with an error', async () => {
    // The database is there and answers; the first migration's foreign key then points
    // at a view, which Postgres refuses.
    const name = await freshDb('lc_broken', 'CREATE SCHEMA iam; CREATE VIEW iam.tenant AS SELECT gen_random_uuid() AS id;');
    const p = boot({ PGDATABASE: name });
    const code = await exitCode(p);
    if (code === 'still running') p.child.kill();
    assert.equal(code, 1, p.log().slice(-2000));
    assert.match(p.log(), /migrations failed; not starting/);
    assert.match(p.log(), /not a table/, 'it was the migration that failed, not the connection');
    assert.equal(p.log().includes('listening'), false, 'it never took a request');
  });
  test('a database that cannot be reached stops the boot too', async () => {
    const p = boot({ PGDATABASE: 'farm_lifecycle_missing_test' });
    const code = await exitCode(p);
    if (code === 'still running') p.child.kill();
    assert.equal(code, 1, p.log().slice(-2000));
  });
  test('MIGRATE_ON_BOOT=0 starts without them; readiness is 503 because they are missing, with the database up', async () => {
    const name = await freshDb('lc_empty');
    const p = boot({ MIGRATE_ON_BOOT: '0', PGDATABASE: name });
    try {
      let r = null;
      for (let i = 0; i < 80 && !r; i++) {
        try { r = await fetch(`http://127.0.0.1:${fakePort(1)}/readyz`); } catch { await sleep(250); }
      }
      assert.ok(r, p.log().slice(-2000));
      assert.equal(r.status, 503);
      assert.deepEqual(await r.json(), { ok: false });
      const d = await fetch(`http://127.0.0.1:${fakePort(1)}/api/v1/readyz`, { headers: { 'x-health-token': TOKEN } });
      const { detail } = await d.json();
      assert.equal(d.status, 503);
      assert.equal(detail.db, 'up', 'not ready because of the migrations, not the database');
      assert.equal(detail.migrations.applied, 0);
      assert.ok(detail.migrations.expected > 0 && detail.migrations.missing.length > 0);
      assert.equal((await fetch(`http://127.0.0.1:${fakePort(1)}/healthz`)).status, 200, 'alive, only not ready');
    } finally {
      p.child.kill();
      await new Promise((r) => { p.child.once('exit', r); setTimeout(r, 5000); });
    }
  });
});

describe('database connections', () => {
  test('a connection that breaks while checked out, or while idle, does not crash the process', async () => {
    // A process of its own (an unhandled 'error' event would end it): it holds one client,
    // leaves one idle, and says which backends they are; both are then terminated, as a
    // database restart does (57P01).
    const code = `
      const { pool } = await import(process.env.POOL_URL);
      const held = await pool.connect(); const idle = await pool.connect();
      const pid = async (c) => (await c.query('SELECT pg_backend_pid() AS p')).rows[0].p;
      const pids = [await pid(held), await pid(idle)];
      idle.release();
      console.log('PIDS ' + JSON.stringify(pids));
      await new Promise((r) => setTimeout(r, 1500));
      const after = await held.query('SELECT 1').then(() => 'answered', () => 'rejected');
      held.release(true);
      const fresh = await pool.query('SELECT 1 AS one').then((r) => r.rows[0].one, () => 'failed');
      console.log('ALIVE ' + after + ' ' + fresh);
      await pool.end(); process.exit(0);`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      cwd: APP, env: { ...process.env, POOL_URL: pathToFileURL(join(APP, 'api/v1/db/pool.mjs')).href }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
    for (let i = 0; i < 100 && !/PIDS (\[.*\])/.test(out); i++) await sleep(100);
    const pids = JSON.parse(/PIDS (\[.*\])/.exec(out)?.[1] ?? 'null');
    assert.ok(pids, out);
    await db.query('SELECT pg_terminate_backend(p) FROM unnest($1::int[]) AS p', [pids]);
    const exit = await new Promise((r) => { child.once('exit', r); setTimeout(() => r('still running'), 15_000); });
    assert.equal(exit, 0, out);
    assert.match(out, /ALIVE rejected 1/, 'the query on the broken client failed; the pool still serves');
    assert.match(out, /connection lost while in use/);
  });
});

// Last: shutdown stops this test process's registry for good.
describe('shutdown', () => {
  test('a scan under way is closed as interrupted, its credits go back, and its reader is stopped; nothing new starts', async () => {
    const caps = ['scan.optical', 'crop-health'];
    await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [caps]);
    for (const c of caps) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [c]);
    const { startScan } = await import('../../api/v1/farm/scans/engine.mjs');
    const { settle } = await import('../../api/v1/billing/credits.mjs');
    const { shutdown } = await import('../../api/v1/ops/lifecycle.mjs');
    const req = { tenant: { id: demo.tenant } };

    // A second farm, whose run is the one reading when the stop comes, and whose
    // credits it has (as far as the stop can tell) already settled with a charge.
    const { rows: [f2] } = await db.query(
      `INSERT INTO farm.farm_profile (tenant_id, name, timezone, status) VALUES ($1, 'Lifecycle second farm', 'America/Chicago', 'active') RETURNING id`, [demo.tenant]);
    await db.query(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom)
      SELECT tenant_id, $2, 'Lifecycle zone', type, geom FROM farm.zone WHERE farm_id = $1 LIMIT 1`, [farm, f2.id]);

    const charged = await startScan(req, 'scan.optical', f2.id);
    assert.equal(charged.state, 'started', JSON.stringify(charged));
    const started = await startScan(req, 'scan.optical', farm);   // waits in line behind it
    assert.equal(started.state, 'started', JSON.stringify(started));
    for (let i = 0; i < 80 && !existsSync(MARK); i++) await sleep(100);
    const pid = Number(readFileSync(MARK, 'utf8'));
    assert.ok(pid > 0, 'the reader started');
    const holdOf = async (runId) => (await db.query('SELECT id, status, used FROM billing.credit_hold WHERE ref = $1', [`scan:${runId}`])).rows[0];
    assert.ok(await settle(req, (await holdOf(charged.runId)).id, 1), 'the reading run settles its charge');
    const scanRow = async (runId) => (await db.query('SELECT status, error FROM farm.scan WHERE id = $1', [runId])).rows[0];
    assert.equal((await scanRow(started.runId)).status, 'running');

    const out = await shutdown({ graceMs: 5_000 });
    assert.deepEqual(out.waiting, []);
    for (const s of [charged, started]) {
      const ended = await Promise.race([s.done.then(() => 'ended', () => 'ended'), sleep(5_000).then(() => 'still reading')]);
      assert.equal(ended, 'ended', 'the reader was stopped');
    }
    // The run waiting in line: interrupted, nothing charged.
    assert.deepEqual(await scanRow(started.runId), { status: 'failed', error: 'interrupted' });
    const h = await holdOf(started.runId);
    assert.deepEqual([h.status, h.used], ['settled', 0]);
    // The run that had settled a charge is not called 'interrupted' (the screen would
    // say nothing was charged); it records its own end, and its charge stands.
    const c = await scanRow(charged.runId);
    assert.equal(c.status, 'failed');
    assert.notEqual(c.error, 'interrupted');
    assert.equal((await holdOf(charged.runId)).used, 1);
    assert.throws(() => process.kill(pid, 0), 'the reader process is gone');

    // Once stopping, nothing new is claimed: no row, no hold.
    assert.deepEqual(await startScan(req, 'scan.optical', farm), { state: 'not_available', reason: 'stopping' });
    const { rows: [open] } = await db.query(`SELECT count(*)::int AS n FROM farm.scan WHERE farm_id = ANY($1) AND status = 'running'`, [[farm, f2.id]]);
    assert.equal(open.n, 0, 'both farms are free to scan again');
    const { rows: [held] } = await db.query(`SELECT count(*)::int AS n FROM billing.credit_hold WHERE tenant_id = $1 AND status = 'held'`, [demo.tenant]);
    assert.equal(held.n, 0, 'no credits are left set aside');
  });
});
