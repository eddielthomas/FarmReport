// Suppliers and sourcing regions through the API: add, rename, delete only when unused,
// and who may: roles, other customers, people limited to one supplier, the switch.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

// This feature calls no outside service. Nothing else here may reach one either.
Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/' });
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];

const CAP = 'buyer-portfolio';
const LIST = '/farm/supplier-admin';
const SUP = '/farm/supplier-admin/suppliers';
const REG = '/farm/supplier-admin/regions';

let owner; let manager; let viewer; let limited; let limitedViewer; let rival;
let prairie; let iowa; let limitedCo; let rivalRegion; let rivalSupplier;

const state = (s) => db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', [s, CAP]);
const inPlan = () => db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [CAP]);
// Everything about the demo buyer's suppliers and regions, to show that nothing changed.
const snapshot = (tenant = owner.tenant) => all(
  `SELECT 's' AS k, id, name, sourcing_region_id::text AS region, updated_at::text AS at FROM farm.supplier WHERE tenant_id = $1
   UNION ALL SELECT 'r', id, name, NULL, NULL FROM farm.sourcing_region WHERE tenant_id = $1 ORDER BY 1, 3`, [tenant]);
const supplierRow = (id) => one('SELECT name, sourcing_region_id AS region_id FROM farm.supplier WHERE id = $1', [id]);
const ok = (r, status = 200) => { assert.equal(r.status, status, r.text); return r.data; };
const settle = () => new Promise((r) => setTimeout(r, 400));   // the audit trail is written after the answer

before(async () => {
  await start();
  [owner, manager, viewer, limited, limitedViewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'),
    login('viewer', 'demo-buyer'), login('manager-s1', 'demo-buyer'), login('viewer-s1', 'demo-buyer'), login('owner', 'acme-produce')]);
  ({ id: prairie } = await one(`SELECT id FROM farm.supplier WHERE tenant_id = $1 AND name = 'Prairie Grain Cooperative'`, [owner.tenant]));
  ({ id: iowa } = await one(`SELECT id FROM farm.sourcing_region WHERE tenant_id = $1 AND name = 'Central Iowa'`, [owner.tenant]));
  ({ id: limitedCo } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Limited Co') RETURNING id`, [owner.tenant]));
  for (const who of [limited, limitedViewer]) await db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [who.id, limitedCo]);
  ({ id: rivalRegion } = await one(`INSERT INTO farm.sourcing_region (tenant_id, name) VALUES ($1, 'Their Region') RETURNING id`, [rival.tenant]));
  ({ id: rivalSupplier } = await one(`INSERT INTO farm.supplier (tenant_id, name, sourcing_region_id) VALUES ($1, 'Their Supplier', $2) RETURNING id`, [rival.tenant, rivalRegion]));
});
after(stop);
beforeEach(async () => {
  await state('on'); await inPlan();
  await db.query('DELETE FROM farm.report_schedule WHERE tenant_id = $1 AND supplier_id IS NOT NULL', [owner.tenant]);
  await db.query(`DELETE FROM iam.user_profile WHERE tenant_id = $1 AND email LIKE 'gone-%@supplier-admin.test'`, [owner.tenant]);
  await db.query('DELETE FROM farm.supplier WHERE tenant_id = $1 AND NOT id = ANY($2)', [owner.tenant, [prairie, limitedCo]]);
  await db.query('DELETE FROM farm.sourcing_region WHERE tenant_id = $1 AND id <> $2', [owner.tenant, iowa]);
  await db.query(`UPDATE farm.supplier SET name = 'Prairie Grain Cooperative', sourcing_region_id = $2 WHERE id = $1`, [prairie, iowa]);
  await db.query(`UPDATE farm.supplier SET name = 'Limited Co', sourcing_region_id = NULL WHERE id = $1`, [limitedCo]);
  await db.query(`UPDATE farm.sourcing_region SET name = 'Central Iowa' WHERE id = $1`, [iowa]);
});

