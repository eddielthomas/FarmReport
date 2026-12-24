// Twin store (features/twin-store): the studio's twins and satellite builds on the server.
// In the demo buyer: supplier S1 has the demo farm, S2 a second farm. `limited` is a manager
// limited to S1. `rival` is another customer.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';

// Nothing here may reach an outside service.
Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/' });
const harness = await import('./harness.mjs');
const { start, stop, login, raw, square } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];

const CAPS = ['twin-objects'];
const state = (s) => harness.db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, CAPS]);
const stored = (tenant) => all('SELECT id, farm_id, name, data FROM farm.twin WHERE tenant_id = $1 ORDER BY id', [tenant]);

let owner; let manager; let viewer; let limited; let rival;
let tenant; let f1; let f2; let rivalFarm;
let n = 0;
const twin = (over = {}) => ({
  id: `t_test_${++n}`, farmId: f1, kind: 'barn', name: 'Big barn',
  geometry: { type: 'rect', center: [-93.5, 42.1], widthM: 30, heightM: 15, rotation: 0 },
  data: { category: 'structure', icon: 'x', color: '#8B5A3C', maintenance: [], docs: [], status: { online: false, readings: [] } },
  ...over,
});

before(async () => {
  await start();
  for (const id of CAPS) await harness.db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  await state('on');
  [owner, manager, viewer, limited, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'),
    login('manager-s1', 'demo-buyer'), login('owner', 'acme-produce')]);
  tenant = owner.tenant;
  const { id: s1 } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Supplier one') RETURNING id`, [tenant]);
  const { id: s2 } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Supplier two') RETURNING id`, [tenant]);
  ({ id: f1 } = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [tenant]));
  await harness.db.query('UPDATE farm.farm_profile SET supplier_id = $2 WHERE id = $1', [f1, s1]);
  const made = await owner.post('/farm/farms', { name: 'Second farm', supplier_id: s2, boundaries: square(-93.4, 42.2) });
  assert.equal(made.status, 201, made.text);
  f2 = made.data.id;
  await harness.db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [limited.id, s1]);
  ({ id: rivalFarm } = await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Their farm') RETURNING id`, [rival.tenant]));
});
after(stop);

describe('switched off', () => {
  test('every route is refused and nothing is stored', async () => {
    await state('planned');
    try {
      const t = twin();
      assert.equal((await owner.get('/farm/twins')).status, 403);
      assert.equal((await owner.post('/farm/twins', t)).status, 403);
      assert.equal((await owner.put(`/farm/twins/${t.id}`, t)).status, 403);
      assert.equal((await owner.del(`/farm/twins/${t.id}`)).status, 403);
      assert.equal((await owner.post('/farm/twins/import', { twins: [t] })).status, 403);
      assert.equal((await owner.get('/farm/twin-scans')).status, 403);
      assert.equal((await owner.put('/farm/twin-scans/sj_1', { data: {} })).status, 403);
      assert.equal((await owner.del('/farm/twin-scans/sj_1')).status, 403);
      const up = await owner.post('/farm/twin-scans/import', { jobs: [{ id: 'sj_off', data: {} }] });
      assert.equal(up.status, 403);
      assert.equal(up.json.error, 'feature_not_available');
      assert.deepEqual(await stored(tenant), []);
      assert.equal((await one("SELECT count(*)::int AS n FROM farm.twin_scan_job WHERE id IN ('sj_1', 'sj_off')")).n, 0);
    } finally { await state('on'); }
  });

  test('without signing in: refused', async () => {
    const r = await raw('GET', '/farm/twins');
    assert.ok([401, 403].includes(r.status), String(r.status));
  });
});

