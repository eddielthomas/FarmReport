// Demo data stays out of real databases (docs/core/demo-data.md).
//
// The harness makes a development database, which keeps its demo customers and logins.
// A second database, made with NODE_ENV=production, must get no demo customers, no demo
// people and no pilot codes, and must not get them later either.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const { runMigrations } = await import('../../api/v1/db/migrate.mjs');

const DB = {
  host: process.env.TEST_PGHOST ?? '127.0.0.1',
  port: Number(process.env.TEST_PGPORT ?? 5444),
  user: process.env.TEST_PGUSER ?? 'farm',
  password: process.env.TEST_PGPASSWORD ?? 'farm',
};
const PROD = (process.env.TEST_PGDATABASE ?? 'farm_test').replace(/_test$/, '_nodemo_test');
assert.match(PROD, /_nodemo_test$/);

const admin = async (sql) => {
  const c = new pg.Client({ ...DB, database: 'postgres' });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
};

// Migrate with NODE_ENV set as given, the way the API does when it starts.
const migrateAs = async (pool, nodeEnv) => {
  const was = process.env.NODE_ENV;
  process.env.NODE_ENV = nodeEnv;
  const lines = [];
  try { await runMigrations(pool, { log: (...a) => lines.push(a.join(' ')) }); } finally { process.env.NODE_ENV = was; }
  return lines;
};

const COUNTS = `SELECT
  (SELECT count(*) FROM iam.tenant)::int                AS tenants,
  (SELECT count(*) FROM iam.user_profile)::int          AS people,
  (SELECT count(*) FROM iam.user_profile WHERE 'platform:admin' = ANY(roles))::int AS platform_admins,
  (SELECT count(*) FROM iam.access_code)::int           AS access_codes,
  (SELECT count(*) FROM iam.org)::int                   AS orgs,
  (SELECT count(*) FROM iam.org_user_role)::int         AS org_roles,
  (SELECT count(*) FROM farm.sourcing_region)::int      AS regions,
  (SELECT count(*) FROM farm.supplier)::int             AS suppliers,
  (SELECT count(*) FROM farm.farm_profile)::int         AS farms,
  (SELECT count(*) FROM farm.zone)::int                 AS zones,
  (SELECT count(*) FROM sales.lead)::int                AS leads,
  (SELECT count(*) FROM sales.product)::int             AS products,
  (SELECT count(*) FROM ops.case)::int                  AS cases,
  (SELECT count(*) FROM crm.project)::int               AS projects`;
const NONE = {
  tenants: 0, people: 0, platform_admins: 0, access_codes: 0, orgs: 0, org_roles: 0, regions: 0,
  suppliers: 0, farms: 0, zones: 0, leads: 0, products: 0, cases: 0, projects: 0,
};
const DEMO_FILES = [
  '099_seed_demo.sql', '100_demo_accounts.sql', '148_access_code_seed.sql', '149_access_code_stardate.sql',
  '299_farm_seed_demo.sql', '300_farm_demo_accounts.sql', '301_farm_demo_tenants.sql',
];

let prod;
let firstRun = [];
before(async () => {
  await start();
  await admin(`DROP DATABASE IF EXISTS ${PROD} WITH (FORCE)`);
  await admin(`CREATE DATABASE ${PROD}`);
  prod = new pg.Pool({ ...DB, database: PROD, max: 2 });
  await prod.query('CREATE EXTENSION IF NOT EXISTS postgis; CREATE EXTENSION IF NOT EXISTS pgcrypto;');
  firstRun = await migrateAs(prod, 'production');
});
after(async () => {
  await prod?.end();
  await admin(`DROP DATABASE IF EXISTS ${PROD} WITH (FORCE)`).catch(() => {});
  await stop();
});

describe('a new database outside development', () => {
  test('gets no demo customers, people, platform admins or pilot codes', async () => {
    const { rows: [c] } = await prod.query(COUNTS);
    assert.deepEqual(c, NONE);
  });

  test('still gets everything else: the catalogue and plans are there', async () => {
    const { rows: [c] } = await prod.query(`SELECT (SELECT count(*) FROM platform.capability)::int AS caps,
                                                   (SELECT count(*) FROM platform.plan_version)::int AS plans`);
    assert.ok(c.caps > 0 && c.plans > 0, JSON.stringify(c));
  });

  test('says, for each demo migration, that it was left out of this database', () => {
    for (const f of DEMO_FILES) {
      assert.ok(firstRun.some((l) => l.startsWith('skip demo data') && l.includes(f) && l.includes(PROD)), f);
    }
    assert.ok(!firstRun.some((l) => l.startsWith('seeding DEMO data')));
  });

  test('records the demo migrations as done, so a later start cannot add the rows', async () => {
    const { rows } = await prod.query('SELECT filename FROM public._migrations WHERE filename = ANY($1) ORDER BY 1', [DEMO_FILES]);
    assert.deepEqual(rows.map((r) => r.filename), DEMO_FILES);
    await migrateAs(prod, 'production');
    await migrateAs(prod, 'development');
    const { rows: [c] } = await prod.query(COUNTS);
    assert.deepEqual(c, NONE);
  });
});

describe('a development database (the test harness)', () => {
  test('keeps the demo customers, the demo farm and the old pilot codes, all revoked', async () => {
    const { rows } = await harness.db.query(`SELECT slug FROM iam.tenant ORDER BY slug`);
    for (const slug of ['acme-produce', 'acme-water', 'demo-buyer', 'demoville-a']) assert.ok(rows.some((r) => r.slug === slug), slug);
    const { rows: [c] } = await harness.db.query(`SELECT
      (SELECT count(*) FROM farm.farm_profile f JOIN iam.tenant t ON t.id = f.tenant_id WHERE t.slug = 'demo-buyer')::int AS farms,
      (SELECT count(*) FROM farm.zone z JOIN iam.tenant t ON t.id = z.tenant_id WHERE t.slug = 'demo-buyer')::int AS zones,
      (SELECT count(*) FROM iam.org WHERE slug = 'lone-star-water')::int AS orgs,
      (SELECT count(*) FROM iam.access_code)::int AS codes,
      (SELECT count(*) FROM iam.access_code WHERE revoked_at IS NULL)::int AS live_codes`);
    assert.deepEqual(c, { farms: 1, zones: 1, orgs: 1, codes: 4, live_codes: 0 });
  });

  test('keeps the demo logins: owner, manager, viewer and admin on both demo customers', async () => {
    for (const slug of ['demo-buyer', 'acme-produce']) {
      for (const persona of ['owner', 'manager', 'viewer', 'admin']) {
        const me = await login(persona, slug);
        const r = await me.get('/auth/session');
        assert.equal(r.status, 200, `${persona}@${slug}: ${r.text}`);
      }
    }
  });
});
