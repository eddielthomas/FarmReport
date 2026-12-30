// Farm details (features/farm-settings): renaming a farm, its crops and its supplier.
// In the demo buyer: supplier S1 has the demo farm, S2 a second farm. `limited` is a
// manager and `looker` a viewer, both limited to S1. `rival` is another customer.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Nothing here may reach an outside service.
Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/' });
const harness = await import('./harness.mjs');
const { start, stop, login, raw, square } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];

const CAPS = ['farm-setup'];
const state = (s) => harness.db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, CAPS]);
const url = (f) => `/farm/farms/${f}/details`;
const farm = (id) => one('SELECT name, crops, supplier_id, updated_at FROM farm.farm_profile WHERE id = $1', [id]);

let owner; let manager; let viewer; let limited; let looker; let rival;
let tenant; let s1; let s2; let rivalSupplier; let f1; let f2; let rivalFarm;

before(async () => {
  await start();
  await state('on');
  for (const id of CAPS) await harness.db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  [owner, manager, viewer, limited, looker, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'),
    login('manager-s1', 'demo-buyer'), login('viewer-s1', 'demo-buyer'), login('owner', 'acme-produce')]);
  tenant = owner.tenant;
  ({ id: s1 } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Supplier one') RETURNING id`, [tenant]));
  ({ id: s2 } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Supplier two') RETURNING id`, [tenant]));
  ({ id: rivalSupplier } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Their supplier') RETURNING id`, [rival.tenant]));
  ({ id: f1 } = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [tenant]));
  await harness.db.query(`UPDATE farm.farm_profile SET supplier_id = $2, crops = '{corn}' WHERE id = $1`, [f1, s1]);
  const made = await owner.post('/farm/farms', { name: 'Second farm', supplier_id: s2, boundaries: square(-93.4, 42.2) });
  assert.equal(made.status, 201, made.text);
  f2 = made.data.id;
  for (const who of [limited, looker]) await harness.db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [who.id, s1]);
  ({ id: rivalFarm } = await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Their farm') RETURNING id`, [rival.tenant]));
});
after(stop);

describe('reading the details', () => {
  test('an owner sees the name, crops, supplier and every supplier to choose from', async () => {
    const r = await owner.get(url(f1));
    assert.equal(r.status, 200, r.text);
    assert.equal(typeof r.data.name, 'string');
    assert.deepEqual(r.data.crops, ['corn']);
    assert.deepEqual(r.data.supplier, { id: s1, name: 'Supplier one' });
    const ours = (await all('SELECT id FROM farm.supplier WHERE tenant_id = $1', [tenant])).map((s) => s.id).sort();
    assert.deepEqual(r.data.suppliers.map((s) => s.id).sort(), ours);
    assert.ok(ours.includes(s1) && ours.includes(s2) && !ours.includes(rivalSupplier));
    assert.equal(r.data.may_move, true);
  });

  test('missing stays missing: a farm with no supplier and no crops says so, nothing is filled in', async () => {
    const { id } = await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Bare farm') RETURNING id`, [tenant]);
    const r = await owner.get(url(id));
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.supplier, null);
    assert.deepEqual(r.data.crops, []);
    await harness.db.query('DELETE FROM farm.farm_profile WHERE id = $1', [id]);
  });

  test('a viewer cannot use the panel', async () => {
    assert.equal((await viewer.get(url(f1))).status, 403);
    assert.equal((await looker.get(url(f1))).status, 403);
  });

  test('without signing in: refused', async () => {
    const r = await raw('GET', url(f1));
    assert.ok([401, 403].includes(r.status), String(r.status));
  });
});