describe('twins', () => {
  test('a manager adds one; the whole team sees it, exactly as sent', async () => {
    const t = twin();
    const r = await manager.post('/farm/twins', t);
    assert.equal(r.status, 201, r.text);
    assert.equal(r.data.id, t.id);
    for (const who of [owner, manager, viewer]) {
      const l = await who.get('/farm/twins');
      assert.equal(l.status, 200, l.text);
      const got = l.data.twins.find((x) => x.id === t.id);
      assert.ok(got, 'listed');
      assert.equal(got.farmId, f1);
      assert.deepEqual(got.geometry, t.geometry);
      assert.deepEqual(got.data, t.data);
    }
    const [row] = (await stored(tenant)).filter((x) => x.id === t.id);
    assert.equal(row.farm_id, f1);
  });

  test('adding the same id twice is refused and changes nothing', async () => {
    const t = twin();
    assert.equal((await owner.post('/farm/twins', t)).status, 201);
    const again = await owner.post('/farm/twins', { ...t, name: 'Other' });
    assert.equal(again.status, 409);
    const [row] = (await stored(tenant)).filter((x) => x.id === t.id);
    assert.equal(row.name, 'Big barn');
  });

  test('an owner changes one and deletes it; deleting again is 404', async () => {
    const t = twin();
    await owner.post('/farm/twins', t);
    const u = await owner.put(`/farm/twins/${t.id}`, { ...t, name: 'Hay barn', farmId: null });
    assert.equal(u.status, 200, u.text);
    assert.equal(u.data.name, 'Hay barn');
    assert.equal(u.data.farmId, null);
    assert.equal((await owner.del(`/farm/twins/${t.id}`)).status, 200);
    assert.equal((await owner.del(`/farm/twins/${t.id}`)).status, 404);
    assert.equal((await owner.put(`/farm/twins/${t.id}`, t)).status, 404, 'a deleted twin cannot be changed back into being');
  });

  test('a viewer sees but cannot change anything', async () => {
    const t = twin();
    await owner.post('/farm/twins', t);
    const before = await stored(tenant);
    assert.equal((await viewer.post('/farm/twins', twin())).status, 403);
    assert.equal((await viewer.put(`/farm/twins/${t.id}`, { ...t, name: 'Mine now' })).status, 403);
    assert.equal((await viewer.del(`/farm/twins/${t.id}`)).status, 403);
    assert.equal((await viewer.post('/farm/twins/import', { twins: [twin()] })).status, 403);
    assert.deepEqual(await stored(tenant), before);
  });

  test('bad input is refused', async () => {
    const cases = [
      [{ ...twin(), id: 'Has Spaces' }, 'bad_id'],
      [{ ...twin(), id: 'x'.repeat(65) }, 'bad_id'],
      [{ ...twin(), name: '' }, 'name_must_be_1_to_200_characters'],
      [{ ...twin(), name: 'x'.repeat(201) }, 'name_must_be_1_to_200_characters'],
      [{ ...twin(), kind: 'Barn!' }, 'bad_kind'],
      [{ ...twin(), farmId: 'not-a-farm' }, 'bad_farm'],
      [{ ...twin(), geometry: { type: 'point', lng: 500, lat: 0 } }, 'bad_geometry'],
      [{ ...twin(), geometry: { type: 'polygon', ring: [[0, 0], [1, 1]] } }, 'bad_geometry'],
      [{ ...twin(), geometry: { type: 'blob' } }, 'bad_geometry'],
      [{ ...twin(), data: [1, 2] }, 'data_must_be_an_object'],
      [{ ...twin(), data: { notes: 'x'.repeat(210_000) } }, 'twin_too_large'],
    ];
    for (const [body, error] of cases) {
      const r = await owner.post('/farm/twins', body);
      assert.equal(r.status, 400, `${error}: ${r.text}`);
      assert.equal(r.json.error, error);
    }
    const t = twin();
    await owner.post('/farm/twins', t);
    const mismatch = await owner.put(`/farm/twins/${t.id}`, { ...t, id: 'another' });
    assert.equal(mismatch.status, 400);
    assert.equal((await owner.post('/farm/twins/import', { twins: 'nope' })).status, 400);
    assert.equal((await owner.post('/farm/twins/import', { twins: Array.from({ length: 501 }, () => twin()) })).status, 400);
  });
});

