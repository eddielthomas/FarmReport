// The FEMA USA Structures loader, run as the owner would run it, into the throwaway test
// database; then the structures page reads what it loaded. The file is made up: five
// buildings and one without a footprint around the demo farm (tests/fixtures/fema-structures).
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeSources } from '../fixtures/structures-sources.mjs';

const PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 2;
process.env.STRUCTURES_WATER_URL = `http://127.0.0.1:${PORT}/usgs`;
process.env.STRUCTURES_PLACES_URL = `http://127.0.0.1:${PORT}/noaa`;
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURE = join(APP, 'tests', 'fixtures', 'fema-structures', 'IA_Structures_20260913.geojson');
const CAP = 'scan.structures';

// Runs the loader with the test database's settings → { code, out }.
function loader(args, env = {}) {
  return new Promise((ok) => {
    const child = spawn(process.execPath, ['scripts/data/load-fema-structures.mjs', ...args], {
      cwd: APP, env: { ...process.env, FARM_SCRIPT_ALLOW_REMOTE_DB: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => ok({ code, out }));
  });
}
const edition = async (state = 'IA') => (await all(
  `SELECT state, to_char(edition, 'YYYY-MM-DD') AS edition, file_name, source_url, rows, skipped FROM platform.fema_structure_edition WHERE state = $1`, [state]))[0];
const partitions = async () => (await all(
  `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'platform.fema_structure'::regclass ORDER BY 1`)).map((r) => r.relname);
const leftovers = async () => (await all(`SELECT tablename FROM pg_tables WHERE schemaname = 'platform' AND tablename LIKE 'fema_structure_%_load'`)).length;

let src; let owner; let farm; let tmp;
const look = async () => { const r = await owner.get(`/farm/farms/${farm}/structures`); assert.equal(r.status, 200, r.text); return r.data; };

before(async () => {
  src = await startFakeSources(PORT);
  await start();
  tmp = await mkdtemp(join(tmpdir(), 'fema-loader-test-'));
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [CAP]);
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = $1`, [CAP]);
  owner = await login('owner', 'demo-buyer');
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [owner.tenant]);
  await db.query('UPDATE farm.farm_profile SET boundaries = ST_Multi(ST_MakeEnvelope(-93.70, 41.99, -93.66, 42.02, 4326))::geography WHERE id = $1', [farm]);
});
after(async () => { try { await stop(); } finally { await src.close(); await rm(tmp, { recursive: true, force: true }); } });
beforeEach(async () => { src.reset(); src.calls.length = 0; await db.query('DELETE FROM farm.farm_structures'); });

describe('loading a state', () => {
  test('before any file is loaded, the farm\'s buildings are "not loaded", never "none"', async () => {
    const r = await look();
    assert.deepEqual([r.status, r.buildings.status, r.ponds.status], ['ok', 'not_loaded', 'ok']);
    assert.deepEqual(r.buildings.missing, [{ state: 'IA', name: 'Iowa' }]);
    assert.equal(src.sent('buildings').length, 0, 'nobody else is asked instead');
  });
  test('the file goes in, with only the fields we use, and the page reads it', async () => {
    const run = await loader(['--state', 'IA', '--file', FIXTURE]);
    assert.equal(run.code, 0, run.out);
    assert.match(run.out, /IA: live\. 5 buildings, edition 2026-09-13/);
    assert.match(run.out, /IA: size new, [1-9]\d* kB; all states [1-9]\d* kB/, 'the partition\'s size, not the empty parent\'s');
    assert.deepEqual(await edition(), { state: 'IA', edition: '2026-09-13', file_name: 'IA_Structures_20260913.geojson', source_url: null, rows: 5, skipped: 1 });
    assert.deepEqual(await partitions(), ['fema_structure_ia']);
    assert.equal(await leftovers(), 0);
    const cols = (await all(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'platform' AND table_name = 'fema_structure_ia' ORDER BY ordinal_position`)).map((c) => c.column_name);
    assert.deepEqual(cols, ['state', 'edition', 'occ_cls', 'prim_occ', 'sqfeet', 'image_date', 'latitude', 'longitude', 'geom', 'loaded_at'], 'no address, height or id');
    const rows = await all(`SELECT occ_cls, sqfeet, to_char(image_date, 'YYYY-MM-DD') AS imaged, ST_GeometryType(geom) AS t FROM platform.fema_structure ORDER BY sqfeet NULLS LAST`);
    assert.deepEqual(rows.map((x) => [x.occ_cls, x.sqfeet, x.imaged, x.t]), [
      ['Residential', 1800, '2025-07-14', 'ST_MultiPolygon'], ['Residential', 2397.6, '2025-07-14', 'ST_MultiPolygon'],
      ['Agriculture', 5200.4, '2025-07-14', 'ST_MultiPolygon'], ['Commercial', 90000, '2025-07-14', 'ST_MultiPolygon'], ['Unclassified', null, null, 'ST_MultiPolygon']]);

    const r = await look();
    const b = r.buildings;
    assert.equal(b.status, 'ok');
    assert.deepEqual([b.count, b.total_sqft, b.unsized, b.unplaced], [3, 7598, 1, 0], 'the one outside the outline and the far one are not counted');
    assert.deepEqual(b.largest.map((x) => [x.kind, x.use, x.sqft]),
      [['Agriculture', 'Agriculture', 5200], ['Residential', 'Single Family Dwelling', 2398], [null, 'Unclassified', null]]);
    assert.deepEqual([b.imaged_from, b.imaged_to, b.editions], ['2025-07-14', '2025-07-14', [{ state: 'IA', edition: '2026-09-13' }]]);
    assert.equal(src.sent('buildings').length, 0, 'no outside call for buildings');
    const credit = r.sources.find((x) => x.part === 'buildings');
    assert.deepEqual([credit.licence, credit.url], ['CC BY 4.0', 'https://gis-fema.hub.arcgis.com/pages/usa-structures-data']);
  });
  test('loading the same file again gives the same table', async () => {
    const before = await all('SELECT occ_cls, sqfeet, ST_AsText(geom) AS g FROM platform.fema_structure ORDER BY 1, 2, 3');
    const run = await loader(['--state', 'ia', '--file', FIXTURE]);
    assert.equal(run.code, 0, run.out);
    assert.deepEqual(await all('SELECT occ_cls, sqfeet, ST_AsText(geom) AS g FROM platform.fema_structure ORDER BY 1, 2, 3'), before);
    assert.deepEqual(await partitions(), ['fema_structure_ia']);
    assert.equal((await edition()).rows, 5);
    assert.match(run.out, /IA: size \d+ kB, was \d+ kB \([+-]\d+ kB\); all states \d+ kB/);
  });
  test('a converted file records the FEMA zip it came from and its address', async () => {
    const IOWA = 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/Iowa/IA_Structures_20260913.zip';
    const named = await loader(['--state', 'IA', '--file', FIXTURE, '--source-name', 'IA_Structures_20260913.zip']);
    assert.equal(named.code, 0, named.out);
    assert.match(named.out, /reading IA_Structures_20260913\.geojson \(edition 2026-09-13, from IA_Structures_20260913\.zip at https:\/\/fema-femadata/);
    assert.deepEqual(await edition(), { state: 'IA', edition: '2026-09-13', file_name: 'IA_Structures_20260913.zip', source_url: IOWA, rows: 5, skipped: 1 });

    const other = 'https://example.org/mirror/IA_Structures_20260913.zip';
    const byUrl = await loader(['--state', 'IA', '--file', FIXTURE, '--source-url', other]);
    assert.equal(byUrl.code, 0, byUrl.out);
    assert.deepEqual([(await edition()).file_name, (await edition()).source_url], ['IA_Structures_20260913.zip', other]);

    // the edition comes from the zip's name when the converted file's does not say it
    const plain = join(tmp, 'converted.geojson');
    await copyFile(FIXTURE, plain);
    const fromZip = await loader(['--state', 'IA', '--file', plain, '--source-name', 'IA_Structures_20260913.zip']);
    assert.equal(fromZip.code, 0, fromZip.out);
    assert.deepEqual([(await edition()).edition, (await edition()).file_name, (await edition()).source_url], ['2026-09-13', 'IA_Structures_20260913.zip', IOWA]);

    const wrong = await loader(['--state', 'IA', '--file', plain, '--source-name', 'Deliverable20250606NC.zip']);
    assert.equal(wrong.code, 2, wrong.out);
    assert.match(wrong.out, /NC's file, not IA's/);
    const clash = await loader(['--state', 'IA', '--file', FIXTURE, '--source-name', 'IA_Structures_20260913.zip', '--source-url', 'https://example.org/IA_Structures_20250101.zip']);
    assert.equal(clash.code, 2, clash.out);
    assert.match(clash.out, /different files/);
    assert.equal((await edition()).source_url, IOWA, 'a refused run changes nothing');
    assert.equal(await leftovers(), 0);
  });
  test('GeoJSONSeq, and a file without middle fields takes each footprint\'s middle', async () => {
    const line = (lon, lat) => JSON.stringify({ type: 'Feature', properties: { OCC_CLS: 'Agriculture', PRIM_OCC: 'Agriculture', SQFEET: 800 },
      geometry: { type: 'Polygon', coordinates: [[[lon, lat], [lon + 0.0002, lat], [lon + 0.0002, lat + 0.0002], [lon, lat + 0.0002], [lon, lat]]] } });
    const file = join(tmp, 'nebraska.geojsonl');
    await writeFile(file, `\u001e${line(-96.70, 40.80)}\n${line(-96.71, 40.81)}\n`);
    try {
      const run = await loader(['--state', 'NE', '--file', file, '--edition', '2026-09-13']);
      assert.equal(run.code, 0, run.out);
      const rows = await all(`SELECT latitude, longitude FROM platform.fema_structure WHERE state = 'NE' ORDER BY longitude`);
      assert.equal(rows.length, 2);
      assert.ok(Math.abs(rows[1].latitude - 40.8001) < 1e-6 && Math.abs(rows[1].longitude + 96.6999) < 1e-6, JSON.stringify(rows[1]));
      assert.deepEqual(await partitions(), ['fema_structure_ia', 'fema_structure_ne']);
    } finally {
      await db.query('ALTER TABLE platform.fema_structure DETACH PARTITION platform.fema_structure_ne');
      await db.query('DROP TABLE platform.fema_structure_ne');
      await db.query(`DELETE FROM platform.fema_structure_edition WHERE state = 'NE'`);
    }
  });
});