describe('the list', () => {
  test('every supplier and region, with what uses each', async () => {
    const d = ok(await manager.get(LIST));
    assert.deepEqual(d.cut, { suppliers: false, regions: false });
    assert.deepEqual(d.suppliers.map((s) => [s.name, s.region_name, s.farms, s.people, s.removed_people, s.schedules]), [
      ['Limited Co', null, 0, 2, 0, 0],
      ['Prairie Grain Cooperative', 'Central Iowa', 1, 0, 0, 0]]);
    assert.deepEqual(d.regions.map((r) => [r.name, r.suppliers]), [['Central Iowa', 1]]);
  });
  test('a viewer sees the suppliers and their farms, not who is limited to which or the schedules', async () => {
    const d = ok(await viewer.get(LIST));
    assert.deepEqual(d.suppliers.map((s) => [s.name, s.farms]), [['Limited Co', 0], ['Prairie Grain Cooperative', 1]]);
    for (const s of d.suppliers) for (const k of ['people', 'removed_people', 'schedules']) assert.ok(!(k in s), `${s.name} ${k}`);
  });
});

describe('adding and renaming', () => {
  test('a region, then a supplier in it; listed and seen by the rest of the product', async () => {
    const r = ok(await owner.post(REG, { name: '  Northern   Plains ' }), 201);
    assert.equal(r.name, 'Northern Plains');
    const s = ok(await manager.post(SUP, { name: 'River Bend Growers', region_id: r.id }), 201);
    assert.deepEqual([s.name, s.region_id], ['River Bend Growers', r.id]);
    const d = ok(await owner.get(LIST));
    assert.deepEqual(d.suppliers.find((x) => x.id === s.id), { id: s.id, name: 'River Bend Growers', region_id: r.id, region_name: 'Northern Plains', farms: 0, people: 0, removed_people: 0, schedules: 0 });
    assert.deepEqual(d.regions.find((x) => x.id === r.id), { id: r.id, name: 'Northern Plains', suppliers: 1 });
    // A farm can now be put with it.
    assert.equal((await owner.post('/farm/farms', { name: 'River farm', supplier_id: s.id })).status, 201);
    const listed = ok(await viewer.get('/farm/portfolio/suppliers'));
    assert.ok(listed.some((x) => x.supplier_name === 'River Bend Growers' && x.region_name === 'Northern Plains'));
    await db.query(`DELETE FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'River farm'`, [owner.tenant]);
  });
  test('a supplier needs no region', async () => {
    const s = ok(await owner.post(SUP, { name: 'Lone Grower' }), 201);
    assert.equal(s.region_id, null);
  });
  test('a name already used is refused, whatever its capitals or spacing; nothing is added', async () => {
    const was = await snapshot();
    for (const [path, name] of [[SUP, 'prairie  grain COOPERATIVE'], [SUP, 'limited co'], [REG, 'CENTRAL IOWA']]) {
      const r = await owner.post(path, { name });
      assert.deepEqual([r.status, r.json.error], [409, 'name_taken'], `${path} ${name}`);
    }
    assert.deepEqual(await snapshot(), was);
  });
  test('a supplier and a region may share a name', async () => {
    ok(await owner.post(REG, { name: 'Limited Co' }), 201);
  });
  test('rename, move to a region and out of it; the same change again changes nothing', async () => {
    const north = ok(await owner.post(REG, { name: 'Northern Plains' }), 201);
    let d = ok(await manager.put(`${SUP}/${limitedCo}`, { name: 'Limited Company', region_id: north.id }));
    assert.deepEqual([d.name, d.region_id, d.changed], ['Limited Company', north.id, true]);
    const was = await snapshot();
    d = ok(await manager.put(`${SUP}/${limitedCo}`, { name: 'Limited Company', region_id: north.id }));
    assert.equal(d.changed, false);
    assert.deepEqual(await snapshot(), was, 'not even the time it was changed');
    d = ok(await manager.put(`${SUP}/${limitedCo}`, { region_id: null }));
    assert.deepEqual([d.name, d.region_id, d.changed], ['Limited Company', null, true]);
    d = ok(await owner.put(`${SUP}/${limitedCo}`, { name: 'limited company' }));
    assert.deepEqual([d.name, d.changed], ['limited company', true], 'its own name in other capitals is not taken');
    d = ok(await owner.put(`${REG}/${north.id}`, { name: 'High Plains' }));
    assert.deepEqual([d.name, d.changed], ['High Plains', true]);
    assert.equal(ok(await owner.put(`${REG}/${north.id}`, { name: 'High Plains' })).changed, false);
    assert.deepEqual(await supplierRow(limitedCo), { name: 'limited company', region_id: null });
  });
  test('renaming to another\'s name is refused', async () => {
    const north = ok(await owner.post(REG, { name: 'Northern Plains' }), 201);
    const was = await snapshot();
    assert.deepEqual([(await owner.put(`${SUP}/${limitedCo}`, { name: 'Prairie Grain Cooperative' })).json.error], ['name_taken']);
    assert.deepEqual([(await owner.put(`${REG}/${north.id}`, { name: 'central iowa' })).json.error], ['name_taken']);
    assert.deepEqual(await snapshot(), was);
  });
  test('bad input is refused with 400 and changes nothing', async () => {
    const was = await snapshot();
    const cases = [
      [SUP, 'post', {}, 'name_required'], [SUP, 'post', { name: '' }, 'name_required'], [SUP, 'post', { name: 7 }, 'name_invalid'],
      [SUP, 'post', { name: '=HYPERLINK("x")' }, 'name_invalid'], [SUP, 'post', { name: 'x'.repeat(201) }, 'name_too_long'],
      // A formula hidden behind a control character or a direction mark, which tidying would strip.
      [SUP, 'post', { name: '\u0001=SUM(1)' }, 'name_invalid'], [SUP, 'post', { name: '\u202a=HYPERLINK("x")' }, 'name_invalid'],
      [REG, 'post', { name: '\u0007+cmd' }, 'name_invalid'], [`${REG}/${iowa}`, 'put', { name: '\u202e@SUM(1)' }, 'name_invalid'],
      [`${SUP}/${limitedCo}`, 'put', { name: '\u007f-2+3' }, 'name_invalid'],
      [SUP, 'post', { name: 'A', region_id: 'nope' }, 'region_invalid'], [SUP, 'post', 5, 'invalid_body'], [SUP, 'post', ['A'], 'invalid_body'],
      [SUP, 'post', 'A', 'invalid_body'], [SUP, 'post', null, 'invalid_body'],
      [`${SUP}/${limitedCo}`, 'put', {}, 'nothing_to_change'], [`${SUP}/${limitedCo}`, 'put', { name: '  ' }, 'name_required'],
      [`${SUP}/${limitedCo}`, 'put', { region_id: 3 }, 'region_invalid'], [`${SUP}/${limitedCo}`, 'put', 'x', 'invalid_body'],
      [REG, 'post', { name: null }, 'name_required'], [REG, 'post', 12, 'invalid_body'], [`${REG}/${iowa}`, 'put', {}, 'name_required'],
    ];
    for (const [path, verb, body, error] of cases) {
      const r = await owner[verb](path, body);
      assert.deepEqual([r.status, r.json?.error], [400, error], `${verb} ${path} ${JSON.stringify(body)}`);
    }
    // A region that is not the account's, or does not exist.
    for (const id of [rivalRegion, '00000000-0000-4000-8000-000000000000']) {
      assert.deepEqual([(await owner.post(SUP, { name: 'New', region_id: id })).json.error], ['unknown_region']);
      assert.deepEqual([(await owner.put(`${SUP}/${limitedCo}`, { region_id: id })).json.error], ['unknown_region']);
    }
    // Not an id at all: no such page.
    assert.equal((await owner.put(`${SUP}/not-an-id`, { name: 'x' })).status, 404);
    assert.equal((await owner.del(`${REG}/123`)).status, 404);
    assert.deepEqual(await snapshot(), was);
  });
  test('the same name sent twice at the same moment is added once', async () => {
    const rs = await Promise.all([owner.post(SUP, { name: 'Twin Farms' }), manager.post(SUP, { name: 'twin farms' }), owner.post(SUP, { name: 'Twin  Farms' })]);
    const codes = rs.map((r) => r.status).sort();
    assert.equal(codes.filter((s) => s === 201).length, 1, codes.join(' '));
    for (const r of rs) if (r.status !== 201) assert.ok(r.status === 409 && ['name_taken', 'busy_try_again'].includes(r.json.error), r.text);
    assert.equal((await one(`SELECT count(*)::int AS n FROM farm.supplier WHERE tenant_id = $1 AND lower(name) LIKE 'twin%'`, [owner.tenant])).n, 1);
  });
  test('each change is in the audit trail, without names', async () => {
    const { since } = await one('SELECT clock_timestamp() AS since');
    const r = ok(await owner.post(REG, { name: 'Audit Region' }), 201);
    const s = ok(await manager.post(SUP, { name: 'Audit Supplier', region_id: r.id }), 201);
    ok(await manager.put(`${SUP}/${s.id}`, { name: 'Audit Supplier Two' }));
    ok(await manager.del(`${SUP}/${s.id}`));
    ok(await owner.del(`${REG}/${r.id}`));
    await settle();
    const log = await all(`SELECT action, actor_id, resource_id::text AS id, payload FROM iam.audit_event WHERE action LIKE 'farm.supplier_admin.%' AND created_at >= $1 ORDER BY created_at`, [since]);
    assert.deepEqual(log.map((a) => [a.action, a.actor_id, a.id]), [
      ['farm.supplier_admin.region_added', owner.id, r.id], ['farm.supplier_admin.supplier_added', manager.id, s.id],
      ['farm.supplier_admin.supplier_changed', manager.id, s.id], ['farm.supplier_admin.supplier_deleted', manager.id, s.id],
      ['farm.supplier_admin.region_deleted', owner.id, r.id]]);
    assert.ok(!JSON.stringify(log).includes('Audit Supplier'), 'names stay out of the trail');
  });
});

