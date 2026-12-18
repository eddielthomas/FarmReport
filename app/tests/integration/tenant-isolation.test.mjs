// One customer must never read, change or delete another customer's data.
// A = demo-buyer (the victim), B = acme-produce (the caller).
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, login, db, giveReading, square } from './harness.mjs';

let a, aAdmin, b, bAdmin, farmA, zoneA, parcelA, alertA, reportA, supplierA, farmB;
const one = async (sql, params) => (await db.query(sql, params)).rows[0];

before(async () => {
  await start();
  // Alerts are not released yet; open them here so their customer separation is tested too.
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id IN ('change-alerts','zone-rules','crop-health','scan.optical')`);
  a = await login('ops', 'demo-buyer');
  aAdmin = await login('admin', 'demo-buyer');
  b = await login('ops', 'acme-produce');
  bAdmin = await login('admin', 'acme-produce');
  farmA = (await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 LIMIT 1', [a.tenant])).id;
  supplierA = (await one('SELECT id FROM farm.supplier WHERE tenant_id = $1 LIMIT 1', [a.tenant])).id;
  zoneA = (await one('SELECT id FROM farm.zone WHERE farm_id = $1 LIMIT 1', [farmA])).id;
  parcelA = (await one('SELECT id FROM farm.parcel WHERE farm_id = $1 LIMIT 1', [farmA])).id;
  alertA = (await one(`INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title)
                       VALUES ($1,$2,'high','test','A only') RETURNING id`, [a.tenant, farmA])).id;
  reportA = (await one(`INSERT INTO farm.report (tenant_id, farm_id, title) VALUES ($1,$2,'A only') RETURNING id`, [a.tenant, farmA])).id;
  const made = await b.post('/farm/farms', { name: 'B farm', boundaries: square(-93.1, 42.1) });
  assert.equal(made.status, 201, made.text);
  farmB = made.data.id;
  assert.equal((await b.post(`/farm/farms/${farmB}/zones`, { name: 'B zone', type: 'crop', geom: square(-93.1, 42.1) })).status, 201);
  await giveReading(farmA); await giveReading(farmB);
});
after(stop);

describe('the owner still has access', () => {
  test('farm, zones, parcels, report and alert', async () => {
    assert.equal((await a.get(`/farm/farms/${farmA}`)).status, 200);
    assert.ok((await a.get(`/farm/farms/${farmA}/zones`)).data.length > 0);
    assert.ok((await a.get(`/farm/farms/${farmA}/parcels`)).data.length > 0);
    assert.equal((await a.get(`/farm/reports/${reportA}`)).status, 200);
    assert.equal((await a.put(`/farm/farms/${farmA}`, { timezone: 'America/Chicago' })).status, 200);
    const z = await a.post(`/farm/farms/${farmA}/zones`, { name: 'Z', type: 'crop', geom: square(-93.65, 42.0), parcel_id: parcelA });
    assert.equal(z.status, 201, z.text);
    assert.equal(z.data.parcel_id, parcelA);
  });
});

describe('farm routes refuse another customer', () => {
  test('read', async () => assert.equal((await b.get(`/farm/farms/${farmA}`)).status, 404));
  test('update', async () => {
    assert.equal((await b.put(`/farm/farms/${farmA}`, { name: 'taken' })).status, 404);
    assert.notEqual((await one('SELECT name FROM farm.farm_profile WHERE id=$1', [farmA])).name, 'taken');
  });
  test('list zones and parcels', async () => {
    assert.deepEqual((await b.get(`/farm/farms/${farmA}/zones`)).data ?? [], []);
    assert.deepEqual((await b.get(`/farm/farms/${farmA}/parcels`)).data ?? [], []);
  });
  test('add a zone or parcel', async () => {
    assert.equal((await b.post(`/farm/farms/${farmA}/zones`, { name: 'x', type: 'crop', geom: square(-93.6, 42) })).status, 404);
    assert.equal((await b.post(`/farm/farms/${farmA}/parcels`, { name: 'x', geom: square(-93.6, 42) })).status, 404);
  });
  test('acknowledge an alert', async () => {
    assert.equal((await bAdmin.post(`/farm/alerts/${alertA}/ack`)).status, 404);
    assert.equal((await one('SELECT status FROM farm.alert WHERE id=$1', [alertA])).status, 'open');
  });
  test('read or generate a report', async () => {
    assert.equal((await b.get(`/farm/reports/${reportA}`)).status, 404);
    assert.equal((await bAdmin.post('/farm/reports/generate', { farm_id: farmA, type: 'field' })).status, 404);
  });
  test('schedule a report for, or delete a schedule of, another customer', async () => {
    assert.equal((await bAdmin.post('/farm/reports/schedule', { farm_id: farmA, report_type: 'field', cadence: 'weekly' })).status, 404);
    const s = await one(`INSERT INTO farm.report_schedule (tenant_id, farm_id, cadence, next_run_at)
                         VALUES ($1,$2,'weekly', now() + interval '1 day') RETURNING id`, [a.tenant, farmA]);
    assert.equal((await bAdmin.del(`/farm/reports/schedule/${s.id}`)).status, 404);
  });
  test('attach to another customer\'s supplier or parcel', async () => {
    const f = await b.post('/farm/farms', { name: 'B2', supplier_id: supplierA });
    assert.ok(f.status === 400 || (f.data.supplier_id === null && f.data.supplier_name === null), f.text);
    const u = await b.put(`/farm/farms/${farmB}`, { supplier_id: supplierA });
    assert.ok(u.status === 400 || u.data.supplier_name === null, u.text);
    const z = await b.post(`/farm/farms/${farmB}/zones`, { name: 'x', type: 'crop', geom: square(-93.1, 42.1), parcel_id: parcelA });
    assert.ok(z.status === 400 || z.data.parcel_id === null, z.text);
  });
  test('delete', async () => {
    assert.equal((await b.del(`/farm/farms/${farmA}`)).status, 404);
    assert.ok(await one('SELECT 1 AS ok FROM farm.farm_profile WHERE id=$1', [farmA]));
  });
});

describe('inherited routes refuse another customer', () => {
  const ids = {};
  before(async () => {
    ids.project = (await one(`INSERT INTO crm.project (tenant_id,title) VALUES ($1,'A') RETURNING id`, [a.tenant])).id;
    ids.scan = (await one(`INSERT INTO crm.scan (tenant_id,project_id) VALUES ($1,$2) RETURNING id`, [a.tenant, ids.project])).id;
    ids.detection = (await one(`INSERT INTO crm.detection (tenant_id,project_id) VALUES ($1,$2) RETURNING id`, [a.tenant, ids.project])).id;
    ids.scene = (await one(`INSERT INTO crm.project_scene (tenant_id,project_id,title) VALUES ($1,$2,'A') RETURNING id`, [a.tenant, ids.project])).id;
    ids.job = (await one(`INSERT INTO field.job (tenant_id,title) VALUES ($1,'A') RETURNING id`, [a.tenant])).id;
    ids.proposal = (await one(`INSERT INTO sales.proposal (tenant_id,title) VALUES ($1,'A') RETURNING id`, [a.tenant])).id;
    ids.contract = (await one(`INSERT INTO sales.contract (tenant_id,title) VALUES ($1,'A') RETURNING id`, [a.tenant])).id;
    ids.report = (await one(`INSERT INTO reports.report (tenant_id,title,report_type) VALUES ($1,'A','sales') RETURNING id`, [a.tenant])).id;
    ids.case = (await one(`INSERT INTO ops.case (tenant_id,title) VALUES ($1,'A') RETURNING id`, [a.tenant])).id;
    // Without child rows an empty list would pass for the wrong reason.
    await db.query(`INSERT INTO crm.field_result (tenant_id,detection_id,project_id,outcome) VALUES ($1,$2,$3,'no_leak')`, [a.tenant, ids.detection, ids.project]);
    await db.query(`INSERT INTO field.job_note (tenant_id,job_id,body) VALUES ($1,$2,'A')`, [a.tenant, ids.job]);
    await db.query(`INSERT INTO field.task (tenant_id,job_id,title) VALUES ($1,$2,'A')`, [a.tenant, ids.job]);
    await db.query(`INSERT INTO ops.case_evidence (tenant_id,case_id,kind) VALUES ($1,$2,'note')`, [a.tenant, ids.case]);
  });
  const paths = {
    'crm project': () => `/crm/projects/${ids.project}`,
    'crm project scans': () => `/crm/projects/${ids.project}/scans`,
    'crm project scan': () => `/crm/projects/${ids.project}/scans/${ids.scan}`,
    'crm project detections': () => `/crm/projects/${ids.project}/detections`,
    'crm project scenes': () => `/crm/projects/${ids.project}/scenes`,
    'crm project scene': () => `/crm/projects/${ids.project}/scenes/${ids.scene}`,
    'crm field results': () => `/crm/detections/${ids.detection}/field-results`,
    'field job': () => `/field/jobs/${ids.job}`,
    'field job notes': () => `/field/jobs/${ids.job}/notes`,
    'field job tasks': () => `/field/jobs/${ids.job}/tasks`,
    'field job uploads': () => `/field/jobs/${ids.job}/uploads`,
    'sales proposal': () => `/sales/proposals/${ids.proposal}`,
    'sales contract': () => `/sales/contracts/${ids.contract}`,
    'platform report': () => `/reports/${ids.report}`,
    'ops case evidence': () => `/ops/cases/${ids.case}/evidence`,
    'customer project': () => `/customer/me/projects/${ids.project}`,
  };
  for (const [name, path] of Object.entries(paths)) {
    test(name, async () => {
      const r = await bAdmin.get(path());
      const empty = r.status === 200 && Array.isArray(r.data) && r.data.length === 0;
      assert.ok(r.status === 404 || empty, `${r.status} ${r.text.slice(0, 200)}`);
      if (name === 'customer project') return; // only ever the customer's own linked projects
      if (name === 'field job tasks' || name === 'field job uploads') return; // checked by the write test
      const mine = await aAdmin.get(path());
      assert.equal(mine.status, 200, `owner: ${mine.text.slice(0, 200)}`);
      assert.ok(!Array.isArray(mine.data) || mine.data.length > 0, 'owner sees the record');
    });
  }

  // The restricted database role must not get in the way of normal work.
  test('the owner can still write through the older modules', async () => {
    const must = async (label, promise, ...codes) => {
      const r = await promise;
      assert.ok(codes.includes(r.status), `${label}: ${r.status} ${r.text.slice(0, 300)}`);
      return r.data;
    };
    const p = await must('project', aAdmin.post('/crm/projects', { title: 'W' }), 200, 201);
    await must('project rename', aAdmin.put(`/crm/projects/${p.id}`, { title: 'W2' }), 200);
    await must('scene', aAdmin.post(`/crm/projects/${p.id}/scenes`, { title: 'S', basemap_id: 'hydrovision' }), 200, 201);
    await must('job note', aAdmin.post(`/field/jobs/${ids.job}/notes`, { body: 'hello' }), 200, 201);
    await must('job task', aAdmin.post(`/field/jobs/${ids.job}/tasks`, { title: 'T' }), 200, 201);
    await must('case evidence', aAdmin.post(`/ops/cases/${ids.case}/evidence`, { kind: 'note', title: 'n', body: 'b' }), 200, 201);
    await must('sales report', aAdmin.post('/reports/sales', {}), 200, 201);
    await must('plan', aAdmin.get('/billing/entitlements'), 200);
    await must('executive report', aAdmin.post('/farm/reports/generate', { farm_id: farmA, type: 'executive-monthly' }), 201);
    await must('portfolio', aAdmin.get('/farm/portfolio/rollup'), 200);
  });
});

describe('the database refuses too, even if a query forgets the filter', () => {
  test('a customer connection sees only its own rows and cannot write others', async () => {
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const req = { tenant: { id: b.tenant } };
    const rows = await withTenantConn(req, async (c) => (await c.query('SELECT DISTINCT tenant_id FROM farm.farm_profile')).rows);
    assert.ok((await one('SELECT count(DISTINCT tenant_id)::int AS n FROM farm.farm_profile')).n > 1, 'needs two customers with farms');
    assert.deepEqual(rows.map((r) => r.tenant_id), [b.tenant]);
    const n = await withTenantConn(req, async (c) => (await c.query(`UPDATE farm.zone SET name='x' WHERE id=$1`, [zoneA])).rowCount);
    assert.equal(n, 0);
    await assert.rejects(withTenantConn(req, (c) => c.query(
      `INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title) VALUES ($1,$2,'low','t','t')`, [a.tenant, farmA])));
  });
  test('rollup views do not bypass the rule', async () => {
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const rows = await withTenantConn({ tenant: { id: b.tenant } }, async (c) => (await c.query('SELECT DISTINCT tenant_id FROM farm.v_supplier_rollup')).rows);
    assert.ok(!rows.some((r) => r.tenant_id === a.tenant));
  });
  test('the restricted role does not leak into later work on the same connection', async () => {
    const { withTenantConn, q } = await import('../../api/v1/db/pool.mjs');
    await withTenantConn({ tenant: { id: b.tenant } }, (c) => c.query('SELECT 1'));
    assert.equal((await q('SELECT current_user AS u')).rows[0].u, process.env.PGUSER);
  });
});

describe('scheduled reports', () => {
  test('are stored under the customer that owns the schedule, once each', async () => {
    const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');
    await db.query(`DELETE FROM farm.report_schedule`);
    await db.query(`DELETE FROM farm.report`);
    for (const [t, f] of [[a.tenant, farmA], [b.tenant, farmB]]) {
      await db.query(`INSERT INTO farm.report_schedule (tenant_id, farm_id, cadence, next_run_at) VALUES ($1,$2,'weekly', now() - interval '1 minute')`, [t, f]);
    }
    assert.equal(await runDueSchedules(), 2);
    const { rows } = await db.query('SELECT tenant_id, farm_id FROM farm.report');
    assert.equal(rows.length, 2);
    for (const r of rows) assert.equal(r.tenant_id, r.farm_id === farmA ? a.tenant : b.tenant);
    assert.equal(await runDueSchedules(), 0);
  });
});