describe('changing them', () => {
  test('a manager renames a farm and changes its crops; the farm page shows it', async () => {
    const r = await manager.put(url(f1), { name: '  North   farm ', crops: ['Corn', 'Soybean', 'corn'] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.changed, ['name', 'crops']);
    assert.equal(r.data.name, 'North farm');
    assert.deepEqual(r.data.crops, ['corn', 'soybean']);
    const after = await farm(f1);
    assert.equal(after.name, 'North farm');
    assert.deepEqual(after.crops, ['corn', 'soybean']);
    assert.equal(after.supplier_id, s1);
    assert.equal((await owner.get(`/farm/farms/${f1}`)).data.name, 'North farm');
  });

  test('saving the same again changes nothing, not even the time it was changed', async () => {
    const was = await farm(f1);
    const r = await manager.put(url(f1), { name: 'North farm', crops: ['corn', 'soybean'], supplier_id: s1 });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.changed, []);
    assert.deepEqual(await farm(f1), was);
  });

  test('an owner moves a farm to another supplier, and to none', async () => {
    let r = await owner.put(url(f2), { supplier_id: s1 });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.changed, ['supplier']);
    assert.deepEqual(r.data.supplier, { id: s1, name: 'Supplier one' });
    r = await owner.put(url(f2), { supplier_id: null });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.supplier, null);
    assert.equal((await farm(f2)).supplier_id, null);
    r = await owner.put(url(f2), { supplier_id: s2 });
    assert.equal(r.status, 200, r.text);
    assert.equal((await farm(f2)).supplier_id, s2);
  });

  test('a crop list can be emptied', async () => {
    const r = await owner.put(url(f2), { crops: [] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual((await farm(f2)).crops, []);
  });

  test('a supplier that is not this customer\'s is refused, and nothing changes', async () => {
    const was = await farm(f2);
    for (const id of [randomUUID(), rivalSupplier]) {
      const r = await owner.put(url(f2), { name: 'Moved', supplier_id: id });
      assert.equal(r.status, 400, r.text);
      assert.equal(r.json.error, 'unknown_supplier');
    }
    assert.deepEqual(await farm(f2), was);
  });

  test('a viewer cannot change anything', async () => {
    const was = await farm(f1);
    for (const who of [viewer, looker]) {
      const r = await who.put(url(f1), { name: 'Viewer was here' });
      assert.equal(r.status, 403, r.text);
    }
    assert.deepEqual(await farm(f1), was);
  });
});

describe('bad input is refused and nothing changes', () => {
  const cases = [
    ['the outline', { boundaries: square(-93, 42) }, 'unknown_field'],
    ['the status', { status: 'archived' }, 'unknown_field'],
    ['another customer', { tenant_id: randomUUID() }, 'unknown_field'],
    ['an empty name', { name: '   ' }, 'invalid_name'],
    ['a long name', { name: 'x'.repeat(121) }, 'invalid_name'],
    ['a name of invisible characters', { name: '\u200b' }, 'invalid_name'],
    ['a name that reverses its text', { name: 'Farm \u202Egnirps\u202C' }, 'invalid_name'],
    ['a crop with a comma', { crops: ['corn, wheat'] }, 'invalid_crops'],
    ['a crop of invisible characters', { crops: ['\u200b'] }, 'invalid_crops'],
    ['crops as text', { crops: 'corn' }, 'invalid_crops'],
    ['too many crops', { crops: Array.from({ length: 21 }, (_, i) => `crop ${i}`) }, 'invalid_crops'],
    ['a supplier that is not an id', { supplier_id: 'Supplier two' }, 'invalid_supplier'],
    ['nothing at all', {}, 'nothing_to_change'],
    ['a list', [], 'invalid_body'],
  ];
  for (const [what, body, error] of cases) {
    test(what, async () => {
      const was = await farm(f1);
      const r = await owner.put(url(f1), body);
      assert.equal(r.status, 400, r.text);
      assert.equal(r.json.error, error);
      assert.deepEqual(await farm(f1), was);
    });
  }

  test('a body that is not JSON', async () => {
    const r = await fetch(`http://127.0.0.1:${harness.PORT}/api/v1${url(f1)}`, {
      method: 'PUT', headers: { authorization: `Bearer ${owner.token}`, 'x-tenant-id': owner.tenant, 'content-type': 'application/json' }, body: '{name',
    });
    assert.equal(r.status, 400);
  });

  test('an address that is not a farm id finds nothing', async () => {
    assert.equal((await owner.put('/farm/farms/not-a-farm/details', { name: 'A' })).status, 404);
    assert.equal((await owner.put(url(randomUUID()), { name: 'A' })).status, 404);
  });
});

