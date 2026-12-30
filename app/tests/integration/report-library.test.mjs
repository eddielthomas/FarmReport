// The report library and the list of every schedule (docs/core/report-library.md):
// filters, paging, stopping, other customers and people limited to one supplier.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';

// Nothing here may reach an outside service.
Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/', PYTHON_BIN: process.execPath, LAND_READER_SCRIPT: 'missing.mjs', CROP_READER_SCRIPT: 'missing.mjs' });
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];

const ON = ['reports', 'report.field', 'report.executive'];
let owner; let manager; let viewer; let limited; let limitedViewer; let rival;
let tenant; let s1; let s2; let f1; let f2; let rivalFarm; let rivalReport; let rivalSchedule;
const mine = []; // report ids in the demo buyer, newest first

const report = async (t, farm, kind, minutesAgo, extra = {}) => (await one(
  `INSERT INTO farm.report (tenant_id, farm_id, title, sections, created_at, whole_account, supplier_id)
   VALUES ($1,$2,$3,$4::jsonb, now() - make_interval(mins => $5), $6, $7) RETURNING id`,
  [t, farm, `${kind} ${minutesAgo}`, JSON.stringify(kind ? { version: 2, kind } : { highlights: [] }), minutesAgo, extra.whole ?? false, extra.supplier ?? null])).id;
const schedule = async (t, farm, kind, by = null, supplier = null) => (await one(
  `INSERT INTO farm.report_schedule (tenant_id, farm_id, report_type, cadence, recipients, next_run_at, created_by, whole_account, supplier_id)
   VALUES ($1,$2,$3,'weekly','{}', now() + interval '3 days', $4, $5, $6) RETURNING id`, [t, farm, kind, by, kind === 'executive-monthly', supplier])).id;
const ids = (r) => { assert.equal(r.status, 200, r.text); return r.data.map((x) => x.id); };

before(async () => {
  await start();
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [ON]);
  for (const id of ON) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  [owner, manager, viewer, limited, limitedViewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'),
    login('manager-s1', 'demo-buyer'), login('viewer-s1', 'demo-buyer'), login('owner', 'acme-produce')]);
  tenant = owner.tenant;
  for (const t of ['report', 'report_schedule']) await db.query(`DELETE FROM farm.${t}`);
  ({ id: s1 } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Supplier one') RETURNING id`, [tenant]));
  ({ id: s2 } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Supplier two') RETURNING id`, [tenant]));
  ({ id: f1 } = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [tenant]));
  await db.query('UPDATE farm.farm_profile SET supplier_id = $2 WHERE id = $1', [f1, s1]);
  ({ id: f2 } = await one(`INSERT INTO farm.farm_profile (tenant_id, name, supplier_id) VALUES ($1, 'Second farm', $2) RETURNING id`, [tenant, s2]));
  for (const who of [limited, limitedViewer]) await db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [who.id, s1]);
  ({ id: rivalFarm } = await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Rival farm') RETURNING id`, [rival.tenant]));

  // Seven reports, a minute apart: field and executive on both farms, one account report, one from before kinds were stored.
  const plan = [[f1, 'field'], [f2, 'field'], [f1, 'executive-monthly'], [f2, 'executive-monthly'], [null, 'land'], [f1, 'field'], [f1, null]];
  for (const [i, [farm, kind]] of plan.entries()) {
    mine.push(await report(tenant, farm, kind, i + 1, kind === 'executive-monthly' || farm === null ? { whole: true } : {}));
  }
  rivalReport = await report(rival.tenant, rivalFarm, 'field', 0);
  rivalSchedule = await schedule(rival.tenant, rivalFarm, 'field');
});
after(stop);

