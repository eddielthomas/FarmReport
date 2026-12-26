// NDVI the old crop reader stored outside -1..1 (or from too few pixels) is set aside by
// 630_reader_invalid_ndvi.sql, and nothing built on readings sees it again; the engine
// never stores such a value now (docs/core/reader-fix.md).
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODE = join(tmpdir(), `fake-reader-invalid-${process.pid}`);
process.env.PYTHON_BIN = process.execPath;
process.env.CROP_READER_SCRIPT = fileURLToPath(new URL('../fixtures/fake-reader.mjs', import.meta.url));
process.env.FAKE_READER_MODE_FILE = MODE;
// Stands in for scan.optical: one impossible value and one real one per zone (history test).
process.env.SCAN_ADAPTERS = fileURLToPath(new URL('../fixtures/impossible-adapter.mjs', import.meta.url));
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { checkFarm } = await import('../../api/v1/farm/change-alerts.mjs');
const { storeReading } = await import('../../api/v1/farm/scans/engine.mjs');
const history = await import('../../api/v1/farm/history.mjs');
const MIGRATION = readFileSync(fileURLToPath(new URL('../../api/v1/db/sql/630_reader_invalid_ndvi.sql', import.meta.url)), 'utf8');

let ops; let farm; let zone; let scan;
const at = (ago) => new Date(Date.now() - ago * 86_400_000);
// A pass Earth Search flags boa_offset_applied=false (listed in 630), and one it flags true.
const TWICE = 'S2B_10SEH_20250222_0_L2A';
const FINE = 'S2B_10SEH_20250123_0_L2A';
const put = (ago, value, props = {}, scene = FINE) => db.query(
  `INSERT INTO farm.observation (tenant_id, scan_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at, scene_id, props)
   VALUES ($1,$2,$3,$4,$5,'ndvi',$6,'index','satellite',$7,$8,$9::jsonb)`,
  [ops.tenant, scan, farm, zone, `ndvi:${zone}:${ago}`, value, at(ago), scene, JSON.stringify({ pixels: 118, ...props })]);
const GOOD = [[30, 0.6], [20, 0.61], [6, 0.6], [1, 0.6]];
// Two passes as the old reader stored them: the offset taken off twice, dark winter ground below zero.
const BAD = [[12, 97705212254824.69, { p10: 1.4589, median: 2.8405, p90: 17.8831 }, TWICE], [10, 4.1, { p10: 0.66, median: 1.38, p90: 4.82 }, TWICE]];
const alerts = () => all(`SELECT id, status, close_reason, close_note, dedup_key, evidence, updated_at FROM farm.alert WHERE zone_id = $1 ORDER BY created_at`, [zone]);