describe('another customer', () => {
  test('gets 404 on every route, and nothing changes', async () => {
    const was = await farm(f1);
    assert.equal((await rival.get(url(f1))).status, 404);
    assert.equal((await rival.put(url(f1), { name: 'Taken' })).status, 404);
    assert.equal((await rival.put(url(f1), { supplier_id: rivalSupplier })).status, 404);
    assert.deepEqual(await farm(f1), was);
  });

  test('and cannot move their own farm to our supplier', async () => {
    const r = await rival.put(url(rivalFarm), { supplier_id: s1 });
    assert.equal(r.status, 400, r.text);
    assert.equal((await one('SELECT supplier_id FROM farm.farm_profile WHERE id = $1', [rivalFarm])).supplier_id, null);
  });
});

describe('a person limited to one supplier', () => {
  test('sees only their own supplier and is told they cannot move the farm', async () => {
    const r = await limited.get(url(f1));
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.supplier, { id: s1, name: 'Supplier one' });
    assert.deepEqual(r.data.suppliers, []);
    assert.equal(r.data.may_move, false);
  });

  test('may rename their supplier\'s farm and change its crops', async () => {
    const r = await limited.put(url(f1), { name: 'North farm by S1', crops: ['wheat'], supplier_id: s1 });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.changed, ['name', 'crops']);
    assert.equal((await farm(f1)).name, 'North farm by S1');
  });

  test('may not move it to another supplier or to none, whatever else is asked', async () => {
    const was = await farm(f1);
    for (const supplier_id of [s2, null, randomUUID(), rivalSupplier]) {
      const r = await limited.put(url(f1), { name: 'Moved away', supplier_id });
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.error, 'farm_must_stay_with_your_supplier');
    }
    assert.deepEqual(await farm(f1), was);
  });

  test('gets 404 for the other supplier\'s farm, and cannot claim it', async () => {
    const was = await farm(f2);
    assert.equal((await limited.get(url(f2))).status, 404);
    assert.equal((await limited.put(url(f2), { name: 'Mine now' })).status, 404);
    assert.equal((await limited.put(url(f2), { supplier_id: s1 })).status, 404);
    assert.deepEqual(await farm(f2), was);
  });
});

describe('the audit log', () => {
  const audits = () => all(
    `SELECT payload FROM iam.audit_event WHERE tenant_id = $1 AND action = 'farm.profile.details' AND resource_id::text = $2 ORDER BY created_at`, [tenant, f2]);
  // The log is written after the answer is sent, so wait for it a little.
  const settle = async (n) => { for (let i = 0; i < 40; i += 1) { if ((await audits()).length >= n) break; await new Promise((r) => setTimeout(r, 50)); } return audits(); };

  test('a change is logged once with the old and new values; saving it again logs nothing', async () => {
    const was = (await audits()).length;
    const old = (await farm(f2)).name;
    const r = await owner.put(url(f2), { name: 'Audited farm' });
    assert.equal(r.status, 200, r.text);
    const rows = await settle(was + 1);
    assert.equal(rows.length, was + 1);
    const { payload } = rows[rows.length - 1];
    assert.deepEqual(payload.before, { name: old });
    assert.deepEqual(payload.after, { name: 'Audited farm' });
    assert.deepEqual((await owner.put(url(f2), { name: 'Audited farm' })).data.changed, []);
    await new Promise((res) => setTimeout(res, 300));
    assert.equal((await audits()).length, was + 1);
  });
});

