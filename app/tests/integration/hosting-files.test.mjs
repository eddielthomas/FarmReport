// The production database set-up, tried for real on the throwaway test server:
//   deploy/postgres/bootstrap.sql   (as the superuser, like the container's first start)
//   every migration                 (as farm_owner, which is not a superuser)
//   deploy/postgres/after-migrate.sql (as farm_owner, twice)
//   the API                         (as farm_api, which owns nothing)
// Roles are shared by the whole Postgres server, so this run uses its own role and database
// names (derived from the test database's) and removes them afterwards. It never touches
// the development database.
//
//   node scripts/dev/test.mjs tests/integration/hosting-files.test.mjs
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PORT, login } from './harness.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEPLOY = join(APP, '..', 'deploy', 'postgres');
const SERVER = {
  host: process.env.TEST_PGHOST ?? '127.0.0.1',
  port: Number(process.env.TEST_PGPORT ?? 5444),
  user: process.env.TEST_PGUSER ?? 'farm',
  password: process.env.TEST_PGPASSWORD ?? 'farm',
};
const NAME = process.env.TEST_PGDATABASE ?? 'farm_test';
if (!/_test$/.test(NAME)) throw new Error(`refusing to use database "${NAME}": the name must end in _test`);
if (SERVER.port === 5434) throw new Error('refusing to use port 5434: that is the RWR database');
const stem = NAME.replace(/_test$/, '');
const ROLE = { owner: `${stem}_owner_test`, api: `${stem}_api_test`, kc: `${stem}_hostkc_test` };
const PW = { owner: 'owner-pass-for-this-test', api: "api-pass-with-'quote", kc: 'kc-pass-for-this-test' };

// The production names, swapped for this run's. Database "farm" becomes the test database.
const rename = (sql) => sql
  .replace(/\bfarm_owner\b/g, ROLE.owner)
  .replace(/\bfarm_api\b/g, ROLE.api)
  .replace(/CREATE DATABASE keycloak\b/g, `CREATE DATABASE ${ROLE.kc}`)
  .replace(/DATABASE keycloak\b/g, `DATABASE ${ROLE.kc}`)
  .replace(/\bROLE keycloak\b/g, `ROLE ${ROLE.kc}`)
  .replace(/OWNER keycloak\b/g, `OWNER ${ROLE.kc}`)
  .replace(/\bDATABASE farm\b/g, `DATABASE ${NAME}`)
  .replace(/^\\connect farm$/m, `\\connect ${NAME}`);

// A psql script as psql would run it: \connect switches database, :'name' is a quoted
// variable, -- comments are dropped, and each statement runs on its own.
function psqlSteps(text, vars = {}, start = 'postgres') {
  const steps = []; let db = start; let buf = []; let inBody = false;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!inBody && t.startsWith('\\')) {
      const c = /^\\connect (\S+)$/.exec(t);
      if (c) db = c[1];
      else if (!/^\\set ON_ERROR_STOP on$/.test(t)) throw new Error(`unhandled psql command: ${t}`);
      continue;
    }
    if (!inBody && (t.startsWith('--') || !t)) continue;
    buf.push(line);
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) inBody = !inBody;
    if (!inBody && t.endsWith(';')) {
      const sql = buf.join('\n').replace(/:'([a-z_]+)'/g, (_, k) => {
        if (!Object.hasOwn(vars, k)) throw new Error(`no value for :'${k}'`);
        return `'${String(vars[k]).replace(/'/g, "''")}'`;
      });
      steps.push({ db, sql }); buf = [];
    }
  }
  assert.equal(buf.join('').trim(), '', 'unterminated statement');
  return steps;
}

async function runSteps(steps, login) {
  const conns = new Map();
  try {
    for (const s of steps) {
      if (!conns.has(s.db)) { const c = new pg.Client({ ...SERVER, ...login, database: s.db }); await c.connect(); conns.set(s.db, c); }
      await conns.get(s.db).query(s.sql);
    }
  } finally { for (const c of conns.values()) await c.end(); }
}