describe('one customer never sees another', () => {
  test('another customer lists none of ours and gets 404 on every one', async () => {
    const t = twin();
    await owner.post('/farm/twins', t);
    const l = await rival.get('/farm/twins');
    assert.equal(l.status, 200);
    assert.deepEqual(l.data.twins, []);
    assert.equal((await rival.put(`/farm/twins/${t.id}`, { ...t, farmId: null })).status, 404);
    assert.equal((await rival.del(`/farm/twins/${t.id}`)).status, 404);
    const [row] = (await stored(tenant)).filter((x) => x.id === t.id);
    assert.equal(row.name, 'Big barn');
  });

  test("a twin cannot be put on another customer's farm", async () => {
    const r = await owner.post('/farm/twins', twin({ farmId: rivalFarm }));
    assert.equal(r.status, 404);
    const t = twin();
    await owner.post('/farm/twins', t);
    assert.equal((await owner.put(`/farm/twins/${t.id}`, { ...t, farmId: rivalFarm })).status, 404);
  });

  test('the same id in two customers is two twins', async () => {
    const t = twin({ farmId: null });
    assert.equal((await owner.post('/farm/twins', t)).status, 201);
    assert.equal((await rival.post('/farm/twins', { ...t, name: 'Theirs' })).status, 201);
    assert.equal((await stored(rival.tenant)).find((x) => x.id === t.id).name, 'Theirs');
    assert.equal((await stored(tenant)).find((x) => x.id === t.id).name, 'Big barn');
  });
});

describe("someone who sees one supplier's farms", () => {
  test('sees only twins on those farms and changes only those', async () => {
    const mine = twin(); const theirs = twin({ farmId: f2 }); const loose = twin({ farmId: null });
    for (const t of [mine, theirs, loose]) assert.equal((await owner.post('/farm/twins', t)).status, 201);
    const ids = (await limited.get('/farm/twins')).data.twins.map((x) => x.id);
    assert.ok(ids.includes(mine.id));
    assert.ok(!ids.includes(theirs.id) && !ids.includes(loose.id));
    assert.equal((await limited.put(`/farm/twins/${mine.id}`, { ...mine, name: 'Ours' })).status, 200);
    assert.equal((await limited.put(`/farm/twins/${theirs.id}`, theirs)).status, 404);
    assert.equal((await limited.del(`/farm/twins/${loose.id}`)).status, 404);
    assert.equal((await limited.post('/farm/twins', twin({ farmId: f2 }))).status, 404);
    const r = await limited.post('/farm/twins', twin({ farmId: null }));
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'whole_account_only');
    assert.equal((await limited.put(`/farm/twins/${mine.id}`, { ...mine, farmId: null })).status, 403);
  });

  test("cannot move another supplier's twin onto their own farm", async () => {
    const theirs = twin({ farmId: f2, name: 'Their barn' });
    assert.equal((await owner.post('/farm/twins', theirs)).status, 201);
    const r = await limited.put(`/farm/twins/${theirs.id}`, { ...theirs, farmId: f1, name: 'Ours now' });
    assert.equal(r.status, 404, r.text);
    const [row] = (await stored(tenant)).filter((x) => x.id === theirs.id);
    assert.equal(row.farm_id, f2);
    assert.equal(row.name, 'Their barn');
  });
});

describe('limits', () => {
  test('an account at the most twins it may keep is answered 422, not 409', async () => {
    const { MAX_TWINS } = await import('../../api/v1/farm/features/twin-store/rules.mjs');
    const have = (await one('SELECT count(*)::int AS n FROM farm.twin WHERE tenant_id = $1', [tenant])).n;
    await harness.db.query(
      `INSERT INTO farm.twin (tenant_id, id, farm_id, kind, name, geometry, data)
       SELECT $1, 'fill_' || g, NULL, 'barn', 'Filler', '{"type":"circle","center":[0,0],"radiusM":1}'::jsonb, '{}'::jsonb
         FROM generate_series(1, $2::int) g`, [tenant, MAX_TWINS - have]);
    try {
      const r = await owner.post('/farm/twins', twin());
      assert.equal(r.status, 422, r.text);
      assert.equal(r.json.error, `at_most_${MAX_TWINS}_twins`);
      const up = await owner.post('/farm/twins/import', { twins: [twin()] });
      assert.equal(up.data.added, 0);
      assert.equal(up.data.refused[0].reason, `at_most_${MAX_TWINS}_twins`);
    } finally {
      await harness.db.query("DELETE FROM farm.twin WHERE tenant_id = $1 AND id LIKE 'fill\\_%'", [tenant]);
    }
  });
});

