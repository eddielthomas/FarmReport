// join-data through the API and the database (docs/core/join-data.md):
//   392 farm.gateway_ref keeps who owns a gateway AOI or job across restarts;
//   393 the report library's account-wide index;
//   dev sign-in refuses a suspended customer;
//   revenue at risk is null, not 0, until a figure exists;
//   making a removed person active again never widens what they see.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';

const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];

let admin; let owner; let rival;
before(async () => {
  await start();
  [admin, owner, rival] = await Promise.all([login('admin', 'demo-buyer'), login('owner', 'demo-buyer'), login('owner', 'acme-produce')]);
});
after(stop);

describe('392: gateway owners are kept in the database', () => {
  test('the table is there, under row security, for customer connections', async () => {
    const t = await one(`SELECT c.relrowsecurity AS rls FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                          WHERE n.nspname = 'farm' AND c.relname = 'gateway_ref'`);
    assert.deepEqual(t, { rls: true });
    assert.equal((await one(`SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'farm' AND tablename = 'gateway_ref' AND policyname = 'tenant_iso'`)).n, 1);
    assert.equal((await one(`SELECT has_table_privilege('farm_app', 'farm.gateway_ref', 'INSERT') AS ok`)).ok, true);
    assert.equal((await one(`SELECT filename FROM public._migrations WHERE filename = '392_gateway_ref.sql'`))?.filename, '392_gateway_ref.sql');
  });

  test('an owner recorded once is found from the database, by that customer only', async () => {
    const { remember, owns } = await import('../../api/v1/farm/gateway/owners.mjs');
    const mine = { tenant: { id: owner.tenant } };
    const theirs = { tenant: { id: rival.tenant } };
    assert.equal(await remember(mine, 'job', 'join-data-job-1'), true);
    assert.deepEqual(await all(`SELECT tenant_id, kind, ref, supplier_id FROM farm.gateway_ref WHERE ref = 'join-data-job-1'`),
      [{ tenant_id: owner.tenant, kind: 'job', ref: 'join-data-job-1', supplier_id: null }]);
    // Not in this process's memory: as after a restart.
    await db.query(`INSERT INTO farm.gateway_ref (tenant_id, kind, ref) VALUES ($1, 'aoi', 'join-data-aoi-2')`, [owner.tenant]);
    assert.equal(await owns(mine, 'aoi', 'join-data-aoi-2'), true);
    assert.equal(await owns(theirs, 'aoi', 'join-data-aoi-2'), false);
    assert.equal(await owns(theirs, 'job', 'join-data-job-1'), false);
    assert.equal(await owns(mine, 'job', 'join-data-nobody'), false);
  });

  test("a person limited to one supplier finds only that supplier's ids", async () => {
    const { owns } = await import('../../api/v1/farm/gateway/owners.mjs');
    const a = await one(`SELECT id FROM farm.supplier WHERE tenant_id = $1 ORDER BY name LIMIT 1`, [owner.tenant]);
    const b = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Join Data Other Co') RETURNING id`, [owner.tenant]);
    await db.query(`INSERT INTO farm.gateway_ref (tenant_id, kind, ref, supplier_id) VALUES ($1, 'job', 'join-data-job-3', $2)`, [owner.tenant, a.id]);
    assert.equal(await owns({ tenant: { id: owner.tenant, supplier_id: a.id } }, 'job', 'join-data-job-3'), true);
    assert.equal(await owns({ tenant: { id: owner.tenant, supplier_id: b.id } }, 'job', 'join-data-job-3'), false);
    assert.equal(await owns({ tenant: { id: owner.tenant } }, 'job', 'join-data-job-3'), true, 'the whole account sees it');
    // The database says the same (supplier_scope), whatever the query asks.
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const count = (supplier) => withTenantConn({ tenant: { id: owner.tenant, supplier_id: supplier } },
      (c) => c.query(`SELECT count(*)::int AS n FROM farm.gateway_ref WHERE ref = 'join-data-job-3'`)).then((r) => r.rows[0].n);
    assert.deepEqual([await count(a.id), await count(b.id)], [1, 0]);
    await assert.rejects(withTenantConn({ tenant: { id: owner.tenant, supplier_id: b.id } },
      (c) => c.query(`INSERT INTO farm.gateway_ref (tenant_id, kind, ref, supplier_id) VALUES ($1, 'job', 'join-data-job-4', $2)`, [owner.tenant, a.id])), /row-level security/);
  });

  test('row security keeps each customer to its own rows', async () => {
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const seen = await withTenantConn({ tenant: { id: rival.tenant } }, (c) => c.query(`SELECT count(*)::int AS n FROM farm.gateway_ref`));
    assert.equal(seen.rows[0].n, 0);
    await assert.rejects(withTenantConn({ tenant: { id: rival.tenant } },
      (c) => c.query(`INSERT INTO farm.gateway_ref (tenant_id, kind, ref) VALUES ($1, 'job', 'join-data-forged')`, [owner.tenant])), /row-level security/);
  });
});