describe('deleting', () => {
  test('a supplier nothing uses is deleted; a second time it is not there', async () => {
    const s = ok(await owner.post(SUP, { name: 'Short Lived', region_id: iowa }), 201);
    assert.deepEqual(ok(await owner.del(`${SUP}/${s.id}`)), { id: s.id, deleted: true });
    assert.equal(await supplierRow(s.id), undefined);
    assert.equal((await owner.del(`${SUP}/${s.id}`)).status, 404);
  });
  test('a supplier with farms is refused, with how many; nothing changes', async () => {
    const was = await snapshot();
    const farms = await all('SELECT id FROM farm.farm_profile WHERE supplier_id = $1 ORDER BY id', [prairie]);
    const r = await owner.del(`${SUP}/${prairie}`);
    assert.deepEqual([r.status, r.json.error, r.json.in_use], [409, 'supplier_in_use', { farms: 1, people: 0, schedules: 0, removed_people: 0 }]);
    assert.deepEqual(await snapshot(), was);
    assert.deepEqual(await all('SELECT id FROM farm.farm_profile WHERE supplier_id = $1 ORDER BY id', [prairie]), farms, 'the farm keeps its supplier');
  });
  test('a supplier that people are limited to is refused', async () => {
    const r = await manager.del(`${SUP}/${limitedCo}`);
    assert.deepEqual([r.status, r.json.error, r.json.in_use], [409, 'supplier_in_use', { farms: 0, people: 2, schedules: 0, removed_people: 0 }]);
    assert.ok(await supplierRow(limitedCo));
  });
  test('a supplier with a running report schedule is refused; a stopped one does not count', async () => {
    const s = ok(await owner.post(SUP, { name: 'Scheduled' }), 201);
    const { id: sch } = await one(`INSERT INTO farm.report_schedule (tenant_id, farm_id, report_type, cadence, active, supplier_id)
                                   VALUES ($1, NULL, 'field', 'weekly', true, $2) RETURNING id`, [owner.tenant, s.id]);
    const r = await owner.del(`${SUP}/${s.id}`);
    assert.deepEqual([r.status, r.json.in_use], [409, { farms: 0, people: 0, schedules: 1, removed_people: 0 }]);
    await db.query('UPDATE farm.report_schedule SET active = false WHERE id = $1', [sch]);
    ok(await owner.del(`${SUP}/${s.id}`));
  });
  test('a supplier that people removed from the team were limited to is refused, and they keep their limit', async () => {
    // Clearing it would let them see every supplier if they were made active again.
    const s = ok(await owner.post(SUP, { name: 'Former Partner' }), 201);
    const { id: gone } = await one(`INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, status, supplier_id)
                                    VALUES ($1, 'gone-1@supplier-admin.test', 'Gone', '{farm:view}', 'inactive', $2) RETURNING id`, [owner.tenant, s.id]);
    const listed = ok(await owner.get(LIST)).suppliers.find((x) => x.id === s.id);
    assert.deepEqual([listed.people, listed.removed_people], [0, 1]);
    const r = await owner.del(`${SUP}/${s.id}`);
    assert.deepEqual([r.status, r.json.error, r.json.in_use], [409, 'supplier_in_use', { farms: 0, people: 0, schedules: 0, removed_people: 1 }]);
    assert.ok(await supplierRow(s.id));
    assert.deepEqual(await one('SELECT status, supplier_id FROM iam.user_profile WHERE id = $1', [gone]), { status: 'inactive', supplier_id: s.id });
  });
  test('a region with suppliers is refused; an empty one is deleted', async () => {
    const r = await owner.del(`${REG}/${iowa}`);
    assert.deepEqual([r.status, r.json.error, r.json.in_use], [409, 'region_in_use', { suppliers: 1 }]);
    assert.equal((await supplierRow(prairie)).region_id, iowa, 'the supplier keeps its region');
    const empty = ok(await owner.post(REG, { name: 'Empty Region' }), 201);
    assert.deepEqual(ok(await manager.del(`${REG}/${empty.id}`)), { id: empty.id, deleted: true });
    assert.equal((await manager.del(`${REG}/${empty.id}`)).status, 404);
  });
});

