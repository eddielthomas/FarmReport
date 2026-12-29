// Deleting a farm archives it (693_core__farm-archive.sql, docs/features/farm-settings.md):
// hidden from lists, portfolio counts, alerts and per-farm routes; skipped by workers; not
// counted toward plan limits; reports and credits kept; exported; restored by an owner;
// removed for good only when the account is erased.
//   node scripts/dev/test.mjs tests/integration/farm-archive.test.mjs
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/' });
const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];

let owner; let manager; let viewer; let limited; let rival; let tenant;
let farm; let zone; let alert; let report; let s1;

before(async () => {
  await start();
  for (const id of ['farm-setup', 'buyer-portfolio', 'reports', 'change-alerts', 'zone-rules', 'crop-health', 'scan.optical']) {
    await all(`UPDATE platform.capability SET state = 'on' WHERE id = $1`, [id]);
    await all('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  }
  [owner, manager, viewer, limited, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'),
    login('manager-s1', 'demo-buyer'), login('owner', 'acme-produce')]);
  tenant = owner.tenant;
  ({ id: s1 } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Archive supplier') RETURNING id`, [tenant]));
  await all('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [limited.id, s1]);
  const made = await owner.post('/farm/farms', { name: 'Farm to archive', supplier_id: s1, boundaries: square(-93.6, 42.6) });
  assert.equal(made.status, 201, made.text);
  farm = made.data.id;
  const z = await owner.post(`/farm/farms/${farm}/zones`, { name: 'North', type: 'field', geom: square(-93.6, 42.6, 0.001) });
  assert.equal(z.status, 201, z.text);
  zone = z.data.id;
  ({ id: alert } = await one(
    `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, status, dedup_key)
     VALUES ($1, $2, $3, 'medium', 'greenness-drop', 'Archive test alert', 'x', 'open', 'archive-test') RETURNING id`, [tenant, farm, zone]));
  ({ id: report } = await one(`INSERT INTO farm.report (tenant_id, farm_id, title, sections) VALUES ($1, $2, 'Kept report', '{"version": 2}') RETURNING id`, [tenant, farm]));
});
after(stop);

const listed = async (who = owner) => (await who.get('/farm/farms')).data.map((f) => f.id);
const farmCount = async () => Number((await owner.get('/farm/portfolio/rollup')).data.farm_count);

describe('archiving', () => {
  let countBefore;
  test('a viewer cannot; another customer gets 404; a manager can', async () => {
    countBefore = await farmCount();
    assert.equal((await viewer.del(`/farm/farms/${farm}`)).status, 403);
    assert.equal((await rival.del(`/farm/farms/${farm}`)).status, 404);
    const r = await manager.del(`/farm/farms/${farm}`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.id, r.data.archived], [farm, true]);
    assert.equal((await manager.del(`/farm/farms/${farm}`)).status, 404, 'twice: it is already gone from view');
  });

  test('the farm and everything about it are kept, marked archived', async () => {
    const f = await one('SELECT status, archived_at, archived_by, status_before_archive FROM farm.farm_profile WHERE id = $1', [farm]);
    assert.deepEqual([f.status, !!f.archived_at, f.archived_by, f.status_before_archive], ['archived', true, manager.id, 'active']);
    assert.equal((await all('SELECT 1 FROM farm.zone WHERE id = $1', [zone])).length, 1);
    assert.equal((await all('SELECT 1 FROM farm.alert WHERE id = $1', [alert])).length, 1);
  });

  test('hidden from the farm list, the farm page, its zones, alerts and portfolio counts', async () => {
    for (const who of [owner, manager, viewer, limited]) assert.ok(!(await listed(who)).includes(farm));
    assert.equal((await owner.get(`/farm/farms/${farm}`)).status, 404);
    assert.equal((await owner.get(`/farm/farms/${farm}/details`)).status, 404);
    assert.deepEqual((await owner.get(`/farm/farms/${farm}/zones`)).data, []);
    assert.equal((await owner.post(`/farm/farms/${farm}/zones`, { name: 'x', type: 'field', geom: square(-93.6, 42.6, 0.0005) })).status, 404);
    const alerts = (await owner.get('/farm/alerts')).data;
    assert.ok(!(Array.isArray(alerts) ? alerts : alerts.alerts ?? []).some((a) => a.id === alert));
    assert.equal(await farmCount(), countBefore - 1);
    assert.equal((await owner.put(`/farm/farms/${farm}`, { name: 'back?' })).status, 404);
  });

  test('reports already made are kept and stay readable', async () => {
    const r = await owner.get(`/farm/reports/${report}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.title ?? r.data.report?.title, 'Kept report');
    const row = (await owner.get('/farm/reports')).data.find((x) => x.id === report);
    assert.deepEqual([row?.farm_name, row?.farm_archived], [null, true], 'listed, as a report of an archived farm');
  });

  test('workers skip it', async () => {
    const { farmsWith } = await import('../../api/v1/farm/kit.mjs');
    assert.ok(!(await farmsWith('farm-setup', 100000)).some((f) => f.farmId === farm));
  });

  test('a farm cannot be archived by changing its status', async () => {
    const other = (await listed())[0];
    const r = await owner.put(`/farm/farms/${other}`, { status: 'archived' });
    assert.equal(r.status, 400, r.text);
    assert.equal((await one('SELECT status FROM farm.farm_profile WHERE id = $1', [other])).status, 'active');
  });

  test('status and archived_at agree whoever writes the row', async () => {
    const [x] = await all(`INSERT INTO farm.farm_profile (tenant_id, name, status) VALUES ($1, 'Archived by a script', 'archived')
                           RETURNING archived_at, status_before_archive`, [tenant]);
    assert.ok(x.archived_at); assert.equal(x.status_before_archive, 'active');
    const [y] = await all(`UPDATE farm.farm_profile SET status = 'active' WHERE tenant_id = $1 AND name = 'Archived by a script'
                           RETURNING archived_at, archived_by, status_before_archive`, [tenant]);
    assert.deepEqual(y, { archived_at: null, archived_by: null, status_before_archive: null });
    await all(`DELETE FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Archived by a script'`, [tenant]);
  });

  test('every farm table that names a farm carries the policy, except reports', async () => {
    const missing = await all(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace AND s.nspname = 'farm'
        WHERE c.relkind = 'r' AND c.relrowsecurity AND c.relname <> 'report'
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'farm_id' AND NOT a.attisdropped)
          AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'farm_archive')`);
    assert.deepEqual(missing, []);
    assert.equal((await all(`SELECT 1 FROM pg_policy WHERE polrelid = 'farm.report'::regclass AND polname = 'farm_archive'`)).length, 0);
  });
});

describe('the archived list', () => {
  test('owners see it; managers, viewers and other customers do not', async () => {
    const r = await owner.get('/farm/farms/archived');
    assert.equal(r.status, 200, r.text);
    const f = r.data.find((x) => x.id === farm);
    assert.deepEqual([f.name, f.supplier_name, f.reports], ['Farm to archive', 'Archive supplier', 1]);
    for (const who of [manager, viewer, limited]) assert.equal((await who.get('/farm/farms/archived')).status, 403);
    assert.ok(!(await rival.get('/farm/farms/archived')).data.some((x) => x.id === farm));
  });
});

describe('plan limits', () => {
  test('an archived farm does not count; restoring into a full plan is refused and changes nothing', async () => {
    const plan = await one(`SELECT p.id, p.limits FROM platform.plan_version p WHERE p.id = platform.plan_for($1)`, [tenant]);
    const active = (await one(`SELECT count(*)::int AS n FROM farm.farm_profile WHERE tenant_id = $1 AND archived_at IS NULL`, [tenant])).n;
    await all(`UPDATE platform.plan_version SET limits = limits || jsonb_build_object('farms', $2::int) WHERE id = $1`, [plan.id, active + 1]);
    try {
      const add = await owner.post('/farm/farms', { name: 'Fills the plan', boundaries: square(-93.1, 42.9) });
      assert.equal(add.status, 201, add.text);   // the archived one would have made it one too many
      const r = await owner.post(`/farm/farms/${farm}/restore`);
      assert.equal(r.status, 402, r.text);
      assert.equal(r.json.error, 'plan_limit_reached');
      assert.equal((await one('SELECT status FROM farm.farm_profile WHERE id = $1', [farm])).status, 'archived');
      await all('DELETE FROM farm.farm_profile WHERE id = $1', [add.data.id]);
    } finally {
      await all('UPDATE platform.plan_version SET limits = $2 WHERE id = $1', [plan.id, plan.limits]);
    }
  });
});

describe('data export and erase', () => {
  test('the export includes the archived farm, with its status', async () => {
    const r = await owner.get('/farm/data-export/farms.geojson');
    assert.equal(r.status, 200, r.text);
    const f = JSON.parse(r.text).features.find((x) => x.properties.farm_id === farm);
    assert.equal(f?.properties.status, 'archived');
    const z = JSON.parse((await owner.get('/farm/data-export/zones.geojson')).text).features.find((x) => x.properties.zone_id === zone);
    assert.ok(z, 'and its zones');
  });

  test('erasing the account removes archived farms with the rest', async () => {
    const { eraseAccountData } = await import('../../api/v1/iam/close-account.mjs');
    const c = await harness.db.connect();
    try {
      await c.query('BEGIN');
      await eraseAccountData(c, tenant);
      assert.equal((await c.query('SELECT count(*)::int AS n FROM farm.farm_profile WHERE tenant_id = $1', [tenant])).rows[0].n, 0);
      assert.equal((await c.query('SELECT count(*)::int AS n FROM farm.zone WHERE tenant_id = $1', [tenant])).rows[0].n, 0);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
    assert.equal((await one('SELECT status FROM farm.farm_profile WHERE id = $1', [farm])).status, 'archived', 'rolled back');
  });
});

describe('restoring', () => {
  test('a manager cannot; another customer gets 404; an owner can, and everything comes back', async () => {
    assert.equal((await manager.post(`/farm/farms/${farm}/restore`)).status, 403);
    assert.equal((await rival.post(`/farm/farms/${farm}/restore`)).status, 404);
    const r = await owner.post(`/farm/farms/${farm}/restore`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.id, r.data.status], [farm, 'active']);
    const f = await one('SELECT archived_at, archived_by, status_before_archive FROM farm.farm_profile WHERE id = $1', [farm]);
    assert.deepEqual(f, { archived_at: null, archived_by: null, status_before_archive: null });
    assert.ok((await listed()).includes(farm));
    assert.ok((await listed(limited)).includes(farm), 'the supplier-limited manager sees it again');
    assert.deepEqual((await owner.get(`/farm/farms/${farm}/zones`)).data.map((z) => z.id), [zone]);
    const alerts = (await owner.get('/farm/alerts')).data;
    assert.ok((Array.isArray(alerts) ? alerts : alerts.alerts ?? []).some((a) => a.id === alert));
    assert.equal((await owner.post(`/farm/farms/${farm}/restore`)).status, 404, 'not archived any more');
    const { farmsWith } = await import('../../api/v1/farm/kit.mjs');
    assert.ok((await farmsWith('farm-setup', 100000)).some((x) => x.farmId === farm));
  });
});
