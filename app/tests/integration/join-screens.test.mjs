// What the screens finished after wave three rely on the server for (docs/core/join-screens.md).
// The screens hide controls and links; these are the refusals that make the hiding true:
//   * a build the server no longer knows answers 404, so the studio ends it at once;
//   * the suppliers page and the import page refuse people limited to one supplier;
//   * the farm details panel's routes refuse viewers;
//   * map layers can be read, not changed, by a customer-portal person.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';

// Nothing here may reach an outside service.
Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/' });
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const one = async (sql, p) => (await harness.db.query(sql, p)).rows[0];

const CAPS = ['buyer-portfolio', 'farm-setup', 'gateway-scan'];
let owner; let manager; let viewer; let limited; let customer; let ops; let farm; let layer;

before(async () => {
  await start();
  await harness.db.query(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [CAPS]);
  await harness.db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id)
    SELECT v.id, c FROM platform.plan_version v, unnest($1::text[]) c ON CONFLICT DO NOTHING`, [CAPS]);
  [owner, manager, viewer, limited, customer, ops] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'),
    login('viewer', 'demo-buyer'), login('manager-s1', 'demo-buyer'), login('customer', 'demo-buyer'), login('ops', 'demo-buyer')]);
  const s = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Join Screens Co') RETURNING id`, [owner.tenant]);
  await harness.db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [limited.id, s.id]);
  ({ id: farm } = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [owner.tenant]));
  ({ id: layer } = await one(`INSERT INTO gis.layer (tenant_id, name, kind, source_format, status) VALUES ($1, 'Join layer', 'other', 'geojson', 'ready') RETURNING id`, [owner.tenant]));
});
after(stop);

describe('the studio', () => {
  test('a build the server does not know is 404, so the page stops asking (job_events_404)', async () => {
    const r = await owner.get('/farm/gw/jobs/never-started-1/events');
    assert.equal(r.status, 404, r.text);
  });
});

describe('pages for people who see every supplier', () => {
  test('the suppliers page refuses someone limited to one supplier, and lets a manager in', async () => {
    const r = await limited.get('/farm/supplier-admin');
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json?.error, 'whole_account_only');
    assert.equal((await manager.get('/farm/supplier-admin')).status, 200);
  });
  test('the import page refuses them too, before reading the file', async () => {
    const r = await limited.post('/farm/supplier-import/check', { format: 'csv', text: 'supplier,farm\nA,B\n' });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json?.error, 'whole_account_only');
  });
});

describe('the farm details panel', () => {
  test('is for managers and owners: a viewer is refused reading and saving', async () => {
    assert.equal((await manager.get(`/farm/farms/${farm}/details`)).status, 200);
    assert.equal((await viewer.get(`/farm/farms/${farm}/details`)).status, 403);
    const before = await one('SELECT name, updated_at::text AS at FROM farm.farm_profile WHERE id = $1', [farm]);
    assert.equal((await viewer.put(`/farm/farms/${farm}/details`, { name: 'Renamed by a viewer' })).status, 403);
    assert.deepEqual(await one('SELECT name, updated_at::text AS at FROM farm.farm_profile WHERE id = $1', [farm]), before);
  });
});

describe('map layers on the customer page', () => {
  test('a customer-portal person may list them, not add, change or delete', async () => {
    assert.equal((await customer.get('/gis/layers')).status, 200);
    assert.equal((await customer.patch(`/gis/layers/${layer}`, { name: 'changed', visible: false })).status, 403);
    assert.equal((await customer.del(`/gis/layers/${layer}`)).status, 403);
    const fd = new FormData();
    fd.append('file', new Blob(['{"type":"FeatureCollection","features":[]}'], { type: 'application/geo+json' }), 'x.geojson');
    fd.append('name', 'x'); fd.append('kind', 'other');
    const up = await fetch(`http://127.0.0.1:${harness.PORT}/api/v1/gis/layers`, {
      method: 'POST', body: fd, headers: { authorization: `Bearer ${customer.token}`, 'x-tenant-id': customer.tenant, 'x-report-farm': '1' },
    });
    assert.equal(up.status, 403, await up.text());
    assert.deepEqual(await one('SELECT name, visible FROM gis.layer WHERE id = $1', [layer]), { name: 'Join layer', visible: true });
    assert.equal((await one('SELECT count(*)::int AS n FROM gis.layer WHERE tenant_id = $1', [owner.tenant])).n, 1);
  });
  test('operations may change them, as the screen shows', async () => {
    const r = await ops.patch(`/gis/layers/${layer}`, { name: 'Join layer' });
    assert.equal(r.status, 200, r.text);
  });
});
