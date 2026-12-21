// People limited to one supplier's farms (380_supplier_scope.sql, docs/core/suppliers.md).
// In the demo buyer: S1 owns the demo farm, S2 owns a second one. `limited` (a manager)
// and `looker` (a viewer) see only S1. The owner and an ordinary manager see both.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Nothing here may reach an outside service.
Object.assign(process.env, {
  NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/', USDM_BASE_URL: 'http://127.0.0.1:9',
  NOAA_MAPS_BASE_URL: 'http://127.0.0.1:9', NASA_POWER_BASE_URL: 'http://127.0.0.1:9', PYTHON_BIN: process.execPath, LAND_READER_SCRIPT: 'missing.mjs', CROP_READER_SCRIPT: 'missing.mjs',
  // The assistant is set up, but its model address goes nowhere; two questions a day.
  ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ASSISTANT_DAILY_QUESTIONS: '2',
});
const harness = await import('./harness.mjs');
const { start, stop, login, square, giveReading } = harness;
const { startFakeStripe } = await import('../fixtures/fake-stripe.mjs');
const { approvePlan } = await import('../fixtures/stripe-plans.mjs');
let stripe;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await db.query(sql, p)).rows[0];

let owner; let manager; let limited; let looker; let rival;
let tenant; let s1; let s2; let r1; let r2; let f1; let f2; let z1; let z2; let a1; let a2; let rep1; let rep2; let repWhole; let sh2; let sch2;

// As the database sees a customer request: the role, the customer and the supplier.
async function asApp(supplier, fn) {
  const c = await harness.db.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('app.tenant_id', $1, true), set_config('rwr.supplier_id', $2, true), set_config('role', 'farm_app', true)`, [tenant, supplier ?? '']);
    return await fn(c);
  } finally { await c.query('ROLLBACK'); c.release(); }
}

before(async () => {
  // Approving a plan asks Stripe whether its prices match (docs/core/pay-sell.md).
  stripe = await startFakeStripe(harness.fakePort(1));
  Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_API_BASE: `http://127.0.0.1:${harness.fakePort(1)}` });
  await start();
  // Everything built, switched on and in every plan, in this test database only.
  const ids = (await all('SELECT id FROM platform.capability WHERE built')).map((r) => r.id);
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [ids]);
  for (const id of ids) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  [owner, manager, limited, looker, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'),
    login('manager-s1', 'demo-buyer'), login('viewer-s1', 'demo-buyer'), login('owner', 'acme-produce')]);
  tenant = owner.tenant;
  ({ id: r1 } = await one(`INSERT INTO farm.sourcing_region (tenant_id, name) VALUES ($1, 'Region one') RETURNING id`, [tenant]));
  ({ id: r2 } = await one(`INSERT INTO farm.sourcing_region (tenant_id, name) VALUES ($1, 'Region two') RETURNING id`, [tenant]));
  ({ id: s1 } = await one(`INSERT INTO farm.supplier (tenant_id, name, sourcing_region_id) VALUES ($1, 'Supplier one', $2) RETURNING id`, [tenant, r1]));
  ({ id: s2 } = await one(`INSERT INTO farm.supplier (tenant_id, name, sourcing_region_id) VALUES ($1, 'Supplier two', $2) RETURNING id`, [tenant, r2]));
  [{ id: f1 }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [tenant]);
  await db.query('UPDATE farm.farm_profile SET supplier_id = $2 WHERE id = $1', [f1, s1]);
  [{ id: z1 }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [f1]);
  const made = await owner.post('/farm/farms', { name: 'Second farm', supplier_id: s2, boundaries: square(-93.4, 42.2) });
  assert.equal(made.status, 201, made.text);
  f2 = made.data.id;
  const zone = await owner.post(`/farm/farms/${f2}/zones`, { name: 'Second zone', type: 'crop', geom: square(-93.4, 42.2) });
  assert.equal(zone.status, 201, zone.text);
  z2 = zone.data.id;
  await giveReading(f1); await giveReading(f2);
  for (const who of [limited, looker]) await db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [who.id, s1]);
  ({ id: a1 } = await one(`INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title) VALUES ($1,$2,$3,'high','greenness-drop','One') RETURNING id`, [tenant, f1, z1]));
  ({ id: a2 } = await one(`INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title) VALUES ($1,$2,$3,'high','greenness-drop','Two') RETURNING id`, [tenant, f2, z2]));
  const body = JSON.stringify({ version: 2, kind: 'field' });
  ({ id: rep1 } = await one(`INSERT INTO farm.report (tenant_id, farm_id, title, sections) VALUES ($1,$2,'One',$3) RETURNING id`, [tenant, f1, body]));
  ({ id: rep2 } = await one(`INSERT INTO farm.report (tenant_id, farm_id, title, sections) VALUES ($1,$2,'Two',$3) RETURNING id`, [tenant, f2, body]));
  ({ id: repWhole } = await one(`INSERT INTO farm.report (tenant_id, farm_id, title, sections, whole_account) VALUES ($1,NULL,'Everyone',$2,true) RETURNING id`, [tenant, body]));
  ({ id: sh2 } = await one(`INSERT INTO farm.report_share (tenant_id, report_id, token_hash, expires_at) VALUES ($1,$2,'h2', now() + interval '9 days') RETURNING id`, [tenant, rep2]));
  ({ id: sch2 } = await one(`INSERT INTO farm.report_schedule (tenant_id, farm_id, report_type, cadence, recipients, next_run_at) VALUES ($1,$2,'field','weekly','{}', now() + interval '9 days') RETURNING id`, [tenant, f2]));
});
after(async () => { await stop(); await stripe?.close(); });

