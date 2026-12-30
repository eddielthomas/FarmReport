// Everyone in an account downloads a file of ONLY the satellite builds they started
// themselves (owner decision 2026-12-26); the full download stays for owners.
// Run with the twin store's tables:
//   node scripts/dev/test.mjs --features data-export,twin-store tests/integration/data-export-mine.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readTable } from '../fixtures/data-export-read.mjs';

Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/' });
const harness = await import('./harness.mjs');
const { start, stop, login, raw } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];

const STUDIO = 'twin-objects';
let owner; let manager; let viewer; let rival;
let farm; let rivalFarm; let wasState;
const state = (s) => harness.db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', [s, STUDIO]);

async function get(who, path) {
  const headers = who ? { authorization: `Bearer ${who.token}`, 'x-access-pass': who.pass, 'x-tenant-id': who.tenant } : {};
  const r = await fetch(`http://127.0.0.1:${harness.PORT}/api/v1/farm/data-export${path ? `/${path}` : ''}`, { headers, signal: AbortSignal.timeout(30_000) });
  const bytes = Buffer.from(await r.arrayBuffer());
  const text = bytes.toString('utf8');
  let json = null; try { json = JSON.parse(text); } catch { /* a file */ }
  return { status: r.status, text, json, error: json?.error, name: /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? null };
}
const MINE = 'mine/scan-jobs.csv';
const mine = async (who) => { const r = await get(who, MINE); assert.equal(r.status, 200, r.text); return readTable(r.text); };
const ids = (rows) => rows.map((r) => r.build_id);

const addBuild = (tenant, userId, id, farmId, data, at = '2026-12-02T10:00:00Z') => harness.db.query(
  `INSERT INTO farm.twin_scan_job (tenant_id, user_id, id, farm_id, data, created_at, updated_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6)`,
  [tenant, userId, id, farmId, JSON.stringify(data), at]);

before(async () => {
  await start();
  ({ state: wasState } = await one('SELECT state FROM platform.capability WHERE id = $1', [STUDIO]));
  await harness.db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [STUDIO]);
  await state('on');
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  ({ id: farm } = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [owner.tenant]));
  ({ id: rivalFarm } = await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Their farm') RETURNING id`, [rival.tenant]));
});
after(async () => {
  if (wasState) await state(wasState).catch(() => {});
  await stop();
});

beforeEach(async () => {
  await state('on');
  const both = [owner.tenant, rival.tenant];
  await harness.db.query('DELETE FROM farm.twin_scan_job WHERE tenant_id = ANY($1)', [both]);
  await addBuild(owner.tenant, owner.id, 'job-owner', farm, { jobId: 'g-1', label: 'Owner build', status: 'complete', pct: 100 });
  await addBuild(owner.tenant, manager.id, 'job-manager-old', farm, { jobId: 'g-2', label: 'Manager first', status: 'complete', pct: 100 }, '2026-12-01T10:00:00Z');
  await addBuild(owner.tenant, manager.id, 'job-manager', farm, { jobId: 'g-3', label: '=Manager build', status: 'running', pct: 40, signals: ['sar'] }, '2026-12-03T10:00:00Z');
  await addBuild(rival.tenant, rival.id, 'their-job', rivalFarm, { jobId: 'g-x', label: 'Their build' });
});