describe('an account with more suppliers than one list holds', () => {
  let zulu;
  before(async () => {
    await harness.db.query(
      `INSERT INTO farm.supplier (tenant_id, name) SELECT $1, 'A supplier ' || lpad(n::text, 4, '0') FROM generate_series(1, 520) n`, [tenant]);
    ({ id: zulu } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Zulu 50% co') RETURNING id`, [tenant]));
    await harness.db.query('UPDATE farm.farm_profile SET supplier_id = $2 WHERE id = $1', [f2, zulu]);
  });
  after(async () => {
    await harness.db.query('UPDATE farm.farm_profile SET supplier_id = $2 WHERE id = $1', [f2, s2]);
    await harness.db.query(`DELETE FROM farm.supplier WHERE tenant_id = $1 AND (name LIKE 'A supplier %' OR id = $2)`, [tenant, zulu]);
  });

  test('the list says it is cut, and the farm\'s own supplier is always in it, first', async () => {
    const r = await owner.get(url(f2));
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.suppliers_cut, true);
    assert.deepEqual(r.data.suppliers[0], { id: zulu, name: 'Zulu 50% co' });
    assert.equal(r.data.suppliers.filter((x) => x.id === zulu).length, 1);
    assert.ok(r.data.suppliers.length <= 501);
  });

  test('a supplier past the cut can be found by name', async () => {
    let r = await owner.get(`${url(f1)}?find=${encodeURIComponent('zulu')}`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.suppliers, [{ id: zulu, name: 'Zulu 50% co' }]);
    assert.equal(r.data.suppliers_cut, false);
    r = await owner.get(`${url(f1)}?find=${encodeURIComponent('50%')}`);
    assert.deepEqual(r.data.suppliers.map((x) => x.id), [zulu]);
    r = await owner.get(`${url(f1)}?find=${encodeURIComponent('%')}`);
    assert.deepEqual(r.data.suppliers.map((x) => x.id), [zulu], 'a % is a percent sign, not "anything"');
    r = await owner.get(`${url(f1)}?find=${encodeURIComponent('_')}`);
    assert.deepEqual(r.data.suppliers, []);
    r = await owner.get(`${url(f1)}?find=${'x'.repeat(81)}`);
    assert.equal(r.status, 400);
  });

  test('another customer\'s supplier is never found', async () => {
    const r = await owner.get(`${url(f1)}?find=${encodeURIComponent('Their supplier')}`);
    assert.deepEqual(r.data.suppliers, []);
  });

  test('a limited person gets no list, searched or not', async () => {
    const r = await limited.get(`${url(f1)}?find=zulu`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.suppliers, []);
    assert.equal(r.data.suppliers_cut, false);
  });
});

describe('switches', () => {
  test('paused: the details stay readable, nothing can be changed', async () => {
    await state('paused');
    try {
      const was = await farm(f1);
      assert.equal((await owner.get(url(f1))).status, 200);
      assert.equal((await owner.put(url(f1), { name: 'While paused' })).status, 403);
      assert.deepEqual(await farm(f1), was);
    } finally { await state('on'); }
  });

  test('off: refused, and nothing changes', async () => {
    await state('planned');
    try {
      const was = await farm(f1);
      assert.equal((await owner.get(url(f1))).status, 403);
      assert.equal((await owner.put(url(f1), { name: 'While off' })).status, 403);
      assert.deepEqual(await farm(f1), was);
    } finally { await state('on'); }
  });

  test('not in the customer\'s plan: refused', async () => {
    await harness.db.query(`DELETE FROM platform.plan_capability WHERE capability_id = ANY($1)`, [CAPS]);
    try {
      assert.equal((await owner.put(url(f1), { name: 'Not in plan' })).status, 402);
    } finally {
      for (const id of CAPS) await harness.db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
    }
  });
});