const ids = (r) => { assert.equal(r.status, 200, r.text); return r.data.map((x) => x.id); };

describe('the database itself', () => {
  test('every farm table that holds a farm has row security and the supplier policy', async () => {
    const missing = await all(`
      SELECT c.relname, c.relrowsecurity, EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'supplier_scope') AS scoped
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'farm'
       WHERE c.relkind = 'r' AND (EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname IN ('farm_id', 'supplier_id', 'report_id') AND NOT a.attisdropped)
             OR c.relname IN ('farm_profile', 'supplier', 'sourcing_region', 'region_outlook', 'risk_score', 'yield_at_risk'))`);
    const bad = missing.filter((t) => !t.relrowsecurity || !t.scoped).map((t) => t.relname);
    assert.deepEqual(bad, [], `not limited to a supplier: ${bad.join(', ')}`);
  });

  test('a limited connection sees no row of the other supplier in any table', async () => {
    const tables = (await all(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'farm'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'farm_id' WHERE c.relkind = 'r'`)).map((r) => r.relname);
    assert.ok(tables.length > 20, tables.join());
    await asApp(s1, async (c) => {
      for (const t of tables) {
        const { rows: [n] } = await c.query(`SELECT count(*)::int AS n FROM farm.${t} WHERE farm_id = $1`, [f2]);
        assert.equal(n.n, 0, t);
      }
      assert.deepEqual((await c.query('SELECT id FROM farm.farm_profile')).rows.map((r) => r.id), [f1]);
      assert.deepEqual((await c.query('SELECT id FROM farm.supplier')).rows.map((r) => r.id), [s1]);
      assert.deepEqual((await c.query('SELECT id FROM farm.sourcing_region')).rows.map((r) => r.id), [r1]);
      assert.equal((await c.query('SELECT 1 FROM farm.report WHERE id = ANY($1)', [[rep2, repWhole]])).rows.length, 0);
      assert.equal((await c.query('SELECT 1 FROM farm.report_share WHERE id = $1', [sh2])).rows.length, 0);
      assert.equal((await c.query('SELECT 1 FROM farm.report_schedule WHERE id = $1', [sch2])).rows.length, 0);
    });
  });

  test('a limited connection cannot write into the other supplier', async () => {
    await assert.rejects(asApp(s1, (c) => c.query(`INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title) VALUES ($1,$2,'high','x','x')`, [tenant, f2])), /row-level security/);
    await assert.rejects(asApp(s1, (c) => c.query(`INSERT INTO farm.farm_profile (tenant_id, name, supplier_id) VALUES ($1,'x',$2)`, [tenant, s2])), /row-level security/);
    await assert.rejects(asApp(s1, (c) => c.query('UPDATE farm.farm_profile SET supplier_id = $2 WHERE id = $1', [f1, s2])), /row-level security/);
    await assert.rejects(asApp(s1, (c) => c.query(`INSERT INTO farm.report (tenant_id, title, whole_account) VALUES ($1,'x',true)`, [tenant])), /row-level security/);
    assert.equal((await asApp(s1, (c) => c.query('DELETE FROM farm.zone WHERE farm_id = $1', [f2]))).rowCount, 0);
  });

  test('credits set aside for the other supplier\'s farm are hidden too', async () => {
    assert.ok(await one(`SELECT 1 AS x FROM pg_policy WHERE polrelid = 'billing.credit_hold'::regclass AND polname = 'supplier_scope'`));
    const { id } = await one(`INSERT INTO billing.credit_hold (tenant_id, capability_id, farm_id, ref, charged, held) VALUES ($1, 'report.field', $2, $3, false, 0) RETURNING id`, [tenant, f2, `test:${randomUUID()}`]);
    try {
      assert.equal((await asApp(s1, (c) => c.query('SELECT 1 FROM billing.credit_hold WHERE id = $1', [id]))).rows.length, 0);
      assert.equal((await asApp(null, (c) => c.query('SELECT 1 FROM billing.credit_hold WHERE id = $1', [id]))).rows.length, 1);
      await assert.rejects(asApp(s1, (c) => c.query(`INSERT INTO billing.credit_hold (tenant_id, capability_id, farm_id, ref, charged, held) VALUES ($1, 'report.field', $2, 'x', false, 0)`, [tenant, f2])), /row-level security/);
      assert.equal((await asApp(s1, (c) => c.query(`INSERT INTO billing.credit_hold (tenant_id, capability_id, farm_id, ref, charged, held) VALUES ($1, 'report.field', NULL, 'y', false, 0)`, [tenant]))).rowCount, 1);
    } finally { await db.query('DELETE FROM billing.credit_hold WHERE id = $1', [id]); }
  });

  test('without a supplier nothing is hidden', async () => {
    await asApp(null, async (c) => {
      const farms = (await c.query('SELECT id FROM farm.farm_profile')).rows.map((r) => r.id);
      assert.ok(farms.includes(f1) && farms.includes(f2));
      assert.equal((await c.query('SELECT 1 FROM farm.report WHERE id = ANY($1)', [[rep1, rep2, repWhole]])).rows.length, 3);
    });
  });

  test('withTenantConn finds the person\'s supplier even when the request lost it', async () => {
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const seen = await withTenantConn({ tenant: { id: tenant }, user: { sub: limited.id } }, (c) => c.query('SELECT id FROM farm.farm_profile'));
    assert.deepEqual(seen.rows.map((r) => r.id), [f1]);
    const staff = await withTenantConn({ tenant: { id: tenant }, user: { sub: rival.id } }, (c) => c.query('SELECT id FROM farm.farm_profile'));
    assert.ok(staff.rows.length >= 2, 'someone from another account is not limited by a row of theirs');
  });

  test('owners and staff cannot be limited; a supplier must be the account\'s own', async () => {
    await assert.rejects(db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [owner.id, s1]), /supplier_not_owner/);
    const theirs = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Not yours') RETURNING id`, [rival.tenant]);
    await assert.rejects(db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [manager.id, theirs.id]), /supplier_fk/);
  });
});