describe('the one-time upload from a browser', () => {
  test('adds what is new, keeps what was saved, and sending it twice adds nothing', async () => {
    const kept = twin({ name: 'Already here' });
    await owner.post('/farm/twins', kept);
    const fresh = [twin(), twin({ farmId: null })];
    const odd = twin({ farmId: rivalFarm });   // a farm that is not this customer's
    const broken = { ...twin(), geometry: null };
    const body = { twins: [...fresh, { ...kept, name: 'Browser copy' }, odd, broken] };
    const r = await manager.post('/farm/twins/import', body);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.added, 3);
    assert.equal(r.data.already, 1);
    assert.deepEqual(r.data.refused, [{ id: broken.id, reason: 'bad_geometry' }]);
    const rows = await stored(tenant);
    assert.equal(rows.find((x) => x.id === kept.id).name, 'Already here', 'what was saved is not overwritten');
    assert.equal(rows.find((x) => x.id === odd.id).farm_id, null, "kept, but not on the other customer's farm");
    const again = await manager.post('/farm/twins/import', body);
    assert.equal(again.data.added, 0);
    assert.equal(again.data.already, 4);
    assert.deepEqual(await stored(tenant), rows);
  });

  test('answers which ids were already saved', async () => {
    const t = twin();
    await owner.post('/farm/twins', t);
    const r = await owner.post('/farm/twins/import', { twins: [t, twin()] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.alreadyIds, [t.id]);
    const j = await owner.post('/farm/twin-scans/import', { jobs: [{ id: 'sj_al', data: {} }] });
    const again = await owner.post('/farm/twin-scans/import', { jobs: [{ id: 'sj_al', data: {} }] });
    assert.equal(j.data.added, 1);
    assert.deepEqual(again.data.alreadyIds, ['sj_al']);
    assert.equal((await owner.del('/farm/twin-scans/sj_al')).status, 200);
  });

  test('one item the database will not take is refused alone; the rest go in', async () => {
    // A stand-in for any failure inside the database for one item (a trigger on this test copy only).
    await harness.db.query(`CREATE OR REPLACE FUNCTION farm.test_refuse_boom() RETURNS trigger LANGUAGE plpgsql AS
      $f$ BEGIN IF NEW.name = 'boom' THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END $f$`);
    await harness.db.query('CREATE TRIGGER test_refuse_boom BEFORE INSERT ON farm.twin FOR EACH ROW EXECUTE FUNCTION farm.test_refuse_boom()');
    try {
      const good = [twin(), twin()]; const bad = twin({ name: 'boom' });
      const nul = twin({ data: { notes: 'a\u0000b' } });
      const r = await owner.post('/farm/twins/import', { twins: [good[0], bad, nul, good[1]] });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.data.added, 2);
      assert.deepEqual(r.data.refused, [{ id: bad.id, reason: 'could_not_save' }, { id: nul.id, reason: 'bad_character' }]);
      const ids = (await stored(tenant)).map((x) => x.id);
      assert.ok(good.every((t) => ids.includes(t.id)) && !ids.includes(bad.id) && !ids.includes(nul.id));
      const one1 = await owner.post('/farm/twins', twin({ name: 'x\u0000' }));
      assert.equal(one1.status, 400);
      assert.equal(one1.json.error, 'bad_character');
    } finally {
      await harness.db.query('DROP TRIGGER IF EXISTS test_refuse_boom ON farm.twin; DROP FUNCTION IF EXISTS farm.test_refuse_boom()');
    }
  });

  test('a limited person cannot upload twins on no farm or on other farms', async () => {
    const ok1 = twin(); const off = twin({ farmId: f2 }); const loose = twin({ farmId: null });
    const r = await limited.post('/farm/twins/import', { twins: [ok1, off, loose] });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.added, 1);
    assert.deepEqual(r.data.refused.map((x) => x.reason).sort(), ['farm_not_found', 'whole_account_only']);
  });
});