// Something is pointed at the row in another transaction while the delete runs. The delete
// must wait for it and then refuse, never quietly clear the link or fail with a 500.
describe('deleting while something starts using it', () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function race(change, params, path) {
    const c = await harness.db.connect();
    try {
      await c.query('BEGIN');
      await c.query(change, params);
      const pending = owner.del(path);
      await wait(700);
      await c.query('COMMIT');
      return await pending;
    } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; } finally { c.release(); }
  }
  test('a farm moved to the supplier: refused, and the farm keeps it', async () => {
    const s = ok(await owner.post(SUP, { name: 'Racing Farm Co' }), 201);
    const { id: farm } = ok(await owner.post('/farm/farms', { name: 'Race farm' }), 201);
    try {
      const r = await race('UPDATE farm.farm_profile SET supplier_id = $2 WHERE id = $1', [farm, s.id], `${SUP}/${s.id}`);
      assert.deepEqual([r.status, r.json.error, r.json.in_use?.farms], [409, 'supplier_in_use', 1], r.text);
      assert.equal((await one('SELECT supplier_id FROM farm.farm_profile WHERE id = $1', [farm])).supplier_id, s.id);
    } finally { await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [farm]); }
  });
  test('a person limited to the supplier: refused with a reason, not an error', async () => {
    const s = ok(await owner.post(SUP, { name: 'Racing People Co' }), 201);
    const { id: who } = await one(`INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, status)
                                   VALUES ($1, 'gone-race@supplier-admin.test', 'Racer', '{farm:view}', 'active') RETURNING id`, [owner.tenant]);
    const r = await race('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [who, s.id], `${SUP}/${s.id}`);
    assert.deepEqual([r.status, r.json.error, r.json.in_use?.people], [409, 'supplier_in_use', 1], r.text);
    assert.equal((await one('SELECT supplier_id FROM iam.user_profile WHERE id = $1', [who])).supplier_id, s.id);
  });
  test('a supplier moved into the region: refused, and the supplier keeps it', async () => {
    const r0 = ok(await owner.post(REG, { name: 'Racing Region' }), 201);
    const r = await race('UPDATE farm.supplier SET sourcing_region_id = $2 WHERE id = $1', [limitedCo, r0.id], `${REG}/${r0.id}`);
    assert.deepEqual([r.status, r.json.error, r.json.in_use?.suppliers], [409, 'region_in_use', 1], r.text);
    assert.equal((await supplierRow(limitedCo)).region_id, r0.id);
  });
});