describe('farms, zones and readings', () => {
  test('the farm list', async () => {
    assert.deepEqual(ids(await limited.get('/farm/farms')), [f1]);
    assert.deepEqual(ids(await looker.get('/farm/farms')), [f1]);
    for (const who of [owner, manager]) { const got = ids(await who.get('/farm/farms')); assert.ok(got.includes(f1) && got.includes(f2)); }
  });

  test('the other supplier\'s farm cannot be read, changed or removed by its id', async () => {
    for (const who of [limited, looker]) assert.equal((await who.get(`/farm/farms/${f2}`)).status, 404);
    assert.equal((await limited.put(`/farm/farms/${f2}`, { name: 'taken' })).status, 404);
    assert.equal((await limited.del(`/farm/farms/${f2}`)).status, 404);
    assert.deepEqual((await limited.get(`/farm/farms/${f2}/zones`)).data, []);
    assert.deepEqual((await limited.get(`/farm/farms/${f2}/parcels`)).data, []);
    assert.equal((await limited.post(`/farm/farms/${f2}/zones`, { name: 'x', type: 'crop', geom: square(-93.4, 42.2) })).status, 404);
    assert.equal((await limited.post(`/farm/farms/${f2}/parcels`, { name: 'x', geom: square(-93.4, 42.2) })).status, 404);
    assert.equal((await one('SELECT name FROM farm.farm_profile WHERE id = $1', [f2])).name, 'Second farm');
    assert.equal((await limited.get(`/farm/farms/${f1}`)).status, 200);
    assert.equal((await owner.get(`/farm/farms/${f2}`)).status, 200);
  });

  test('a body that is not an object is refused, not a crash', async () => {
    for (const body of [5, 'x']) {
      const r = await limited.put(`/farm/farms/${f1}`, body);
      assert.ok(r.status < 500, `${JSON.stringify(body)}: ${r.status} ${r.text}`);
    }
  });

  test('a limited manager adds farms only to their supplier and cannot move one', async () => {
    const made = await limited.post('/farm/farms', { name: 'Third farm', boundaries: square(-93.5, 42.3) });
    assert.equal(made.status, 201, made.text);
    assert.equal(made.data.supplier_id, s1);
    const other = await limited.post('/farm/farms', { name: 'Elsewhere', supplier_id: s2 });
    assert.equal(other.status, 403); assert.equal(other.json.error, 'farm_must_belong_to_your_supplier');
    assert.equal((await limited.put(`/farm/farms/${made.data.id}`, { supplier_id: s2 })).status, 403);
    assert.equal((await limited.put(`/farm/farms/${made.data.id}`, { supplier_id: null })).status, 403);
    assert.equal((await limited.put(`/farm/farms/${made.data.id}`, { name: 'Third', supplier_id: s1 })).status, 200);
    assert.equal((await owner.put(`/farm/farms/${made.data.id}`, { supplier_id: s2 })).status, 200);   // the owner can
    assert.equal((await limited.get(`/farm/farms/${made.data.id}`)).status, 404);
    await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [made.data.id]);
  });

  test('plan limits count the whole account, not only what a limited person sees', async () => {
    const plan = await one(`SELECT p.id, p.limits FROM platform.plan_version p WHERE p.id = platform.plan_for($1)`, [tenant]);
    const { n } = await one('SELECT count(*)::int AS n FROM farm.farm_profile WHERE tenant_id = $1', [tenant]);
    await db.query(`UPDATE platform.plan_version SET limits = limits || jsonb_build_object('farms', $2::int) WHERE id = $1`, [plan.id, n]);
    try {
      const r = await limited.post('/farm/farms', { name: 'One too many' });
      assert.equal(r.status, 402, r.text);
    } finally { await db.query('UPDATE platform.plan_version SET limits = $2 WHERE id = $1', [plan.id, plan.limits]); }
  });

  test('the plans page does not tell a limited person the size of the whole account', async () => {
    // Their own supplier's acres taken from the account's would give the other supplier's.
    for (const who of [limited, looker]) {
      const r = await who.get('/billing/plans');
      assert.equal(r.status, 200, r.text);
      assert.equal(r.data.usage, null);
      assert.ok(r.data.plans.length > 0 && r.data.plans.every((p) => p.choices.length === 0), 'list prices only');
      assert.doesNotMatch(r.text, /"(supplierFarms|quantity|totalCents)"/);
    }
    const whole = (await owner.get('/billing/plans')).data;
    assert.ok(whole.usage.acres > 0 && whole.usage.supplierFarms === 2, JSON.stringify(whole.usage));
  });

  test('readings, greenness, rules, weather and land', async () => {
    const obs = await limited.get('/farm/observations');
    assert.equal(obs.status, 200, obs.text);
    assert.ok(obs.data.length > 0 && obs.data.every((o) => o.farm_id === f1));
    assert.deepEqual((await limited.get(`/farm/observations?farm_id=${f2}`)).data, []);
    assert.ok((await owner.get(`/farm/observations?farm_id=${f2}`)).data.length > 0);
    for (const path of [`/farm/farms/${f2}/crop-health`, `/farm/farms/${f2}/zone-rules`, `/farm/farms/${f2}/weather`, `/farm/farms/${f2}/land`]) {
      assert.equal((await looker.get(path)).status, 404, path);
    }
    assert.equal((await limited.post(`/farm/farms/${f2}/crop-health/refresh`, {})).status, 404);
    assert.equal((await limited.put(`/farm/farms/${f2}/zone-rules/${z2}`, { level: 'small' })).status, 404);
    assert.equal((await limited.put(`/farm/farms/${f2}/weather-rules`, { frost_f: 36, frost_from: '01-01', frost_to: '12-31', heat_f: 95, gust_mph: 40, rain_in: 1.5 })).status, 404);
    assert.equal((await all('SELECT 1 FROM farm.zone_rule WHERE farm_id = $1 UNION ALL SELECT 1 FROM farm.weather_rule WHERE farm_id = $1', [f2])).length, 0);
    assert.equal((await owner.get(`/farm/farms/${f2}/crop-health`)).status, 200);
  });
});