describe('a manager\'s own builds', () => {
  test('the manager downloads only their own builds, newest first; the owner\'s are not in it', async () => {
    const r = await get(manager, MINE);
    assert.equal(r.status, 200, r.text);
    assert.match(r.name, /^report-farm-my-satellite-builds-\d{4}-\d\d-\d\d\.csv$/);
    const rows = readTable(r.text);
    assert.deepEqual(ids(rows), ['job-manager', 'job-manager-old']);
    assert.ok(!r.text.includes('Owner build') && !r.text.includes('job-owner'), 'the owner\'s build is not in the manager\'s file');
    assert.ok(!r.text.includes('Their build') && !r.text.includes('their-job'), 'another customer\'s build is not in it');
    assert.equal(rows[0].build, '\'=Manager build', 'a spreadsheet shows it and does not run it');
    assert.deepEqual(JSON.parse(rows[0].signals), ['sar']);
  });
  test('the count is of their own builds', async () => {
    const r = await get(manager, 'mine');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.data, { file: 'scan-jobs.csv', total: 2, limits: { rows: 100_000, megabytes: 16 } });
    assert.equal((await get(viewer, 'mine')).json.data.total, 0);
    assert.equal((await get(owner, 'mine')).json.data.total, 1);
  });
  test('a viewer with builds of their own gets them, and only them', async () => {
    assert.deepEqual(await mine(viewer), [], 'none yet: the header and no rows');
    await addBuild(owner.tenant, viewer.id, 'job-viewer', farm, { jobId: 'g-4', label: 'Viewer build' });
    assert.deepEqual(ids(await mine(viewer)), ['job-viewer']);
    assert.deepEqual(ids(await mine(manager)), ['job-manager', 'job-manager-old'], 'and not in the manager\'s');
  });
  test('another customer\'s owner gets only theirs, and none of ours', async () => {
    assert.deepEqual(ids(await mine(rival)), ['their-job']);
  });
  test('the owner\'s own file is the same rows as scan-jobs.csv in the full download', async () => {
    const full = await get(owner, 'scan-jobs.csv');
    assert.equal(full.status, 200);
    const own = await get(owner, MINE);
    assert.equal(own.text, full.text);
    assert.deepEqual(ids(readTable(own.text)), ['job-owner']);
  });
  test('a part past the end is not found; anything else after "?" is refused', async () => {
    assert.deepEqual([(await get(manager, `${MINE}?part=2`)).status, (await get(manager, `${MINE}?part=2`)).error], [404, 'no_such_part']);
    for (const q of ['?user_id=' + owner.id, '?part=0', '?x']) assert.deepEqual([(await get(manager, MINE + q)).status], [400], q);
    assert.equal((await get(manager, 'mine?x=1')).status, 400);
  });
  test('the download is recorded with who made it', async () => {
    const since = new Date();
    await get(manager, MINE);
    let rows = [];
    for (let i = 0; i < 60 && rows.length === 0; i++) {
      rows = await all(`SELECT actor_id, resource_id FROM iam.audit_event WHERE tenant_id = $1 AND action = 'farm.data_export.download' AND created_at >= $2`, [owner.tenant, since]);
      if (rows.length === 0) await new Promise((r) => { setTimeout(r, 50); });
    }
    assert.deepEqual(rows.map((r) => [r.actor_id, r.resource_id]), [[manager.id, 'my-satellite-builds.csv']]);
  });
});

describe('what stays as it was', () => {
  test('the owner\'s full download is unchanged: their own builds only, and the list counts the same', async () => {
    const list = await get(owner, '');
    assert.equal(list.status, 200, list.text);
    assert.equal(list.json.data.files.find((f) => f.file === 'scan-jobs.csv').total, 1);
    assert.deepEqual(ids(readTable((await get(owner, 'scan-jobs.csv')).text)), ['job-owner']);
  });
  test('managers and viewers still cannot use the full download', async () => {
    for (const who of [manager, viewer]) {
      for (const path of ['', 'scan-jobs.csv', 'everything.zip']) {
        const r = await get(who, path);
        assert.deepEqual([r.status, r.error], [403, 'account_owner_required'], path);
      }
    }
  });
  test('without signing in, nothing', async () => {
    for (const path of ['mine', MINE]) assert.equal((await get(null, path)).status, 401, path);
    const pass = await harness.passToken();
    assert.equal((await raw('GET', `/farm/data-export/${MINE}`, { pass, tenant: owner.tenant })).status, 401);
  });
  test('with the studio switched off, everyone still downloads their own builds (it is their data)', async () => {
    for (const off of ['planned', 'paused', 'retired']) {
      await state(off);
      assert.deepEqual(ids(await mine(manager)), ['job-manager', 'job-manager-old'], off);
      assert.equal((await get(manager, 'mine')).json?.data?.total, 2, off);
      assert.equal((await get(viewer, 'mine')).json?.data?.total, 0, off);
      assert.equal((await get(owner, 'scan-jobs.csv')).status, 200, off);
    }
  });
  test('with the studio taken out of every plan, the same', async () => {
    const plans = await all('SELECT plan_version_id, note FROM platform.plan_capability WHERE capability_id = $1', [STUDIO]);
    await harness.db.query('DELETE FROM platform.plan_capability WHERE capability_id = $1', [STUDIO]);
    try {
      assert.deepEqual(ids(await mine(manager)), ['job-manager', 'job-manager-old']);
      assert.equal((await get(manager, 'mine')).json?.data?.total, 2);
      for (const path of ['', 'scan-jobs.csv']) {
        const r = await get(manager, path);
        assert.deepEqual([r.status, r.error], [403, 'account_owner_required'], `still only the own builds: ${path}`);
      }
    } finally {
      for (const { plan_version_id: p, note } of plans) await harness.db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id, note) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [p, STUDIO, note]);
    }
  });
  test('one download at a time for the account, whoever asks', async () => {
    const held = await harness.db.connect();
    try {
      await held.query("SELECT pg_advisory_lock(hashtext('farm.data_export'), hashtext($1::text))", [owner.tenant]);
      const r = await get(manager, MINE);
      assert.deepEqual([r.status, r.error], [429, 'export_in_progress']);
      assert.equal((await get(manager, 'mine')).status, 200, 'the count is not held up');
      assert.equal((await get(rival, MINE)).status, 200, 'another account is not held up');
    } finally {
      await held.query("SELECT pg_advisory_unlock(hashtext('farm.data_export'), hashtext($1::text))", [owner.tenant]).catch(() => {});
      held.release();
    }
    assert.equal((await get(manager, MINE)).status, 200);
  });
});