describe('deleting a farm', () => {
  test('keeps its twins and builds, on no farm', async () => {
    const made = await owner.post('/farm/farms', { name: 'Short-lived farm', boundaries: square(-93.3, 42.3) });
    assert.equal(made.status, 201, made.text);
    const gone = made.data.id;
    const t = twin({ farmId: gone, name: 'Shed on the farm that goes' });
    assert.equal((await owner.post('/farm/twins', t)).status, 201);
    assert.equal((await owner.put('/farm/twin-scans/sj_gone', { id: 'sj_gone', farmId: gone, data: { status: 'complete' } })).status, 200);
    await harness.db.query('DELETE FROM farm.farm_profile WHERE id = $1', [gone]);
    assert.deepEqual(await one('SELECT farm_id, name FROM farm.twin WHERE tenant_id = $1 AND id = $2', [tenant, t.id]), { farm_id: null, name: 'Shed on the farm that goes' });
    assert.deepEqual(await one('SELECT farm_id FROM farm.twin_scan_job WHERE tenant_id = $1 AND id = $2', [tenant, 'sj_gone']), { farm_id: null });
    assert.ok((await owner.get('/farm/twins')).data.twins.some((x) => x.id === t.id));
    assert.equal((await owner.del('/farm/twin-scans/sj_gone')).status, 200);
    assert.equal((await owner.del(`/farm/twins/${t.id}`)).status, 200);
  });
});

describe('paused', () => {
  test('reading keeps working; changes are refused', async () => {
    await state('paused');
    try {
      assert.equal((await owner.get('/farm/twins')).status, 200);
      assert.equal((await owner.get('/farm/twin-scans')).status, 200);
      for (const r of [await owner.post('/farm/twins', twin()), await owner.put('/farm/twin-scans/sj_paused', { data: {} })]) {
        assert.equal(r.status, 403, r.text);
        assert.equal(r.json.error, 'feature_not_available');
        assert.equal(r.json.reason, 'paused');
      }
    } finally { await state('on'); }
  });
});

describe('satellite builds (scan jobs)', () => {
  const job = (id, over = {}) => ({ id, farmId: f1, data: { jobId: 'gw-1', status: 'running', pct: 0, label: 'North' }, ...over });

  test("are the starter's own: saved, changed, listed only for them, forgotten", async () => {
    const r = await owner.put('/farm/twin-scans/sj_a', job('sj_a'));
    assert.equal(r.status, 200, r.text);
    const u = await owner.put('/farm/twin-scans/sj_a', job('sj_a', { data: { status: 'complete', pct: 100 } }));
    assert.equal(u.data.data.status, 'complete');
    assert.deepEqual((await owner.get('/farm/twin-scans')).data.jobs.map((j) => j.id), ['sj_a']);
    assert.deepEqual((await manager.get('/farm/twin-scans')).data.jobs, []);
    assert.equal((await manager.del('/farm/twin-scans/sj_a')).status, 404);
    assert.deepEqual((await rival.get('/farm/twin-scans')).data.jobs, []);
    assert.equal((await owner.del('/farm/twin-scans/sj_a')).status, 200);
    assert.equal((await owner.del('/farm/twin-scans/sj_a')).status, 404);
  });

  test('a viewer cannot save one; bad input is refused', async () => {
    assert.equal((await viewer.put('/farm/twin-scans/sj_v', job('sj_v'))).status, 403);
    assert.equal((await owner.put('/farm/twin-scans/sj_b', { data: 'x' })).status, 400);
    assert.equal((await owner.put('/farm/twin-scans/sj_b', job('sj_c'))).status, 400);
    assert.equal((await owner.put('/farm/twin-scans/sj_b', job('sj_b', { farmId: rivalFarm }))).status, 404);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.twin_scan_job WHERE id IN ($1, $2)', ['sj_v', 'sj_b'])).n, 0);
  });

  test('the upload from a browser adds once', async () => {
    const body = { jobs: [job('sj_up1'), job('sj_up2', { farmId: null })] };
    const r = await manager.post('/farm/twin-scans/import', body);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.added, 2);
    const again = await manager.post('/farm/twin-scans/import', body);
    assert.equal(again.data.added, 0);
    assert.equal(again.data.already, 2);
    assert.equal((await manager.get('/farm/twin-scans')).data.jobs.length, 2);
  });
});