test('393: the report library has its account-wide index', async () => {
  const ix = await one(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'farm' AND indexname = 'farm_report_tenant_created_idx'`);
  assert.match(ix.indexdef, /ON farm\.report USING btree \(tenant_id, created_at DESC, id DESC\)/);
});

describe('dev sign-in', () => {
  const devLogin = async (slug) => raw('POST', '/auth/dev-login', { pass: await passToken(), body: { tenant_slug: slug, email: `owner@${slug}.demo` } });
  test('refuses a suspended customer and adds nobody to it', async () => {
    const { id } = await one(`INSERT INTO iam.tenant (slug, display_name, status) VALUES ('join-suspended', 'Suspended Farms', 'suspended') RETURNING id`);
    const r = await devLogin('join-suspended');
    assert.deepEqual([r.status, r.json?.error], [403, 'account_not_active'], r.text);
    assert.equal(r.data?.token, undefined);
    assert.equal((await one('SELECT count(*)::int AS n FROM iam.user_profile WHERE tenant_id = $1', [id])).n, 0);
  });
  test('still signs in to an active or trial customer', async () => {
    await db.query(`INSERT INTO iam.tenant (slug, display_name, status) VALUES ('join-trial', 'Trial Farms', 'trial')`);
    assert.equal((await devLogin('join-trial')).status, 200);
    await db.query(`UPDATE iam.tenant SET status = 'active' WHERE slug = 'join-suspended'`);
    assert.equal((await devLogin('join-suspended')).status, 200);
  });
});

describe('revenue at risk', () => {
  before(async () => {
    await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = 'buyer-portfolio'`);
    await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'buyer-portfolio' FROM platform.plan_version ON CONFLICT DO NOTHING`);
  });
  const read = async () => {
    const [r, s, g] = await Promise.all(['/farm/portfolio/rollup', '/farm/portfolio/suppliers', '/farm/portfolio/regions'].map((p) => owner.get(p)));
    for (const x of [r, s, g]) assert.equal(x.status, 200, x.text);
    return { rollup: r.data, suppliers: s.data, regions: g.data };
  };
  test('is null everywhere while nothing has been calculated, never 0', async () => {
    assert.equal((await one(`SELECT count(*)::int AS n FROM farm.yield_at_risk WHERE tenant_id = $1`, [owner.tenant])).n, 0);
    const { rollup, suppliers, regions } = await read();
    assert.equal(rollup.revenue_at_risk_usd, null);
    assert.ok(suppliers.length > 0 && regions.length > 0);
    for (const row of [...suppliers, ...regions]) assert.equal(row.revenue_at_risk_usd, null, JSON.stringify(row));
    assert.equal(Number(rollup.revenue_farms_known), 0);
  });
  const figure = (farmId, usd, day = '2026-12-01', crop = 'all') => db.query(
    `INSERT INTO farm.yield_at_risk (tenant_id, subject_type, subject_id, bucket_date, crop, revenue_at_risk_usd) VALUES ($1, 'farm', $2, $3, $4, $5)`,
    [owner.tenant, farmId, day, crop, usd]);
  const num = (v) => (v === null ? null : Number(v));
  test('a total is shown only when every farm behind it has a figure, never a partial sum', async () => {
    const s = await one(`SELECT s.id, s.sourcing_region_id AS region FROM farm.supplier s
                          WHERE s.tenant_id = $1 AND s.sourcing_region_id IS NOT NULL AND EXISTS (SELECT 1 FROM farm.farm_profile f WHERE f.supplier_id = s.id)
                          ORDER BY s.name LIMIT 1`, [owner.tenant]);
    assert.ok(s, 'a demo supplier with a farm, in a region');
    const { id: extra } = await one(`INSERT INTO farm.farm_profile (tenant_id, supplier_id, name) VALUES ($1, $2, 'Join Data Second Farm') RETURNING id`, [owner.tenant, s.id]);
    try {
      const farms = (await all(`SELECT id FROM farm.farm_profile WHERE supplier_id = $1 ORDER BY id`, [s.id])).map((f) => f.id);
      assert.ok(farms.length >= 2);
      await figure(farms[0], 10);
      let { rollup, suppliers, regions } = await read();
      let mine = suppliers.find((x) => x.supplier_id === s.id);
      assert.equal(String(mine.farm_count), String(farms.length));
      assert.deepEqual([mine.revenue_at_risk_usd, Number(mine.revenue_farms_known)], [null, 1], '1 of 2 farms is not the total');
      assert.deepEqual([rollup.revenue_at_risk_usd, Number(rollup.revenue_farms_known)], [null, 1]);
      assert.equal(regions.find((g) => g.sourcing_region_id === s.region).revenue_at_risk_usd, null);
      for (const f of farms.slice(1)) await figure(f, 5);
      ({ rollup, suppliers, regions } = await read());
      mine = suppliers.find((x) => x.supplier_id === s.id);
      assert.deepEqual([num(mine.revenue_at_risk_usd), Number(mine.revenue_farms_known)], [10 + 5 * (farms.length - 1), farms.length]);
      for (const x of suppliers.filter((x) => x.supplier_id !== s.id)) assert.equal(x.revenue_at_risk_usd, null, x.supplier_name);
      // The region and the buyer: a figure only if every farm in them has one.
      const regionUnknown = (await one(`SELECT count(*)::int AS n FROM farm.farm_profile f JOIN farm.supplier x ON x.id = f.supplier_id
                                          WHERE x.sourcing_region_id = $1 AND f.id <> ALL($2::uuid[])`, [s.region, farms])).n;
      assert.equal(num(regions.find((g) => g.sourcing_region_id === s.region).revenue_at_risk_usd), regionUnknown ? null : 10 + 5 * (farms.length - 1));
      const buyerUnknown = (await one(`SELECT count(*)::int AS n FROM farm.farm_profile f WHERE f.tenant_id = $1 AND f.supplier_id IS NOT NULL AND f.id <> ALL($2::uuid[])`, [owner.tenant, farms])).n;
      assert.equal(num(rollup.revenue_at_risk_usd), buyerUnknown ? null : 10 + 5 * (farms.length - 1));
    } finally {
      await db.query(`DELETE FROM farm.yield_at_risk WHERE tenant_id = $1`, [owner.tenant]);
      await db.query(`DELETE FROM farm.farm_profile WHERE id = $1`, [extra]);
    }
  });
  test("each farm counts its latest figure once, not every month stored; a real 0 is 0", async () => {
    const farms = (await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND supplier_id IS NOT NULL`, [owner.tenant])).map((f) => f.id);
    try {
      for (const f of farms) await figure(f, 0);
      let { rollup } = await read();
      assert.deepEqual([num(rollup.revenue_at_risk_usd), Number(rollup.revenue_farms_known)], [0, farms.length], 'calculated and nothing at risk is 0');
      // Older months do not add up: November's 100 is replaced by December's 0.
      await figure(farms[0], 100, '2026-11-01');
      ({ rollup } = await read());
      assert.equal(num(rollup.revenue_at_risk_usd), 0);
      // Crops on the same latest date add up.
      await figure(farms[0], 7, '2026-12-01', 'maize');
      ({ rollup } = await read());
      assert.equal(num(rollup.revenue_at_risk_usd), 7);
      // Another customer's figures are not ours, and do not make theirs known.
      const r = await rival.get('/farm/portfolio/rollup');
      assert.equal(r.status, 200, r.text);
      assert.equal(r.data.revenue_at_risk_usd, null);
      assert.equal(Number(r.data.revenue_farms_known), 0);
    } finally {
      await db.query(`DELETE FROM farm.yield_at_risk WHERE tenant_id = $1`, [owner.tenant]);
    }
  });
});