describe('what it refuses', () => {
  test('a file that is not FEMA\'s changes nothing', async () => {
    const file = join(tmp, 'IA_Structures_20270101.geojsonl');
    await writeFile(file, `${JSON.stringify({ type: 'Feature', properties: { name: 'a shed' }, geometry: { type: 'Point', coordinates: [-93.68, 42] } })}\n`);
    const run = await loader(['--state', 'IA', '--file', file]);
    assert.equal(run.code, 2, run.out);
    assert.match(run.out, /has no OCC_CLS, PRIM_OCC, SQFEET field/);
    assert.equal((await edition()).edition, '2026-09-13');
    assert.equal((await all('SELECT count(*)::int AS n FROM platform.fema_structure')).at(0).n, 5);
    assert.equal(await leftovers(), 0);
    assert.equal((await look()).buildings.count, 3);
  });
  test('a broken line part way through changes nothing', async () => {
    const file = join(tmp, 'IA_Structures_20270102.geojsonl');
    const good = JSON.stringify({ type: 'Feature', properties: { OCC_CLS: 'Agriculture', PRIM_OCC: 'Agriculture', SQFEET: 1 }, geometry: { type: 'Polygon', coordinates: [[[-93.68, 42], [-93.679, 42], [-93.679, 42.001], [-93.68, 42]]] } });
    await writeFile(file, `${good}\n{"type": "Feature", "prop\n`);
    const run = await loader(['--state', 'IA', '--file', file]);
    assert.equal(run.code, 2, run.out);
    assert.match(run.out, /line 2 is not a GeoJSON feature/);
    assert.equal((await edition()).edition, '2026-09-13');
    assert.equal(await leftovers(), 0);
  });
  test('an older edition than the one loaded, unless asked', async () => {
    const older = join(tmp, 'IA_Structures_20250101.geojson');
    await copyFile(FIXTURE, older);
    const run = await loader(['--state', 'IA', '--file', older]);
    assert.equal(run.code, 2, run.out);
    assert.match(run.out, /--allow-older/);
    assert.equal((await edition()).edition, '2026-09-13');
    const anyway = await loader(['--state', 'IA', '--file', older, '--allow-older']);
    assert.equal(anyway.code, 0, anyway.out);
    assert.equal((await edition()).edition, '2025-01-01');
    assert.equal((await loader(['--state', 'IA', '--file', FIXTURE])).code, 0);
    assert.equal((await edition()).edition, '2026-09-13');
  });
  test('another state\'s file, or the development database', async () => {
    const wrong = await loader(['--state', 'NE', '--file', FIXTURE]);
    assert.equal(wrong.code, 2);
    assert.match(wrong.out, /IA's file, not NE's/);
    const dev = await loader(['--state', 'IA', '--file', FIXTURE], { PGDATABASE: 'farm' });
    assert.equal(dev.code, 2);
    assert.match(dev.out, /development database/);
  });
});