before(async () => {
  writeFileSync(MODE, 'ok');
  await start();
  ops = await login('ops', 'demo-buyer');
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [ops.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  [{ id: scan }] = await all(`INSERT INTO farm.scan (tenant_id, farm_id, source, status) VALUES ($1, $2, 'scan.optical', 'complete') RETURNING id`, [ops.tenant, farm]);
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id IN ('scan.optical', 'crop-health', 'zone-rules', 'change-alerts')`);
});
after(async () => { await stop(); rmSync(MODE, { force: true }); });

describe('readings the old reader got wrong', () => {
  test('before 630 they raise a false alert; 630 closes it, and alerts and crop health skip them', async () => {
    for (const r of [...GOOD, ...BAD]) await put(...r);
    // The control: stored as NDVI, the impossible values look like a huge drop, and the
    // alert can never recover to a "before" of 1e14, so it would block the zone for good.
    assert.deepEqual(await checkFarm(ops.tenant, farm), { opened: 1, recovered: 0 });
    const [raised] = await alerts();
    assert.equal(raised.status, 'open');
    assert.equal(raised.evidence.before.value, 97705212254824.69);

    await db.query(MIGRATION);
    const [closed, ...more] = await alerts();
    assert.equal(more.length, 0, 'closed, not deleted, and nothing new');
    assert.equal(closed.id, raised.id);
    assert.equal(closed.status, 'resolved');
    assert.equal(closed.close_reason, 'invalid_reading');
    assert.match(closed.close_note, /630_reader_invalid_ndvi/);
    assert.equal(closed.dedup_key, `invalid:${raised.id}:${raised.dedup_key}`);
    assert.deepEqual(closed.evidence, raised.evidence, 'the evidence stays as it was');
    assert.deepEqual(await checkFarm(ops.tenant, farm), { opened: 0, recovered: 0 });
    const r = await ops.get(`/farm/farms/${farm}/crop-health`);
    assert.equal(r.status, 200, r.text);
    const shown = r.data.zones.find((z) => z.zone_id === zone).readings.map((x) => x.value);
    assert.deepEqual(shown, GOOD.map(([, v]) => v));
    const raw = await ops.get(`/farm/observations?farm_id=${farm}&measurement=ndvi`);
    assert.equal(raw.status, 200, raw.text);
    assert.ok(JSON.stringify(raw.data).includes('0.61') && !JSON.stringify(raw.data).includes('97705212254824'));

    // A real drop in the same zone now opens an alert: nothing is left blocking it.
    await put(0.5, 0.3); await put(0.25, 0.3);
    assert.deepEqual(await checkFarm(ops.tenant, farm), { opened: 1, recovered: 0 });
    const live = (await alerts()).filter((a) => a.status === 'open');
    assert.equal(live.length, 1);
    assert.equal(live[0].evidence.before.value, 0.61);
  });

  test('they are kept as evidence, marked with why, and running 630 again changes nothing', async () => {
    const kept = await all(`SELECT external_id, value::float8 AS value, scene_id, props FROM farm.observation
                             WHERE zone_id = $1 AND measurement = 'ndvi_invalid' ORDER BY acquired_at`, [zone]);
    assert.deepEqual(kept.map((k) => [k.external_id, k.value, k.scene_id]),
      [[`invalid:ndvi:${zone}:12`, 97705212254824.69, 'S2B_10SEH_20250222_0_L2A'], [`invalid:ndvi:${zone}:10`, 4.1, 'S2B_10SEH_20250222_0_L2A']]);
    for (const k of kept) {
      assert.deepEqual(k.props.invalid.reasons, ['offset_subtracted_twice', 'outside_range']);
      assert.equal(k.props.invalid.set_aside_by, '630_reader_invalid_ndvi.sql');
      assert.equal(k.props.p90 > 1, true, 'the pixel statistics stay');
    }
    const before = await all('SELECT id, measurement, external_id, updated_at FROM farm.observation ORDER BY id');
    const alertsBefore = await alerts();
    await db.query(MIGRATION);
    assert.deepEqual(await all('SELECT id, measurement, external_id, updated_at FROM farm.observation ORDER BY id'), before);
    assert.deepEqual(await alerts(), alertsBefore, 'the real alert stays open; the closed one is not touched again');
  });

  test('a value inside -1..1 is set aside when its pixels were not, or were too few', async () => {
    await put(40, 0.82, { p10: 0.41, median: 0.77, p90: 1.33 });   // a tenth of its pixels above 1
    await put(41, 0.55, { p10: 0.5, median: 0.55, p90: 0.6, pixels: 21 });
    await put(42, 0.7, { p10: 0.6, median: 0.7, p90: 0.8, pixels: 25 });   // fine: stays
    await put(43, 0.45, { p10: 0.4, median: 0.45, p90: 0.5 }, TWICE);      // looks fine, but its pass had the offset taken off twice
    await db.query(MIGRATION);
    const rows = await all(`SELECT external_id, measurement, props->'invalid'->'reasons' AS why FROM farm.observation
                             WHERE zone_id = $1 AND external_id LIKE '%:4_' ORDER BY external_id`, [zone]);
    assert.deepEqual(rows.map((x) => [x.external_id.replace(`${zone}:`, ''), x.measurement, x.why]), [
      ['invalid:ndvi:40', 'ndvi_invalid', ['pixels_outside_range']],
      ['invalid:ndvi:41', 'ndvi_invalid', ['too_few_pixels']],
      ['invalid:ndvi:43', 'ndvi_invalid', ['offset_subtracted_twice']],
      ['ndvi:42', 'ndvi', null],
    ]);
  });

  test('the engine stores no NDVI outside -1..1, from any adapter', async () => {
    const row = { zone_id: zone, date: '2025-02-22', acquired_at: '2025-02-22T19:00:00Z', scene_id: 'S2B_10SEH_20250222_0_L2A',
      values: [{ measurement: 'ndvi', value: 2.84, unit: 'index', detail: { pixels: 118 } }] };
    const said = []; const warn = console.warn; console.warn = (...a) => said.push(a.join(' '));
    try {
      assert.equal(await storeReading({ tenant: { id: ops.tenant } }, { adapterId: 'scan.optical', runId: scan, farmId: farm, row }), false);
    } finally { console.warn = warn; }
    assert.equal(said.length, 1);
    assert.match(said[0], /impossible value not stored scan\.optical ndvi 2\.84 .*2025-02-22 S2B_10SEH_20250222_0_L2A/);
    assert.deepEqual(await all(`SELECT 1 FROM farm.observation WHERE external_id = $1`, [`ndvi:${zone}:2025-02-22`]), []);
    row.values[0].value = 0.31;
    assert.equal(await storeReading({ tenant: { id: ops.tenant } }, { adapterId: 'scan.optical', runId: scan, farmId: farm, row }), true);
  });

  test('the readings list leaves set-aside rows out, unless staff ask for them', async () => {
    const admin = await login('admin', 'demo-buyer');
    const has = (r) => r.data.some((x) => x.measurement === 'ndvi_invalid');
    for (const path of [`/farm/observations?farm_id=${farm}`, `/farm/observations?farm_id=${farm}&measurement=ndvi_invalid`,
      `/farm/observations?farm_id=${farm}&include_set_aside=1`]) {
      const r = await ops.get(path);
      assert.equal(r.status, 200, r.text);
      assert.equal(has(r), false, `a customer never gets them: ${path}`);
    }
    const plain = await admin.get(`/farm/observations?farm_id=${farm}`);
    assert.equal(plain.status, 200, plain.text);
    assert.equal(has(plain), false, 'staff get them only when they ask');
    assert.ok(plain.data.some((x) => x.measurement === 'ndvi'));
    const asked = await admin.get(`/farm/observations?farm_id=${farm}&measurement=ndvi_invalid&limit=5000`);
    assert.ok(asked.data.length >= 2 && asked.data.every((x) => x.measurement === 'ndvi_invalid'));
    assert.ok(JSON.stringify(asked.data).includes('97705212254824'));
    const every = await admin.get(`/farm/observations?farm_id=${farm}&include_set_aside=1&limit=5000`);
    assert.ok(has(every) && every.data.some((x) => x.measurement === 'ndvi'));
  });

  test('the history backfill does not count a refused impossible value as read', async () => {
    const [{ id }] = await all(
      `INSERT INTO farm.history_chunk (tenant_id, farm_id, zone_id, season, starts, ends, status, attempts, started_at)
       VALUES ($1, $2, $3, 2019, '2019-01-01', '2019-12-31', 'running', 0, now()) RETURNING id`, [ops.tenant, farm, zone]);
    const said = []; const warn = console.warn; console.warn = (...a) => said.push(a.join(' '));
    let r;
    try {
      r = await history.read({ tenantId: ops.tenant, farmId: farm, season: 2019, start: '2019-01-01', end: '2019-12-31',
        chunks: [{ id, zone_id: zone, attempts: 0 }] });
    } finally { console.warn = warn; }
    assert.deepEqual(r, { error: null, readings: 1, done: 1, refused: 1 });
    assert.ok(said.some((l) => /\[history\] impossible value not stored .*2019-01-01 IMP2019-01-01/.test(l)), said.join('\n'));
    const [chunk] = await all('SELECT status, readings, errors FROM farm.history_chunk WHERE id = $1', [id]);
    assert.deepEqual(chunk, { status: 'done', readings: 1, errors: 0 });
    const stored = await all(`SELECT external_id, value::float8 AS value FROM farm.observation WHERE zone_id = $1 AND acquired_at >= '2019-01-01' AND acquired_at < '2020-01-01'`, [zone]);
    assert.deepEqual(stored, [{ external_id: `ndvi:${zone}:2019-12-31`, value: 0.31 }]);
  });
});