describe('making a removed person active again', () => {
  let person; let supplier;
  before(async () => {
    ({ id: supplier } = await one(`SELECT id FROM farm.supplier WHERE tenant_id = $1 ORDER BY name LIMIT 1`, [owner.tenant]));
    ({ id: person } = await one(`INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, status, supplier_id)
      VALUES ($1, 'join-removed@demo-buyer.demo', 'Removed', '{farm:view}', 'inactive', $2) RETURNING id`, [owner.tenant, supplier]));
  });
  const row = () => one('SELECT status, roles, clearance, supplier_id FROM iam.user_profile WHERE id = $1', [person]);

  test('roles or clearance cannot change while they are out, alone or with reactivating', async () => {
    const was = await row();
    for (const body of [{ status: 'active', roles: ['farm:view', 'farm:onboard'] }, { roles: ['farm:view', 'farm:onboard'] },
      { clearance: 'secret' }, { status: 'active', clearance: 'secret' }]) {
      const r = await admin.put(`/iam/users/${person}`, body);
      assert.deepEqual([r.status, r.json?.error], [409, 'not_active_reactivate_first'], JSON.stringify(body));
    }
    assert.deepEqual(await row(), was);
  });
  test('a status other than active or inactive is refused', async () => {
    for (const status of ['Active', 'active ', 'whatever', 1, null]) {
      const r = await admin.put(`/iam/users/${person}`, { status });
      assert.deepEqual([r.status, r.json?.error], [400, 'invalid_status'], JSON.stringify(status));
    }
    assert.equal((await row()).status, 'inactive');
  });
  // Regression guard: a later change to this handler must not reset the limit.
  test('reactivating brings back exactly what they had: same limit, same roles', async () => {
    const r = await admin.put(`/iam/users/${person}`, { status: 'active' });
    assert.equal(r.status, 200, r.text);
    const now = await row();
    assert.deepEqual([now.status, now.roles, now.supplier_id], ['active', ['farm:view'], supplier]);
  });
  test('once active, staff may change them as before', async () => {
    const r = await admin.put(`/iam/users/${person}`, { roles: ['farm:view', 'farm:onboard'] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual((await row()).supplier_id, supplier, 'the limit is untouched');
  });
  test('only staff, and an unknown person is 404', async () => {
    assert.equal((await owner.put(`/iam/users/${person}`, { status: 'active' })).status, 403);
    assert.equal((await admin.put('/iam/users/00000000-0000-4000-8000-000000000000', { roles: ['farm:view'] })).status, 404);
    assert.equal((await admin.put('/iam/users/00000000-0000-4000-8000-000000000000', { status: 'active' })).status, 404);
  });
});