describe('alerts', () => {
  test('listed only for their farms; the others cannot be handled', async () => {
    assert.deepEqual(ids(await limited.get('/farm/alerts')), [a1]);
    assert.deepEqual(ids(await limited.get(`/farm/alerts?farm_id=${f2}`)), []);
    assert.ok(ids(await owner.get('/farm/alerts')).includes(a2));
    assert.equal((await limited.post(`/farm/alerts/${a2}/ack`, {})).status, 404);
    assert.equal((await limited.post(`/farm/alerts/${a2}/resolve`, { reason: 'dealt_with' })).status, 404);
    assert.equal((await one('SELECT status FROM farm.alert WHERE id = $1', [a2])).status, 'open');
  });

  test('alert emails go only to people who can see the farm', async () => {
    const { raiseAlerts } = await import('../../api/v1/farm/kit.mjs');
    await db.query(`DELETE FROM email.outbox WHERE kind = 'farm_alert'`);
    await raiseAlerts(harness.db, { tenantId: tenant, farmId: f2 }, [{ category: 'test', title: 'For two', dedupKey: `t-${randomUUID()}` }]);
    await raiseAlerts(harness.db, { tenantId: tenant, farmId: f1 }, [{ category: 'test', title: 'For one', dedupKey: `t-${randomUUID()}` }]);
    const to = await all(`SELECT recipient_user_id AS u, payload->'vars'->>'farm_id' AS farm FROM email.outbox WHERE kind = 'farm_alert'`);
    const got = (farm) => to.filter((x) => x.farm === farm).map((x) => x.u);
    assert.ok(got(f2).includes(owner.id) && got(f2).includes(manager.id));
    assert.ok(!got(f2).includes(limited.id), 'the limited manager hears nothing about the other supplier');
    assert.ok(got(f1).includes(limited.id) && got(f1).includes(owner.id));
  });
});