describe('who may', () => {
  test('a viewer may read the list but change nothing', async () => {
    const extra = ok(await owner.post(REG, { name: 'Spare Region' }), 201);
    const was = await snapshot();
    ok(await viewer.get(LIST));
    for (const [verb, path, body] of [['post', SUP, { name: 'V' }], ['put', `${SUP}/${limitedCo}`, { name: 'V' }], ['del', `${SUP}/${limitedCo}`],
      ['post', REG, { name: 'V' }], ['put', `${REG}/${extra.id}`, { name: 'V' }], ['del', `${REG}/${extra.id}`]]) {
      const r = await viewer[verb](path, body);
      assert.equal(r.status, 403, `${verb} ${path}`);
    }
    assert.deepEqual(await snapshot(), was);
  });
  test('staff working in the account may read, add and delete', async () => {
    const staff = await login('admin', 'demo-buyer');
    const d = ok(await staff.get(LIST));
    assert.ok(d.suppliers.every((s) => 'people' in s), 'staff see the counts');
    const s = ok(await staff.post(SUP, { name: 'Staff Added' }), 201);
    ok(await staff.del(`${SUP}/${s.id}`));
  });
  test('people limited to one supplier are refused every route, even their own supplier, and nothing changes', async () => {
    const was = await snapshot();
    for (const who of [limited, limitedViewer]) {
      for (const [verb, path, body] of [['get', LIST], ['post', SUP, { name: 'L' }], ['put', `${SUP}/${limitedCo}`, { name: 'L' }], ['del', `${SUP}/${limitedCo}`],
        ['post', REG, { name: 'L' }], ['put', `${REG}/${iowa}`, { name: 'L' }], ['del', `${REG}/${iowa}`]]) {
        const r = await who[verb](path, body);
        assert.equal(r.status, 403, `${verb} ${path}`);
        // The manager reaches the feature's own check; the viewer is stopped by role first.
        if (who === limited || verb === 'get') assert.equal(r.json.error, 'whole_account_only', `${verb} ${path}`);
      }
    }
    assert.deepEqual(await snapshot(), was);
  });
  test('another customer gets 404 on every route with our ids, and never sees our names', async () => {
    const was = await snapshot();
    for (const [verb, path, body] of [['put', `${SUP}/${prairie}`, { name: 'Taken' }], ['del', `${SUP}/${limitedCo}`],
      ['put', `${REG}/${iowa}`, { name: 'Taken' }], ['del', `${REG}/${iowa}`]]) {
      assert.equal((await rival[verb](path, body)).status, 404, `${verb} ${path}`);
    }
    assert.deepEqual([(await rival.post(SUP, { name: 'X', region_id: iowa })).json.error], ['unknown_region']);
    assert.deepEqual([(await rival.put(`${SUP}/${rivalSupplier}`, { region_id: iowa })).json.error], ['unknown_region']);
    const theirs = ok(await rival.get(LIST));
    assert.ok(!JSON.stringify(theirs).includes('Prairie') && !JSON.stringify(theirs).includes('Central Iowa'));
    assert.ok(theirs.suppliers.some((s) => s.id === rivalSupplier));
    // Our names are free for them, and theirs for us.
    ok(await rival.post(SUP, { name: 'Prairie Grain Cooperative' }), 201);
    ok(await owner.post(SUP, { name: 'Their Supplier' }), 201);
    assert.deepEqual((await snapshot()).filter((r) => r.name !== 'Their Supplier'), was);
    await db.query(`DELETE FROM farm.supplier WHERE tenant_id = $1 AND name = 'Prairie Grain Cooperative'`, [rival.tenant]);
  });
  test('switched off: refused, and nothing is added. Paused: the list still reads. Out of the plan: refused', async () => {
    const was = await snapshot();
    for (const s of ['planned', 'retired']) {
      await state(s);
      for (const [verb, path, body] of [['get', LIST], ['post', SUP, { name: 'Off' }], ['post', REG, { name: 'Off' }], ['del', `${REG}/${iowa}`]]) {
        const r = await owner[verb](path, body);
        assert.deepEqual([r.status, r.json.error], [403, 'feature_not_available'], `${s} ${verb} ${path}`);
      }
    }
    await state('paused');
    ok(await owner.get(LIST));
    assert.equal((await owner.post(SUP, { name: 'Paused' })).status, 403);
    assert.equal((await owner.put(`${SUP}/${limitedCo}`, { name: 'Paused' })).status, 403);
    await state('on');
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = $1`, [CAP]);
    assert.deepEqual([(await owner.post(SUP, { name: 'No plan' })).json.error], ['feature_not_in_plan']);
    await inPlan();
    assert.deepEqual(await snapshot(), was);
  });
});
