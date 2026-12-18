// Integration-test harness: a throwaway database and a real API process.
//
// Never touches the dev data. It creates `farm_test` next to the dev database, runs
// every migration into it, starts the API on a private port, and drops the database
// afterwards. It refuses to run against any port or name that is not the farm stack's.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DB = {
  host: process.env.TEST_PGHOST ?? '127.0.0.1',
  port: Number(process.env.TEST_PGPORT ?? 5444),
  user: process.env.TEST_PGUSER ?? 'farm',
  password: process.env.TEST_PGPASSWORD ?? 'farm',
};
const NAME = process.env.TEST_PGDATABASE ?? 'farm_test';
if (!/_test$/.test(NAME)) throw new Error(`refusing to use database "${NAME}": the name must end in _test`);
if (DB.port === 5434) throw new Error('refusing to use port 5434: that is the RWR database');

export const PORT = Number(process.env.TEST_API_PORT ?? 5199);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const ENV = {
  PGHOST: DB.host, PGPORT: String(DB.port), PGUSER: DB.user, PGPASSWORD: DB.password, PGDATABASE: NAME,
  PORT: String(PORT), NODE_ENV: 'development', ALLOW_DEV_LOGIN: '1', SKIP_ACCESS_GATE: '0',
  JWT_SECRET: 'integration-test-secret', RWR_VERTICAL: 'farm', REPORT_SCHEDULER_ENABLED: '0',
  ALPHAGEO_HARVEST_BASE: 'http://127.0.0.1:9/api/harvest', ALPHAGEO_HARVEST_TOKEN: 'none',
  ALPHAGEO_GATEWAY_ORIGIN: 'http://127.0.0.1:9', ALPHAGEO_AUTO_INGEST: '0', ASTERRA_AUTO_INGEST: '0',
  EVENT_DISPATCH: '0',   // tests hand events over themselves: dispatch() in platform/events.mjs
};
// In-process imports (scheduler, pool, token minting) must see the same settings.
Object.assign(process.env, ENV);

let child; let log = '';
export let db;

export async function start() {
  const admin = new pg.Client({ ...DB, database: 'postgres' });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${NAME}`);
  await admin.end();

  db = new pg.Pool({ ...DB, database: NAME, max: 4 });
  await db.query('CREATE EXTENSION IF NOT EXISTS postgis; CREATE EXTENSION IF NOT EXISTS pgcrypto;');
  const { runMigrations } = await import('../../api/v1/db/migrate.mjs');
  await runMigrations(db, { log: () => {} });

  child = spawn(process.execPath, ['api/server.mjs'], { cwd: APP, env: { ...process.env, ...ENV }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`API exited early:\n${log.slice(-3000)}`);
    try { if ((await fetch(`${ORIGIN}/readyz`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`API did not become ready:\n${log.slice(-3000)}`);
}

export async function stop() {
  if (child && child.exitCode === null) {
    child.kill();
    await new Promise((r) => { child.once('exit', r); setTimeout(r, 5000); });
  }
  const { pool } = await import('../../api/v1/db/pool.mjs');
  await pool.end().catch(() => {});
  await db?.end();
  const admin = new pg.Client({ ...DB, database: 'postgres' });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
  await admin.end();
}

export const serverLog = () => log;

// A port for a stand-in service. scripts/dev/test.mjs gives each run its own range.
export const fakePort = (k) => Number(process.env.TEST_PORT_BASE ?? 5600) + k;

export async function passToken() {
  const { mintPassToken } = await import('../../api/v1/middleware/accessGate.mjs');
  return mintPassToken({ codeId: null, tenantId: null });
}

// raw(): no credentials unless given. Paths starting /api are used as is.
export async function raw(method, path, { token, tenant, body, pass } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (tenant) headers['x-tenant-id'] = tenant;
  if (pass) headers['x-access-pass'] = pass;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(ORIGIN + (path.startsWith('/api') || path === '/healthz' ? path : `/api/v1${path}`), {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, json, data: json?.data, text };
}

// A signed-in caller. `persona` picks the demo role bundle (ops, buyer, grower, admin).
export async function login(persona, slug) {
  const pass = await passToken();
  const r = await raw('POST', '/auth/dev-login', { pass, body: { tenant_slug: slug, email: `${persona}@${slug}.demo` } });
  if (r.status !== 200) throw new Error(`login ${persona}@${slug} failed: ${r.status} ${r.text}`);
  const me = { token: r.data.token, tenant: r.data.user.tenant_id, id: r.data.user.id, pass };
  const call = (method) => (path, body) => raw(method, path, { ...me, body });
  return { ...me, get: call('GET'), post: call('POST'), put: call('PUT'), patch: call('PATCH'), del: call('DELETE') };
}

// One clear satellite pass, so a farm has something to report.
export const giveReading = (farmId) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
   SELECT z.tenant_id, z.farm_id, z.id, 'given', 'ndvi', 0.6, 'index', 'satellite', now() - interval '3 days' FROM farm.zone z WHERE z.farm_id = $1 LIMIT 1 ON CONFLICT DO NOTHING`, [farmId]);

export const square = (lon, lat, d = 0.002) => ({
  type: 'Polygon',
  coordinates: [[[lon, lat], [lon + d, lat], [lon + d, lat + d], [lon, lat + d], [lon, lat]]],
});