describe('reports', () => {
  test('listing and opening', async () => {
    const seen = ids(await looker.get('/farm/reports'));
    assert.ok(seen.includes(rep1)); assert.ok(!seen.includes(rep2)); assert.ok(!seen.includes(repWhole));
    for (const id of [rep2, repWhole]) assert.equal((await looker.get(`/farm/reports/${id}`)).status, 404);
    assert.equal((await looker.get(`/farm/reports/${rep1}`)).status, 200);
    const all3 = ids(await owner.get('/farm/reports'));
    for (const id of [rep1, rep2, repWhole]) assert.ok(all3.includes(id));
  });

  test('making one about the other supplier\'s farm, or the executive summary', async () => {
    const r = await limited.post('/farm/reports/generate', { farm_id: f2, type: 'field' });
    assert.equal(r.status, 404, r.text);
    const e = await limited.post('/farm/reports/generate', { farm_id: f1, type: 'executive-monthly' });
    assert.equal(e.status, 403); assert.equal(e.json.error, 'whole_account_only');
    assert.equal((await all('SELECT 1 FROM billing.credit_hold WHERE farm_id = $1', [f2])).length, 0, 'nothing was set aside');
  });

  test('an executive summary made by someone who sees everything stays out of a limited view', async () => {
    const r = await owner.post('/farm/reports/generate', { farm_id: f1, type: 'executive-monthly' });
    assert.equal(r.status, 201, r.text);
    assert.equal((await one('SELECT whole_account FROM farm.report WHERE id = $1', [r.data.id])).whole_account, true);
    assert.equal((await limited.get(`/farm/reports/${r.data.id}`)).status, 404);
  });

  test('sharing', async () => {
    assert.equal((await limited.post(`/farm/reports/${rep2}/share`, { days: 7 })).status, 404);
    assert.deepEqual((await limited.get(`/farm/reports/${rep2}/share`)).data, []);
    assert.equal((await limited.del(`/farm/reports/share/${sh2}`)).status, 404);
    assert.equal((await one('SELECT revoked_at FROM farm.report_share WHERE id = $1', [sh2])).revoked_at, null);
    assert.equal((await limited.post(`/farm/reports/${rep1}/share`, { days: 7 })).status, 201);
  });

  test('schedules', async () => {
    assert.ok(!ids(await limited.get('/farm/reports/schedules')).includes(sch2));
    assert.ok(ids(await owner.get('/farm/reports/schedules')).includes(sch2));
    assert.equal((await limited.del(`/farm/reports/schedule/${sch2}`)).status, 404);
    assert.equal((await limited.post('/farm/reports/schedule', { farm_id: f2, report_type: 'field', cadence: 'weekly' })).status, 404);
    assert.equal((await limited.post('/farm/reports/schedule', { farm_id: f1, report_type: 'executive-monthly', cadence: 'weekly' })).status, 403);
    // Nobody is put on a schedule for a report they could not open.
    const email = (await one('SELECT email FROM iam.user_profile WHERE id = $1', [limited.id])).email;
    const r = await owner.post('/farm/reports/schedule', { farm_id: f2, report_type: 'field', cadence: 'weekly', recipients: [email] });
    assert.equal(r.status, 400); assert.equal(r.json.error, 'cannot_see_this_report');
    const ok1 = await owner.post('/farm/reports/schedule', { farm_id: f1, report_type: 'field', cadence: 'daily', recipients: [email] });
    assert.equal(ok1.status, 201, ok1.text);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.report_schedule WHERE id = $1', [sch2])).n, 1);
  });

  test('report emails skip anyone who could not open the report', async () => {
    const { queueReportEmails } = await import('../../api/v1/farm/report-schedule.mjs');
    const emails = (await all('SELECT id, lower(email) AS email FROM iam.user_profile WHERE id = ANY($1)', [[owner.id, limited.id]]));
    const list = emails.map((e) => e.email);
    const to = async (report) => {
      await db.query(`DELETE FROM email.outbox WHERE kind = 'farm_report'`);
      await queueReportEmails(harness.db, tenant, { id: randomUUID(), title: 't', summary: 's', ...report }, list);
      return (await all(`SELECT recipient_user_id AS u FROM email.outbox WHERE kind = 'farm_report'`)).map((x) => x.u).sort();
    };
    assert.deepEqual(await to({ farm_id: f2, whole_account: false, supplier_id: null }), [owner.id]);
    assert.deepEqual(await to({ farm_id: f1, whole_account: false, supplier_id: null }), [owner.id, limited.id].sort());
    assert.deepEqual(await to({ farm_id: f1, whole_account: true, supplier_id: null }), [owner.id]);
    assert.deepEqual(await to({ farm_id: null, whole_account: false, supplier_id: s1 }), [owner.id, limited.id].sort());
    assert.deepEqual(await to({ farm_id: null, whole_account: true, supplier_id: null }), [owner.id]);
  });

  test('an account report made by a limited person covers their supplier, also when scheduled', async () => {
    await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
      SELECT tenant_id, farm_id, id, 'old-' || id, 'ndvi', 0.8, 'index', 'satellite', now() - interval '20 days' FROM farm.zone WHERE farm_id = ANY($1) ON CONFLICT DO NOTHING`, [[f1, f2]]);
    const made = await limited.post('/farm/reports/generate', { type: 'attention' });
    assert.equal(made.status, 201, made.text);
    const row = await one('SELECT whole_account, supplier_id, sections::text AS body FROM farm.report WHERE id = $1', [made.data.id]);
    assert.deepEqual([row.whole_account, row.supplier_id], [false, s1]);
    assert.ok(!row.body.includes('Second farm') && !row.body.includes('Supplier two'), 'nothing of the other supplier inside');
    assert.equal((await looker.get(`/farm/reports/${made.data.id}`)).status, 200);
    // The owner sees it labelled as one supplier's part, not as the account's whole report.
    const { PART_NOTE } = await import('../../api/v1/farm/supplier-scope.mjs');
    const full = await owner.get(`/farm/reports/${made.data.id}`);
    assert.equal(full.status, 200, full.text);
    assert.equal(full.data.title, "Fields requiring attention: one supplier's farms only");
    assert.equal(full.data.sections.missing[0], PART_NOTE);
    assert.deepEqual([full.data.supplier_id, full.data.whole_account], [s1, false]);
    const listed = (await owner.get('/farm/reports')).data.find((x) => x.id === made.data.id);
    assert.deepEqual([listed.supplier_id, listed.supplier_name, listed.whole_account], [s1, 'Supplier one', false]);
    assert.match(listed.summary, /^Only Supplier one's farms\. /);
    const s = await limited.post('/farm/reports/schedule', { report_type: 'attention', cadence: 'daily' });
    assert.equal(s.status, 201, s.text);
    assert.equal(s.data.supplier_id, s1);
    const o = await owner.post('/farm/reports/schedule', { report_type: 'attention', cadence: 'weekly' });
    assert.equal(o.status, 201, o.text);
    assert.notEqual(o.data.id, s.data.id, 'the account\'s own schedule is a different one');
    const theirs = (await owner.get('/farm/reports/schedules')).data.find((x) => x.id === s.data.id);
    assert.equal(theirs.supplier_name, 'Supplier one', 'the owner can tell which schedule is a supplier\'s part');
    assert.ok(!ids(await limited.get('/farm/reports/schedules')).includes(o.data.id));
    await db.query('UPDATE farm.report_schedule SET next_run_at = now() - interval \'1 minute\' WHERE id = ANY($1)', [[s.data.id, o.data.id]]);
    const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');
    await runDueSchedules();
    const runs = await all(`SELECT whole_account, supplier_id, sections::text AS body FROM farm.report WHERE type = 'scheduled' AND sections->>'kind' = 'attention'`);
    for (const r of runs.filter((x) => x.supplier_id === s1)) assert.ok(!r.body.includes('Second farm'), 'the limited schedule covers one supplier');
    for (const r of runs.filter((x) => x.supplier_id === null)) assert.equal(r.whole_account, true);
    const skipped = await all('SELECT last_skip_reason FROM farm.report_schedule WHERE id = ANY($1)', [[s.data.id, o.data.id]]);
    assert.equal(runs.length + skipped.filter((x) => x.last_skip_reason).length, 2, JSON.stringify(skipped));
  });
});

describe('portfolio views', () => {
  test('totals and regions are refused; their own supplier row is shown', async () => {
    for (const path of ['/farm/portfolio/rollup', '/farm/portfolio/regions']) {
      const r = await looker.get(path);
      assert.equal(r.status, 403, path); assert.equal(r.json.error, 'whole_account_only');
      assert.equal((await owner.get(path)).status, 200, path);
    }
    const mine = await looker.get('/farm/portfolio/suppliers');
    assert.deepEqual(mine.data.map((s) => s.supplier_id), [s1]);
    const every = (await owner.get('/farm/portfolio/suppliers')).data.map((s) => s.supplier_id);
    assert.ok(every.includes(s1) && every.includes(s2));
  });

  test('attention lists only their farms, and is not mixed up with someone else\'s at the same moment', async () => {
    const [mine, everyone] = await Promise.all([looker.get('/farm/attention'), owner.get('/farm/attention')]);
    assert.equal(mine.status, 200, mine.text);
    assert.deepEqual(mine.data.farms.map((f) => f.id), [f1]);
    assert.ok(everyone.data.farms.some((f) => f.id === f2));
    const groups = await looker.get('/farm/attention/suppliers');
    assert.ok(!JSON.stringify(groups.data).includes(s2));
  });

  test('importing suppliers is for people who see the whole account', async () => {
    for (const step of ['check', 'commit']) {
      const r = await limited.post(`/farm/supplier-import/${step}`, { text: 'supplier,farm\nX,Y\n' });
      assert.equal(r.status, 403, r.text); assert.equal(r.json.error, 'whole_account_only');
    }
  });
});

describe('every plug-in feature route', () => {
  test('a limited person cannot reach the other supplier\'s farm through any of them', async () => {
    const { load } = await import('../../api/v1/farm/features.mjs');
    const checked = [];
    for (const f of await load()) for (const r of f.routes) {
      if (!r.path.includes(':farmId')) continue;
      const path = r.path.split('/').map((p) => (p === ':farmId' ? f2 : /^:[a-zA-Z]+\(slug\)$/.test(p) ? 'x' : p.startsWith(':') ? (p === ':zoneId' ? z2 : p === ':alertId' ? a2 : randomUUID()) : p)).join('/');
      const got = await (r.method === 'GET' ? looker.get(path) : limited[r.method === 'DELETE' ? 'del' : r.method.toLowerCase()](path, {}));
      checked.push(`${r.method} ${r.path}`);
      // Hidden: not found, or refused. A 400 passes only when the same call on their own farm
      // gives the same 400 (the input was checked before the farm); nothing is written either way (below).
      assert.ok([400, 403, 404].includes(got.status), `${r.method} ${r.path}: ${got.status} ${got.text.slice(0, 200)}`);
      if (got.status === 400) {
        const own = path.replace(f2, f1);
        const real = await (r.method === 'GET' ? looker.get(own) : limited[r.method === 'DELETE' ? 'del' : r.method.toLowerCase()](own, {}));
        assert.equal(real.status, 400, `${r.method} ${r.path}: refused the input, not the farm (own farm: ${real.status} ${real.text.slice(0, 200)})`);
        assert.equal(real.json?.error, got.json?.error, `${r.method} ${r.path}: the same refusal on their own farm`);
      }
    }
    assert.ok(checked.length >= 20, checked.join('\n'));
    // Nothing written about the other supplier's farm by any of them.
    const written = await all(`SELECT 'note' AS t FROM farm.action_card_note WHERE farm_id = $1 UNION ALL SELECT 'step' FROM farm.action_card_step WHERE farm_id = $1
      UNION ALL SELECT 'fix' FROM farm.fix_check_action WHERE farm_id = $1 UNION ALL SELECT 'ask' FROM farm.assistant_question WHERE farm_id = $1
      UNION ALL SELECT 'stock' FROM farm.livestock_farm WHERE farm_id = $1 UNION ALL SELECT 'season' FROM farm.season_weather_setting WHERE farm_id = $1`, [f2]);
    assert.deepEqual(written, []);
  });
});

describe('the team page', () => {
  test('a limited person manages nobody, their own scope included', async () => {
    assert.equal((await limited.get('/team')).status, 403);
    for (const [who, target] of [[limited, limited.id], [limited, looker.id], [looker, looker.id]]) {
      const r = await who.put(`/team/${target}/supplier`, { supplier_id: null });
      assert.equal(r.status, 403, r.text);
    }
    assert.equal((await one('SELECT supplier_id FROM iam.user_profile WHERE id = $1', [looker.id])).supplier_id, s1);
  });

  test('owners and managers who see everything choose who sees which supplier', async () => {
    const t = await manager.get('/team');
    assert.equal(t.status, 200, t.text);
    assert.equal(t.data.can_manage, false);
    assert.ok([s1, s2].every((id) => t.data.suppliers.some((x) => x.id === id)));
    assert.equal(t.data.people.find((p) => p.id === looker.id).supplier_id, s1);
    assert.equal((await manager.put(`/team/${looker.id}/supplier`, { supplier_id: s2 })).status, 200);
    assert.deepEqual(ids(await looker.get('/farm/farms')), [f2]);
    assert.equal((await owner.put(`/team/${looker.id}/supplier`, { supplier_id: null })).status, 200);
    const back = ids(await looker.get('/farm/farms')); assert.ok(back.includes(f1) && back.includes(f2));
    assert.equal((await owner.put(`/team/${looker.id}/supplier`, { supplier_id: s1 })).status, 200);
    assert.deepEqual(ids(await looker.get('/farm/farms')), [f1]);
    // Refused: an owner, yourself, another account's supplier, nonsense.
    assert.equal((await manager.put(`/team/${owner.id}/supplier`, { supplier_id: s1 })).status, 400);
    assert.equal((await manager.put(`/team/${manager.id}/supplier`, { supplier_id: s1 })).status, 409);
    const theirs = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Rival supplier') RETURNING id`, [rival.tenant]);
    assert.equal((await owner.put(`/team/${looker.id}/supplier`, { supplier_id: theirs.id })).status, 400);
    assert.equal((await owner.put(`/team/${looker.id}/supplier`, { supplier_id: 'nope' })).status, 400);
    assert.equal((await owner.put(`/team/${looker.id}/supplier`, {})).status, 400);
    assert.equal((await rival.put(`/team/${looker.id}/supplier`, { supplier_id: null })).status, 404);
    assert.equal((await looker.get('/team')).status, 403, 'viewers do not manage people');
  });

  test('an invitation can name a supplier, never for an owner', async () => {
    const r = await owner.post('/team', { email: 'new@example.com', name: 'New', role: 'owner', supplier_id: s1 });
    assert.equal(r.status, 400); assert.equal(r.json.error, 'owners_see_the_whole_account');
    const theirs = await one(`SELECT id FROM farm.supplier WHERE tenant_id = $1 LIMIT 1`, [rival.tenant]);
    const u = await owner.post('/team', { email: 'new@example.com', name: 'New', role: 'viewer', supplier_id: theirs.id });
    assert.equal(u.status, 400); assert.equal(u.json.error, 'unknown_supplier');
    assert.equal((await manager.post('/team', { email: 'new@example.com', name: 'New', role: 'viewer' })).status, 403, 'inviting stays with owners');
  });

  test('moving someone to another supplier, or removing them, stops the schedules they set up for their old part', async () => {
    const mover = await login('manager-mover', 'demo-buyer');
    await db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [mover.id, s1]);
    // Only one live schedule per account report and supplier: clear the way for this one.
    await db.query(`UPDATE farm.report_schedule SET active = false WHERE tenant_id = $1 AND supplier_id IS NOT NULL`, [tenant]);
    const first = await mover.post('/farm/reports/schedule', { report_type: 'attention', cadence: 'weekly' });
    assert.equal(first.status, 201, first.text); assert.equal(first.data.supplier_id, s1);
    const moved = await manager.put(`/team/${mover.id}/supplier`, { supplier_id: s2 });
    assert.equal(moved.status, 200, moved.text); assert.equal(moved.data.schedules_stopped, 1);
    assert.equal((await one('SELECT active FROM farm.report_schedule WHERE id = $1', [first.data.id])).active, false);
    // Seeing the whole account still lets them open their part, so that keeps it.
    const second = await mover.post('/farm/reports/schedule', { report_type: 'attention', cadence: 'weekly' });
    assert.equal(second.status, 201, second.text); assert.equal(second.data.supplier_id, s2);
    assert.equal((await owner.put(`/team/${mover.id}/supplier`, { supplier_id: null })).data.schedules_stopped, 0);
    assert.equal((await one('SELECT active FROM farm.report_schedule WHERE id = $1', [second.data.id])).active, true);
    assert.equal((await owner.del(`/team/${mover.id}`)).status, 200);
    assert.equal((await one('SELECT active FROM farm.report_schedule WHERE id = $1', [second.data.id])).active, false);
  });

  test('a limited person\'s directory of people leaves out other suppliers\' people', async () => {
    const other = await login('viewer-s2', 'demo-buyer');
    await db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [other.id, s2]);
    const mine = ids(await limited.get('/tenants/me/users'));
    assert.ok(!mine.includes(other.id), 'someone limited to supplier two');
    assert.ok(mine.includes(owner.id) && mine.includes(manager.id) && mine.includes(looker.id));
    assert.ok(ids(await owner.get('/tenants/me/users')).includes(other.id));
  });

  test('the supplier list always holds the suppliers people are limited to, and says when it is cut', async () => {
    const t = await owner.get('/team');
    assert.equal(t.data.suppliers_cut, false);
    await db.query(`INSERT INTO farm.supplier (tenant_id, name) SELECT $1, 'Aaa bulk ' || g FROM generate_series(1, 501) g`, [tenant]);
    try {
      const cut = await owner.get('/team');
      assert.equal(cut.data.suppliers_cut, true);
      const listed = cut.data.suppliers.map((s) => s.id);
      assert.ok(listed.includes(s1), 'supplier one: people are limited to it, though past the first 500 by name');
      assert.equal(cut.data.suppliers.filter((s) => s.name.startsWith('Aaa bulk')).length, 500);
    } finally { await db.query(`DELETE FROM farm.supplier WHERE tenant_id = $1 AND name LIKE 'Aaa bulk %'`, [tenant]); }
  });

  test('a body that is not an object is refused, not a crash', async () => {
    for (const body of [5, 'x']) {
      const r = await owner.put(`/team/${looker.id}/supplier`, body);
      assert.equal(r.status, 400, `${JSON.stringify(body)}: ${r.status} ${r.text}`);
    }
  });

  test('making someone an owner ends their limit', async () => {
    const extra = await login('viewer-extra', 'demo-buyer');
    await db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [extra.id, s1]);
    assert.equal((await owner.put(`/team/${extra.id}`, { role: 'owner' })).status, 200);
    assert.equal((await one('SELECT supplier_id FROM iam.user_profile WHERE id = $1', [extra.id])).supplier_id, null);
  });
});

