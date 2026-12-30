// The data download holds the Twin Studio's twins (the account's) and satellite builds
// (only the downloading owner's own). Run with the twin store's tables:
//   node scripts/dev/test.mjs --features data-export,twin-store tests/integration/data-export-twins.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { readTable } from '../fixtures/data-export-read.mjs';

Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/' });
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];

let owner; let manager; let rival;
let farm; let rivalFarm;

async function get(who, name) {
  const headers = { authorization: `Bearer ${who.token}`, 'x-access-pass': who.pass, 'x-tenant-id': who.tenant };
  const r = await fetch(`http://127.0.0.1:${harness.PORT}/api/v1/farm/data-export${name ? `/${name}` : ''}`, { headers, signal: AbortSignal.timeout(30_000) });
  const bytes = Buffer.from(await r.arrayBuffer());
  const text = bytes.toString('utf8');
  let json = null; try { json = JSON.parse(text); } catch { /* a file */ }
  return { status: r.status, bytes, text, json };
}
const twinsOf = async (who) => { const r = await get(who, 'twins.geojson'); assert.equal(r.status, 200, r.text); return JSON.parse(r.text); };
const buildsOf = async (who) => { const r = await get(who, 'scan-jobs.csv'); assert.equal(r.status, 200, r.text); return readTable(r.text); };

const addTwin = (tenant, id, farmId, geometry, { name = id, kind = 'barn', data = { category: 'structure' }, at = '2026-12-01T10:00:00Z' } = {}) => harness.db.query(
  `INSERT INTO farm.twin (tenant_id, id, farm_id, kind, name, geometry, data, created_at, updated_at)
   VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $8)`, [tenant, id, farmId, kind, name, JSON.stringify(geometry), JSON.stringify(data), at]);
const addBuild = (tenant, userId, id, farmId, data, at = '2026-12-02T10:00:00Z') => harness.db.query(
  `INSERT INTO farm.twin_scan_job (tenant_id, user_id, id, farm_id, data, created_at, updated_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)`,
  [tenant, userId, id, farmId, JSON.stringify(data), at]);

before(async () => {
  await start();
  [owner, manager, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('owner', 'acme-produce')]);
  ({ id: farm } = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [owner.tenant]));
  ({ id: rivalFarm } = await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Their farm') RETURNING id`, [rival.tenant]));
});
after(stop);

beforeEach(async () => {
  const both = [owner.tenant, rival.tenant];
  await harness.db.query('DELETE FROM farm.twin WHERE tenant_id = ANY($1)', [both]);
  await harness.db.query('DELETE FROM farm.twin_scan_job WHERE tenant_id = ANY($1)', [both]);
  // Ours: a barn on the farm, a pivot on no farm, a fence line.
  await addTwin(owner.tenant, 'barn-1', farm, { type: 'rect', center: [-93.5, 42.1], widthM: 30, heightM: 15, rotation: 0 },
    { name: 'Big barn', data: { category: 'structure', specs: { vendor: '=Acme' }, maintenance: [{ at: 1, note: 'roof' }] } });
  await addTwin(owner.tenant, 'pivot-1', null, { type: 'circle', center: [-93.6, 42.0], radiusM: 200 },
    { name: 'Old pivot', kind: 'pivot', data: { category: 'equipment' }, at: '2026-11-01T10:00:00Z' });
  await addTwin(owner.tenant, 'fence-1', farm, { type: 'polyline', points: [[-93.5, 42.1], [-93.51, 42.1]] }, { kind: 'fence', at: '2026-12-03T10:00:00Z' });
  // Builds: the owner's, a manager's in the same account.
  await addBuild(owner.tenant, owner.id, 'job-mine', farm, { jobId: 'g-1', label: 'North field', status: 'complete', pct: 100, message: '=HYPERLINK("x")',
    startedAt: Date.UTC(2026, 11, 2, 9), boundary: [[-93.5, 42.1], [-93.49, 42.1], [-93.49, 42.11]], signals: ['sar', 'thermal'] });
  await addBuild(owner.tenant, manager.id, 'job-manager', farm, { jobId: 'g-2', label: 'Manager build', status: 'running', pct: 40 });
  // Theirs.
  await addTwin(rival.tenant, 'their-barn', rivalFarm, { type: 'point', lng: -93.1, lat: 42.1, rotation: 0, scale: 1 }, { name: 'Their barn' });
  await addBuild(rival.tenant, rival.id, 'their-job', rivalFarm, { jobId: 'g-x', label: 'Their build' });
});