const asSuper = async (fn) => { const c = new pg.Client({ ...SERVER, database: 'postgres' }); await c.connect(); try { return await fn(c); } finally { await c.end(); } };
async function cleanUp() {
  await asSuper(async (c) => {
    for (const d of [NAME, ROLE.kc]) await c.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`);
    for (const r of [ROLE.api, ROLE.owner, ROLE.kc]) await c.query(`DROP ROLE IF EXISTS ${r}`);
  });
}

const OWNER = { user: ROLE.owner, password: PW.owner };
const API = { user: ROLE.api, password: PW.api };
const bootstrap = readFileSync(join(DEPLOY, 'bootstrap.sql'), 'utf8');
const afterMigrate = readFileSync(join(DEPLOY, 'after-migrate.sql'), 'utf8');
const [grantsPart] = afterMigrate.split('-- 2. No demo customers');
let owner; let api; let server; let log = ''; let demoCookie;
const DEMO = ['demoville-a', 'acme-water', 'demo-buyer', 'acme-produce'];

before(async () => {
  await cleanUp();
  const renamed = rename(bootstrap);
  assert.doesNotMatch(renamed.replace(/--.*$/gm, ''), /\bfarm\b|\bkeycloak\b/, 'a production name is left in the script');
  await runSteps(psqlSteps(renamed, { farm_owner_password: PW.owner, farm_api_password: PW.api, keycloak_password: PW.kc }), {});
  owner = new pg.Pool({ ...SERVER, ...OWNER, database: NAME, max: 2 });
  api = new pg.Pool({ ...SERVER, ...API, database: NAME, max: 2 });
});

after(async () => {
  if (server && server.exitCode === null) { server.kill(); await new Promise((r) => { server.once('exit', r); setTimeout(r, 5000); }); }
  await owner?.end(); await api?.end();
  await cleanUp();
});

describe('bootstrap', () => {
  test('the roles are what bootstrap.sql says', async () => {
    const { rows } = await asSuper((c) => c.query(
      `SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`,
      [[ROLE.owner, ROLE.api, ROLE.kc]]));
    const by = Object.fromEntries(rows.map((r) => [r.rolname, r]));
    assert.deepEqual({ ...by[ROLE.owner], rolname: 0 }, { rolname: 0, rolsuper: false, rolcreaterole: true, rolcreatedb: false, rolbypassrls: false, rolcanlogin: true });
    assert.deepEqual({ ...by[ROLE.api], rolname: 0 }, { rolname: 0, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: true, rolcanlogin: true });
    assert.deepEqual({ ...by[ROLE.kc], rolname: 0 }, { rolname: 0, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolcanlogin: true });
    const { rows: [d] } = await asSuper((c) => c.query('SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = $1', [NAME]));
    assert.equal(d.owner, ROLE.owner);
  });

  test('the database is closed to everyone else', async () => {
    const { rows: [r] } = await asSuper((c) => c.query(`SELECT has_database_privilege('public', $1, 'CONNECT') AS anyone, has_database_privilege($2, $1, 'CONNECT') AS kc`, [NAME, ROLE.kc]));
    assert.deepEqual(r, { anyone: false, kc: false });
  });
});

describe('migrations as farm_owner, not a superuser', () => {
  test('every migration applies', { timeout: 600_000 }, async () => {
    const { runMigrations } = await import('../../api/v1/db/migrate.mjs');
    await runMigrations(owner, { log: () => {} });
    const files = readdirSync(join(APP, 'api', 'v1', 'db', 'sql')).filter((f) => f.endsWith('.sql'));
    const { rows: [n] } = await owner.query('SELECT count(*)::int AS n FROM public._migrations');
    const only = process.env.FARM_FEATURES_ONLY;
    if (!only) assert.equal(n.n, files.length);
    else assert.ok(n.n > 100);
  });

  test('after-migrate grants run, and run again without complaint', async () => {
    await runSteps(psqlSteps(rename(grantsPart), {}, NAME), OWNER);
    await runSteps(psqlSteps(rename(grantsPart), {}, NAME), OWNER);
  });
});

describe('what farm_api may do', () => {
  test('read and write rows across customers (the workers need that)', async () => {
    const { rows: [t] } = await api.query(`SELECT count(*)::int AS n FROM iam.tenant WHERE slug = ANY($1)`, [DEMO]);
    assert.equal(t.n, DEMO.length);
    await api.query(`UPDATE platform.capability SET summary = summary WHERE false`);
    const { rows: [e] } = await api.query(`SELECT count(*)::int AS n FROM public._migrations`);
    assert.ok(e.n > 0);
  });

  test('never change the schema', async () => {
    for (const sql of ['CREATE TABLE farm.hosting_probe (id int)', 'DROP TABLE farm.farm_profile', 'ALTER TABLE farm.farm_profile ADD COLUMN probe int',
      'CREATE SCHEMA probe', 'TRUNCATE iam.audit_event', 'CREATE TABLE public.hosting_probe (id int)']) {
      await assert.rejects(api.query(sql), (err) => err.code === '42501', sql);
    }
  });

  test('a customer transaction as farm_app sees only that customer', async () => {
    const { rows: tenants } = await api.query(`SELECT t.id, count(f.id)::int AS farms FROM iam.tenant t JOIN farm.farm_profile f ON f.tenant_id = t.id GROUP BY t.id`);
    assert.ok(tenants.length >= 1);
    // First on a fresh connection: once a session has set rwr.tenant_id it reads '' afterwards.
    const fresh = await api.connect();
    try {
      await fresh.query('BEGIN');
      await fresh.query(`SELECT set_config('role', 'farm_app', true)`);
      const { rows: [none] } = await fresh.query('SELECT count(*)::int AS n FROM farm.farm_profile');
      await fresh.query('ROLLBACK');
      assert.equal(none.n, 0, 'no customer set means no rows');
    } finally { fresh.release(true); }
    const c = await api.connect();
    try {
      for (const t of tenants) {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('role', 'farm_app', true)`, [t.id]);
        const { rows: [r] } = await c.query('SELECT current_user AS who, count(*)::int AS n, count(*) FILTER (WHERE tenant_id <> $1)::int AS other FROM farm.farm_profile', [t.id]);
        await c.query('ROLLBACK');
        assert.deepEqual(r, { who: 'farm_app', n: t.farms, other: 0 });
      }
    } finally { c.release(true); }
  });
});