describe('the assistant', () => {
  test('its daily allowance is the whole account\'s, also for someone who sees one supplier', async () => {
    await db.query(`INSERT INTO farm.assistant_question (tenant_id, farm_id, question, status, input_tokens) VALUES ($1, $2, 'One?', 'answered', 10), ($1, $2, 'Two?', 'answered', 10)`, [tenant, f2]);
    try {
      for (const who of [owner, limited]) {
        const r = await who.get(`/farm/farms/${f1}/assistant`);
        assert.equal(r.status, 200, r.text); assert.equal(r.data.left_today, 0);
      }
      const asked = await limited.post(`/farm/farms/${f1}/assistant`, { question: 'How is the crop?' });
      assert.equal(asked.status, 429, asked.text); assert.equal(asked.json.error, 'daily_limit_reached');
      assert.equal((await one('SELECT count(*)::int AS n FROM farm.assistant_question WHERE tenant_id = $1', [tenant])).n, 2, 'nothing sent');
      // Their own log still holds none of the other supplier's questions.
      assert.deepEqual((await limited.get(`/farm/farms/${f1}/assistant`)).data.questions, []);
    } finally { await db.query('DELETE FROM farm.assistant_question WHERE tenant_id = $1', [tenant]); }
  });
});

describe('plan credits', () => {
  test('count every farm of the account, also when a limited person is the first to ask', async () => {
    const admin = await login('admin', 'demo-buyer');
    const p = (await admin.get('/platform/catalogue')).data.plans.find((x) => x.plan_key === 'buyer');
    assert.equal((await approvePlan(admin, stripe, p)).status, 200);
    const { n } = await one('SELECT count(*)::int AS n FROM farm.farm_profile WHERE tenant_id = $1 AND supplier_id IS NOT NULL', [tenant]);
    const mine = await looker.get('/billing/credits');
    assert.equal(mine.status, 200, mine.text);
    assert.equal(mine.data.available, 300 * n, 'one lot per supplier farm, the other supplier\'s included');
    assert.ok((await one(`SELECT 1 AS x FROM billing.credit_lot WHERE tenant_id = $1 AND ref LIKE '%' || $2`, [tenant, f2])), 'a lot for the other supplier\'s farm');
    assert.equal((await owner.get('/billing/credits')).data.available, 300 * n);
  });
});