describe('the report list', () => {
  test('newest first, every report of the account and none of another customer', async () => {
    const seen = ids(await owner.get('/farm/reports'));
    assert.deepEqual(seen, mine);
    assert.ok(!ids(await owner.get('/farm/reports')).includes(rivalReport));
    assert.deepEqual(ids(await rival.get('/farm/reports')), [rivalReport]);
    const [first] = (await owner.get('/farm/reports')).data;
    assert.equal(first.kind, 'field'); assert.ok(first.farm_name);
    assert.equal((await owner.get('/farm/reports')).data.at(-1).kind, null, 'an old report without a kind is still listed');
  });

  test('filter by farm, by kind, and both', async () => {
    assert.deepEqual(ids(await owner.get(`/farm/reports?farm_id=${f2}`)), [mine[1], mine[3]]);
    assert.deepEqual(ids(await owner.get('/farm/reports?kind=field')), [mine[0], mine[1], mine[5]]);
    assert.deepEqual(ids(await owner.get(`/farm/reports?farm_id=${f1}&kind=executive-monthly`)), [mine[2]]);
    assert.deepEqual(ids(await owner.get('/farm/reports?kind=nothing-like-this')), []);
  });

  test('another customer\'s farm as a filter finds nothing', async () => {
    assert.deepEqual(ids(await owner.get(`/farm/reports?farm_id=${rivalFarm}`)), []);
  });

  test('pages follow on without gaps or repeats, also with a filter', async () => {
    const p1 = ids(await owner.get('/farm/reports?limit=3'));
    const p2 = ids(await owner.get(`/farm/reports?limit=3&before=${p1.at(-1)}`));
    const p3 = ids(await owner.get(`/farm/reports?limit=3&before=${p2.at(-1)}`));
    assert.deepEqual([...p1, ...p2, ...p3], mine);
    assert.deepEqual(ids(await owner.get(`/farm/reports?limit=3&before=${mine.at(-1)}`)), []);
    const f = ids(await owner.get('/farm/reports?kind=field&limit=2'));
    assert.deepEqual([...f, ...ids(await owner.get(`/farm/reports?kind=field&limit=2&before=${f.at(-1)}`))], [mine[0], mine[1], mine[5]]);
  });

  test('two reports made in the same instant are both shown, once', async () => {
    const [a, b] = [await report(tenant, f1, 'field', 0), await report(tenant, f1, 'field', 0)];
    await db.query('UPDATE farm.report SET created_at = (SELECT created_at FROM farm.report WHERE id = $1) WHERE id = $2', [a, b]);
    try {
      const p1 = ids(await owner.get('/farm/reports?limit=1'));
      const p2 = ids(await owner.get(`/farm/reports?limit=1&before=${p1[0]}`));
      assert.deepEqual([...p1, ...p2].sort(), [a, b].sort());
      assert.equal(ids(await owner.get(`/farm/reports?limit=1&before=${p2[0]}`))[0], mine[0]);
    } finally { await db.query('DELETE FROM farm.report WHERE id = ANY($1)', [[a, b]]); }
  });

  test('another customer\'s report as a page cursor gives nothing', async () => {
    assert.deepEqual(ids(await owner.get(`/farm/reports?before=${rivalReport}`)), []);
  });

  test('a viewer can read the list', async () => {
    assert.deepEqual(ids(await viewer.get('/farm/reports')), mine);
  });

  test('bad filters are refused', async () => {
    for (const [qs, error] of [['farm_id=x', 'invalid_farm_id'], ['kind=Field', 'invalid_kind'], ['before=yesterday', 'invalid_before'], ['limit=0', 'invalid_limit'], ['limit=500', 'invalid_limit']]) {
      const r = await owner.get(`/farm/reports?${qs}`);
      assert.equal(r.status, 400, qs); assert.equal(r.json.error, error);
    }
  });

  test('a parameter the list does not know is refused, not ignored', async () => {
    for (const qs of [`farmId=${f2}`, `farm_id[]=${f2}`, 'page=2', `farm_id=${f2}&sort=oldest`]) {
      const r = await owner.get(`/farm/reports?${qs}`);
      assert.equal(r.status, 400, qs); assert.equal(r.json.error, 'unknown_parameter', qs);
    }
  });

  test('paused reports stay readable', async () => {
    await db.query(`UPDATE platform.capability SET state = 'paused' WHERE id = 'reports'`);
    try { assert.deepEqual(ids(await owner.get('/farm/reports?kind=field')), [mine[0], mine[1], mine[5]]); }
    finally { await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = 'reports'`); }
  });

  test('someone limited to one supplier sees only that supplier\'s reports, also with filters and pages', async () => {
    const theirs = [mine[0], mine[5], mine[6]];   // farm one's, without the executive summary (whole account)
    assert.deepEqual(ids(await limited.get('/farm/reports')), theirs);
    assert.deepEqual(ids(await limited.get(`/farm/reports?farm_id=${f2}`)), []);
    assert.deepEqual(ids(await limited.get('/farm/reports?kind=executive-monthly')), []);
    assert.deepEqual(ids(await limited.get('/farm/reports?limit=1')), [mine[0]]);
    assert.deepEqual(ids(await limited.get(`/farm/reports?limit=5&before=${mine[0]}`)), [mine[5], mine[6]]);
    // A report they cannot see is no use as a cursor either.
    assert.deepEqual(ids(await limited.get(`/farm/reports?before=${mine[1]}`)), []);
    // Nor can they open one by its id: another supplier's, or a whole-account one.
    for (const id of [mine[1], mine[2], mine[4]]) assert.equal((await limited.get(`/farm/reports/${id}`)).status, 404, id);
    assert.equal((await limited.get(`/farm/reports/${mine[0]}`)).status, 200);
  });
});

describe('all schedules', () => {
  let field1; let field2; let exec1; let part;
  before(async () => {
    await db.query('DELETE FROM farm.report_schedule WHERE tenant_id = $1', [tenant]);
    field1 = await schedule(tenant, f1, 'field', manager.id);
    field2 = await schedule(tenant, f2, 'field', owner.id);
    exec1 = await schedule(tenant, f1, 'executive-monthly', null);
    part = await schedule(tenant, null, 'attention', limited.id, s1);
  });

  test('every schedule of the account, with its farm and who set it up, and none of another customer', async (t) => {
    const names = (await db.query('SELECT id, display_name FROM iam.user_profile WHERE id = ANY($1)', [[manager.id, owner.id]])).rows;
    t.after(async () => { for (const n of names) await db.query('UPDATE iam.user_profile SET display_name = $2 WHERE id = $1', [n.id, n.display_name]); });
    await db.query(`UPDATE iam.user_profile SET display_name = 'Morgan Manager' WHERE id = $1`, [manager.id]);
    await db.query(`UPDATE iam.user_profile SET display_name = '' WHERE id = $1`, [owner.id]);
    const r = await owner.get('/farm/reports/schedules');
    assert.deepEqual(ids(r).sort(), [field1, field2, exec1, part].sort());
    const by = Object.fromEntries(r.data.map((x) => [x.id, x]));
    assert.equal(by[field1].made_by, 'Morgan Manager'); assert.equal(by[field1].made_by_recorded, true);
    assert.equal(by[field2].made_by, null, 'no display name: the email is never shown instead');
    assert.equal(by[field2].made_by_recorded, true);
    assert.ok(r.data.every((x) => !String(x.made_by ?? '').includes('@')));
    await db.query(`UPDATE iam.user_profile SET display_name = 'owner@demo-buyer.demo' WHERE id = $1`, [owner.id]);
    assert.equal((await owner.get('/farm/reports/schedules')).data.find((x) => x.id === field2).made_by, null, 'a name that is an email is not shown either');
    assert.equal(by[field1].farm_name, (await one('SELECT name FROM farm.farm_profile WHERE id = $1', [f1])).name);
    assert.equal(by[exec1].made_by, null, 'not recorded stays empty'); assert.equal(by[exec1].made_by_recorded, false);
    assert.equal(by[field1].run_state, 'ok', 'a running schedule says so');
    assert.equal(by[part].supplier_name, 'Supplier one'); assert.equal(by[part].farm_name, null);
    assert.ok(by[field2].next_run_at);
    assert.deepEqual(ids(await rival.get('/farm/reports/schedules')), [rivalSchedule]);
  });

  test('someone who has left is not named', async () => {
    const { id: gone } = await one(`INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, status) VALUES ($1, 'gone@demo-buyer.demo', 'Gone Person', '{farm:view}', 'disabled') RETURNING id`, [tenant]);
    const theirs = await schedule(tenant, f2, 'executive-monthly', gone);
    try {
      const row = (await owner.get('/farm/reports/schedules')).data.find((x) => x.id === theirs);
      assert.equal(row.made_by, null); assert.equal(row.made_by_recorded, true);
    } finally { await db.query('DELETE FROM farm.report_schedule WHERE id = $1', [theirs]); await db.query('DELETE FROM iam.user_profile WHERE id = $1', [gone]); }
  });

  test('a schedule the scheduler would skip says why, instead of a next date', async () => {
    const odd = await schedule(tenant, f2, 'no-such-kind');
    try {
      const state = async (id) => (await owner.get('/farm/reports/schedules')).data.find((x) => x.id === id).run_state;
      assert.equal(await state(odd), 'not_available');
      await db.query(`UPDATE platform.capability SET state = 'retired' WHERE id = 'report.field'`);
      try { assert.equal(await state(field1), 'retired', 'retired kinds are left out of the catalogue, so the server must say it'); }
      finally { await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = 'report.field'`); }
      await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'report.field'`);
      try { assert.equal(await state(field1), 'not_in_plan'); }
      finally { await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'report.field' FROM platform.plan_version ON CONFLICT DO NOTHING`); }
      assert.equal(await state(field1), 'ok');
    } finally { await db.query('DELETE FROM farm.report_schedule WHERE id = $1', [odd]); }
  });

  test('with reports switched off, the lists and Stop are refused', async () => {
    await db.query(`UPDATE platform.capability SET state = 'planned' WHERE id = 'reports'`);
    try {
      assert.equal((await owner.get('/farm/reports')).status, 403);
      assert.equal((await owner.get('/farm/reports/schedules')).status, 403);
      assert.equal((await owner.del(`/farm/reports/schedule/${field2}`)).status, 403);
    } finally { await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = 'reports'`); }
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.report_schedule WHERE id = $1', [field2])).n, 1);
  });

  test('a schedule whose report is paused is still listed and can be stopped', async () => {
    await db.query(`UPDATE platform.capability SET state = 'paused' WHERE id = 'report.executive'`);
    try {
      const listed = (await owner.get('/farm/reports/schedules')).data.find((x) => x.id === exec1);
      assert.equal(listed?.run_state, 'paused');
      assert.equal((await manager.del(`/farm/reports/schedule/${exec1}`)).status, 200);
      assert.ok(!ids(await owner.get('/farm/reports/schedules')).includes(exec1));
    } finally { await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = 'report.executive'`); }
  });

  test('a viewer sees them but cannot stop one', async () => {
    assert.ok(ids(await viewer.get('/farm/reports/schedules')).includes(field2));
    assert.equal((await viewer.del(`/farm/reports/schedule/${field2}`)).status, 403);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.report_schedule WHERE id = $1', [field2])).n, 1);
  });

  test('another customer cannot stop one, nor learn that it exists', async () => {
    assert.equal((await rival.del(`/farm/reports/schedule/${field2}`)).status, 404);
    assert.equal((await owner.del(`/farm/reports/schedule/${rivalSchedule}`)).status, 404);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.report_schedule WHERE id = ANY($1)', [[field2, rivalSchedule]])).n, 2);
  });

  test('someone limited to one supplier sees and stops only their supplier\'s', async () => {
    // A whole-account schedule on their own supplier's farm, and another supplier's account schedule.
    const whole = await schedule(tenant, f1, 'executive-monthly', owner.id);
    const theirs = await schedule(tenant, null, 'attention', null, s2);
    try {
      assert.deepEqual(ids(await limited.get('/farm/reports/schedules')).sort(), [field1, part].sort());
      assert.deepEqual(ids(await limitedViewer.get('/farm/reports/schedules')).sort(), [field1, part].sort());
      for (const id of [field2, whole, theirs]) assert.equal((await limited.del(`/farm/reports/schedule/${id}`)).status, 404, id);
      assert.equal((await limitedViewer.del(`/farm/reports/schedule/${part}`)).status, 403, 'a limited viewer cannot stop one either');
      assert.equal((await one('SELECT count(*)::int AS n FROM farm.report_schedule WHERE id = ANY($1)', [[field2, whole, theirs, part]])).n, 4);
      assert.equal((await limited.del(`/farm/reports/schedule/${part}`)).status, 200);
    } finally { await db.query('DELETE FROM farm.report_schedule WHERE id = ANY($1)', [[whole, theirs]]); }
  });

  test('stopping twice: the second time it is gone', async () => {
    assert.equal((await owner.del(`/farm/reports/schedule/${field2}`)).status, 200);
    assert.equal((await owner.del(`/farm/reports/schedule/${field2}`)).status, 404);
  });

  test('stopping keeps every report already made', async () => {
    assert.equal((await owner.del(`/farm/reports/schedule/${field1}`)).status, 200);
    assert.deepEqual(ids(await owner.get('/farm/reports')), mine);
  });
});