describe('the API logged in as farm_api', () => {
  before(async () => {
    const env = {
      ...process.env, PGHOST: SERVER.host, PGPORT: String(SERVER.port), PGUSER: ROLE.api, PGPASSWORD: PW.api, PGDATABASE: NAME,
      PORT: String(PORT), NODE_ENV: 'development', ALLOW_DEV_LOGIN: '1', RWR_VERTICAL: 'farm', REPORT_SCHEDULER_ENABLED: '0',
      EVENT_DISPATCH: '0', EMAIL_DRAIN_DISABLED: '1', ACCOUNT_ERASER: '0', SCAN_WORKER: '0', ALPHAGEO_AUTO_INGEST: '0', ASTERRA_AUTO_INGEST: '0',
      // Production migrates in a separate step as the owner login (docs/core/lifecycle.md).
      MIGRATE_ON_BOOT: '0',
    };
    server = spawn(process.execPath, ['api/server.mjs'], { cwd: APP, env, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
    for (let i = 0; i < 120; i++) {
      if (server.exitCode !== null) throw new Error(`API exited early:\n${log.slice(-3000)}`);
      try { if ((await fetch(`http://127.0.0.1:${PORT}/readyz`)).ok) return; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`API did not become ready:\n${log.slice(-3000)}`);
  });

  test('starts with migrations left to the owner, answers /readyz, and owns nothing', async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}/readyz`);
    assert.equal(r.status, 200);
    // MIGRATE_ON_BOOT=0: the API never tries to change the schema as farm_api.
    await new Promise((res) => setTimeout(res, 500));
    assert.doesNotMatch(log, /migrations failed|applying /);
    const { rows: [n] } = await owner.query(`SELECT count(*)::int AS n FROM pg_tables WHERE tableowner = $1`, [ROLE.api]);
    assert.equal(n.n, 0, 'farm_api owns nothing');
  });

  test('a customer reads and writes its own farms; another gets 404', async () => {
    const a = await login('ops', 'demo-buyer');
    const b = await login('ops', 'acme-produce');
    const { rows: [farmA] } = await api.query('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 LIMIT 1', [a.tenant]);
    assert.ok(farmA, 'the demo customer has a farm');
    assert.equal((await a.get(`/farm/farms/${farmA.id}`)).status, 200);
    // A browser signed in to the demo customer the way production signs people in: a session
    // row and its cookie (api/v1/middleware/session.mjs). Used again once demos are suspended.
    const token = randomBytes(32).toString('base64url');
    await api.query(`INSERT INTO iam.session (token_hash, user_id, tenant_id, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')`,
      [createHash('sha256').update(token).digest('hex'), a.id, a.tenant]);
    demoCookie = `rf.session=${encodeURIComponent(token)}`;
    assert.equal(await signedIn(demoCookie), true, 'the demo session works before after-migrate.sql');
    assert.equal((await b.get(`/farm/farms/${farmA.id}`)).status, 404);
    const d = 0.002; const lon = -93.1; const lat = 42.1;
    const made = await b.post('/farm/farms', { name: 'Hosting check farm', boundaries: { type: 'Polygon', coordinates: [[[lon, lat], [lon + d, lat], [lon + d, lat + d], [lon, lat + d], [lon, lat]]] } });
    assert.equal(made.status, 201, made.text);
    assert.equal((await a.get(`/farm/farms/${made.data.id}`)).status, 404);
  });
});

async function signedIn(cookie) {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/v1/auth/session`, { headers: { cookie } });
  assert.equal(r.status, 200);
  const body = await r.json();
  return (body.data ?? body).authenticated;
}

describe('no demo customers after migrating', () => {
  test('after-migrate.sql suspends them once, however often it runs', async () => {
    await runSteps(psqlSteps(rename(afterMigrate), {}, NAME), OWNER);
    await runSteps(psqlSteps(rename(afterMigrate), {}, NAME), OWNER);
    const { rows } = await owner.query(
      `SELECT t.slug, t.status,
              (SELECT count(*)::int FROM iam.tenant_suspension s WHERE s.tenant_id = t.id AND s.ended_at IS NULL) AS open,
              (SELECT count(*)::int FROM iam.user_profile u WHERE u.tenant_id = t.id AND u.status = 'active') AS active
         FROM iam.tenant t WHERE t.slug = ANY($1) ORDER BY t.slug`, [DEMO]);
    assert.deepEqual(rows, [...DEMO].sort().map((slug) => ({ slug, status: 'suspended', open: 1, active: 0 })));
  });

  test('other customers are left alone, and nothing is deleted', async () => {
    await owner.query(`INSERT INTO iam.tenant (slug, display_name) VALUES ('hosting-real-customer', 'A real customer') ON CONFLICT DO NOTHING`);
    await runSteps(psqlSteps(rename(afterMigrate), {}, NAME), OWNER);
    const { rows: [t] } = await owner.query(`SELECT status FROM iam.tenant WHERE slug = 'hosting-real-customer'`);
    assert.equal(t.status, 'active');
    const { rows: [f] } = await owner.query(`SELECT count(*)::int AS n FROM farm.farm_profile f JOIN iam.tenant t ON t.id = f.tenant_id WHERE t.slug = 'demo-buyer'`);
    assert.ok(f.n > 0);
  });

  test('a browser signed in to a demo customer is signed out by it', async () => {
    assert.ok(demoCookie, 'the API test made a demo session first');
    assert.equal(await signedIn(demoCookie), false);
    // And the production sign-in (api/v1/auth-oidc.mjs) finds no active person there to sign in as.
    const { rows: [n] } = await api.query(
      `SELECT count(*)::int AS n FROM iam.user_profile u JOIN iam.tenant t ON t.id = u.tenant_id AND t.status IN ('active', 'trial')
        WHERE u.status = 'active' AND t.slug = ANY($1)`, [DEMO]);
    assert.equal(n.n, 0);
  });

  test('the workers skip a suspended customer', async () => {
    // Every background worker picks farms through the same customer-status condition.
    const status = /t\.status IN \('active', 'trial'\)/;
    for (const f of ['scans/engine.mjs', 'kit.mjs', 'weather/weather.mjs', 'land/land.mjs', 'history.mjs', 'report-schedule.mjs']) {
      assert.match(readFileSync(join(APP, 'api', 'v1', 'farm', ...f.split('/')), 'utf8'), status, f);
    }
    // And that condition, on this database after after-migrate.sql, leaves no demo farm.
    const { rows: [r] } = await api.query(
      `SELECT count(*)::int AS demo, (SELECT count(*)::int FROM farm.farm_profile) AS farms
         FROM farm.farm_profile f JOIN iam.tenant t ON t.id = f.tenant_id AND t.status IN ('active', 'trial')
        WHERE t.slug = ANY($1)`, [DEMO]);
    assert.ok(r.farms > 0);
    assert.equal(r.demo, 0);
  });
});