describe('twins in the download', () => {
  test('the list counts the account\'s twins and only the owner\'s own builds', async () => {
    const r = await get(owner, '');
    assert.equal(r.status, 200, r.text);
    const files = Object.fromEntries(r.json.data.files.map((f) => [f.file, f.total]));
    assert.deepEqual([files['twins.geojson'], files['scan-jobs.csv']], [3, 1]);
  });
  test('a twin on a farm and a twin on no farm, each with its shape and details', async () => {
    const doc = await twinsOf(owner);
    assert.equal(doc.type, 'FeatureCollection');
    assert.deepEqual(doc.report_farm, { complete: true, part: 1, first: 1, included: 3, total: 3, more_parts: false });
    // On the farm first, oldest first; on no farm last.
    assert.deepEqual(doc.features.map((f) => [f.properties.twin_id, f.properties.farm_id, f.geometry?.type]),
      [['barn-1', farm, 'Polygon'], ['fence-1', farm, 'LineString'], ['pivot-1', null, 'Polygon']]);
    const [barn, , pivot] = doc.features;
    const { name: farmName } = await one('SELECT name FROM farm.farm_profile WHERE id = $1', [farm]);
    assert.equal(barn.properties.farm, farmName);
    assert.equal(barn.properties.name, 'Big barn');
    assert.equal(barn.properties.category, 'structure');
    assert.deepEqual(barn.properties.shape, { type: 'rect', center: [-93.5, 42.1], widthM: 30, heightM: 15, rotation: 0 });
    assert.deepEqual(barn.properties.details.specs, { vendor: '=Acme' }, 'details as saved');
    assert.equal(barn.geometry.coordinates[0].length, 5);
    assert.equal(barn.properties.added, '2026-12-01T10:00:00.000Z');
    assert.equal(pivot.properties.farm, null);
    assert.equal(pivot.geometry.coordinates[0].length, 49);
    assert.ok(!('created_by' in barn.properties) && !('updated_by' in barn.properties), 'who drew it is not in the file');
  });
  test('a twin kept after its farm was deleted is still in the download, on no farm', async () => {
    const { id: gone } = await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Sold farm') RETURNING id`, [owner.tenant]);
    await addTwin(owner.tenant, 'shed-1', gone, { type: 'point', lng: -93.4, lat: 42.2, rotation: 0, scale: 1 }, { kind: 'shed' });
    await harness.db.query('DELETE FROM farm.farm_profile WHERE id = $1', [gone]);
    const shed = (await twinsOf(owner)).features.find((f) => f.properties.twin_id === 'shed-1');
    assert.deepEqual([shed.properties.farm, shed.properties.farm_id, shed.geometry], [null, null, { type: 'Point', coordinates: [-93.4, 42.2] }]);
  });
  test('another customer\'s twins are not in ours, and ours are not in theirs', async () => {
    assert.ok(!(await twinsOf(owner)).features.some((f) => f.properties.twin_id === 'their-barn'));
    assert.deepEqual((await twinsOf(rival)).features.map((f) => f.properties.twin_id), ['their-barn']);
  });
});

describe('satellite builds in the download', () => {
  test('only the owner\'s own builds: not another person\'s in the account, not another customer\'s', async () => {
    const rows = await buildsOf(owner);
    assert.deepEqual(rows.map((r) => r.build_id), ['job-mine']);
    const [b] = rows;
    assert.deepEqual([b.build, b.status, b.percent_done, b.service_job_id, b.farm_id, b.started], ['North field', 'complete', '100', 'g-1', farm, '2026-12-02T09:00:00.000Z']);
    assert.deepEqual(JSON.parse(b.signals), ['sar', 'thermal']);
    assert.equal(JSON.parse(b.boundary).length, 3);
    assert.equal(b.message, '\'=HYPERLINK("x")', 'a spreadsheet shows it and does not run it');
    assert.deepEqual((await buildsOf(rival)).map((r) => r.build_id), ['their-job']);
  });
  test('an owner with no builds of their own gets the header and no rows', async () => {
    await harness.db.query('DELETE FROM farm.twin_scan_job WHERE user_id = $1', [owner.id]);
    assert.deepEqual(await buildsOf(owner), []);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.twin_scan_job WHERE tenant_id = $1', [owner.tenant])).n, 1, 'the manager\'s build is still there');
  });
});

describe('the zip', () => {
  test('holds both files, the same as one by one, and the guide explains them', async () => {
    const r = await get(owner, 'everything.zip');
    assert.equal(r.status, 200);
    const zip = await JSZip.loadAsync(r.bytes, { checkCRC32: true });
    for (const name of ['twins.geojson', 'scan-jobs.csv']) assert.deepEqual(await zip.file(name).async('nodebuffer'), (await get(owner, name)).bytes, name);
    const guide = await zip.file('README.txt').async('string');
    assert.match(guide, /twins\.geojson\s+3 twins\r\n/);
    assert.match(guide, /scan-jobs\.csv\s+1 satellite build\r\n/);
    assert.match(guide, /The satellite builds YOU started/);
  });
  test('a manager still cannot download, and nothing changes from downloading', async () => {
    assert.equal((await get(manager, 'twins.geojson')).status, 403);
    const before1 = await all('SELECT id, updated_at FROM farm.twin WHERE tenant_id = $1 ORDER BY id', [owner.tenant]);
    await get(owner, 'everything.zip');
    assert.deepEqual(await all('SELECT id, updated_at FROM farm.twin WHERE tenant_id = $1 ORDER BY id', [owner.tenant]), before1);
  });
});