describe('speed', () => {
  // A few thousand farms and readings: the farm list and readings with the policies, against
  // the same queries with the supplier policies taken away (in a transaction that is undone).
  test('the supplier policies do not make the farm list or readings noticeably slower', async () => {
    const FARMS = 3000; const READS = 20;
    await db.query(`INSERT INTO farm.farm_profile (tenant_id, name, supplier_id, total_area_ha)
      SELECT $1, 'Bulk ' || g, CASE WHEN g % 10 = 0 THEN $2::uuid ELSE $3::uuid END, 10 FROM generate_series(1, $4) g`, [tenant, s1, s2, FARMS]);
    await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, external_id, measurement, value, unit, source_type, acquired_at)
      SELECT f.tenant_id, f.id, 'bulk-' || g, 'ndvi', 0.5, 'index', 'satellite', now() - g * interval '1 day'
        FROM farm.farm_profile f CROSS JOIN generate_series(1, $2) g WHERE f.tenant_id = $1 AND f.name LIKE 'Bulk %'`, [tenant, READS]);
    await db.query('ANALYZE farm.farm_profile; ANALYZE farm.observation');
    const some = (await one(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND supplier_id = $2 AND name LIKE 'Bulk %' LIMIT 1`, [tenant, s1])).id;
    const QUERIES = {
      'farm list': [`SELECT fp.id, fp.name, s.name AS supplier_name, flr.score FROM farm.farm_profile fp
        LEFT JOIN farm.supplier s ON s.id = fp.supplier_id AND s.tenant_id = fp.tenant_id
        LEFT JOIN farm.v_farm_latest_risk flr ON flr.farm_id = fp.id AND flr.tenant_id = fp.tenant_id
        WHERE fp.tenant_id = $1 ORDER BY fp.created_at DESC LIMIT 500`, [tenant]],
      'one farm\'s readings': [`SELECT id, value, acquired_at FROM farm.observation WHERE tenant_id = $1 AND farm_id = $2 ORDER BY acquired_at DESC LIMIT 200`, [tenant, some]],
      'newest readings': [`SELECT id, value, acquired_at FROM farm.observation WHERE tenant_id = $1 ORDER BY acquired_at DESC NULLS LAST LIMIT 200`, [tenant]],
    };
    const time = (supplier, bare) => asApp(supplier, async (c) => {
      if (bare) {
        await c.query('RESET role');
        for (const t of ['farm_profile', 'observation', 'risk_score', 'supplier']) await c.query(`DROP POLICY supplier_scope ON farm.${t}`);
        await c.query(`SELECT set_config('role', 'farm_app', true)`);
      }
      const out = {};
      for (const [name, [sql, params]] of Object.entries(QUERIES)) {
        const runs = [];
        for (let i = 0; i < 7; i++) runs.push((await c.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params)).rows[0]['QUERY PLAN'][0]['Execution Time']);
        out[name] = runs.sort((a, b) => a - b)[3];
      }
      return out;
    });
    const base = await time(null, true); const whole = await time(null, false); const one1 = await time(s1, false);
    const table = Object.keys(QUERIES).map((k) => `${k}: no policy ${base[k].toFixed(2)} ms, whole account ${whole[k].toFixed(2)} ms, one supplier ${one1[k].toFixed(2)} ms`);
    console.log(`[speed] ${FARMS} farms, ${FARMS * READS} readings (medians of 7)\n  ${table.join('\n  ')}`);
    for (const k of Object.keys(QUERIES)) {
      assert.ok(whole[k] <= base[k] * 1.5 + 5, `whole account, ${k}: ${table.join('; ')}`);
      assert.ok(one1[k] <= base[k] * 3 + 20, `one supplier, ${k}: ${table.join('; ')}`);
    }
  });
});
