// Crop health end to end: outline in, stored reading out, on the farm page and in a report.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODE = join(tmpdir(), `fake-reader-${process.pid}`);
process.env.PYTHON_BIN = process.execPath;
process.env.CROP_READER_SCRIPT = fileURLToPath(new URL('../fixtures/fake-reader.mjs', import.meta.url));
process.env.FAKE_READER_MODE_FILE = MODE;
const mode = (m) => writeFileSync(MODE, m);
// Imported late so the settings above are in place; `db` only exists after start().
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...args) => harness.db.query(...args) };

let a, b, grower, farmA;
const finished = async () => {
  for (let i = 0; i < 80; i++) {
    const { rows: [s] } = await db.query('SELECT * FROM farm.scan WHERE farm_id = $1 ORDER BY started_at DESC LIMIT 1', [farmA]);
    if (s && s.status !== 'running') return s;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('run never finished');
};
const forget = () => db.query(`UPDATE farm.scan SET started_at = started_at - interval '2 days'`);

before(async () => {
  mode('ok');
  await start();
  a = await login('ops', 'demo-buyer');
  b = await login('ops', 'acme-produce');
  grower = await login('grower', 'demo-buyer');
  farmA = (await db.query('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [a.tenant])).rows[0].id;
});
after(async () => { await stop(); rmSync(MODE, { force: true }); });

describe('crop health', () => {
  test('starts empty, not invented', async () => {
    const r = await a.get(`/farm/farms/${farmA}/crop-health`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.last_run, null);
    assert.deepEqual(r.data.zones.map((z) => [z.readings.length, z.latest]), [[0, null]]);
  });
  test('another customer can neither read nor start a run', async () => {
    assert.equal((await b.get(`/farm/farms/${farmA}/crop-health`)).status, 404);
    assert.equal((await b.post(`/farm/farms/${farmA}/crop-health/refresh`, {})).status, 404);
  });
  test('a view-only user cannot start a run', async () => {
    assert.equal((await grower.post(`/farm/farms/${farmA}/crop-health/refresh`, {})).status, 403);
  });
  test('nonsense history lengths are refused', async () => {
    for (const days of [0, -1, 1.5, '30', 100000]) {
      assert.equal((await a.post(`/farm/farms/${farmA}/crop-health/refresh`, { days })).status, 400);
    }
  });
  test('a run stores readings; the fresh drop is held back', async () => {
    mode('slow');
    const r = await a.post(`/farm/farms/${farmA}/crop-health/refresh`, {});
    assert.equal(r.status, 202, r.text);
    assert.equal((await a.post(`/farm/farms/${farmA}/crop-health/refresh`, {})).status, 409, 'second run while one is open');
    const s = await finished();
    assert.equal(s.status, 'complete', s.error);
    assert.deepEqual([s.result_summary.readings, s.result_summary.withheld, s.result_summary.errors], [4, 1, 0]);
    const z = (await grower.get(`/farm/farms/${farmA}/crop-health`)).data.zones[0];
    assert.deepEqual(z.readings.map((x) => x.status), ['ok', 'ok', 'ok', 'unconfirmed']);
    assert.equal(z.latest.value, 0.72);
    assert.equal(z.unconfirmed, true);
    assert.equal((await a.post(`/farm/farms/${farmA}/crop-health/refresh`, {})).status, 429);
  });
  test('running again updates instead of duplicating', async () => {
    mode('ok');
    await forget();
    assert.equal((await a.post(`/farm/farms/${farmA}/crop-health/refresh`, {})).status, 202);
    await finished();
    assert.equal((await db.query('SELECT count(*)::int AS n FROM farm.observation')).rows[0].n, 4);
  });
  test('the report carries the trusted number and says what it is not', async () => {
    const admin = await login('admin', 'demo-buyer');
    const period = { start: new Date(Date.now() - 40 * 86_400_000).toISOString(), end: new Date().toISOString() };
    const r = await admin.post('/farm/reports/generate', { farm_id: farmA, type: 'field', period });
    assert.equal(r.status, 201, r.text);
    const sec = r.data.sections.sections.find((x) => x.key === 'crop_health');
    assert.equal(sec.data.zones[0].latest_ndvi, 0.72);
    assert.equal(sec.data.zones[0].change, 0.22);
    assert.match(sec.notes.join(' '), /not been checked against field measurements/);
    assert.match(sec.notes.join(' '), /not used here/);
  });
  for (const m of ['crash', 'cut-short']) {
    test(`a reader that ends badly (${m}) is a failed run`, async () => {
      mode(m);
      await forget();
      assert.equal((await a.post(`/farm/farms/${farmA}/crop-health/refresh`, {})).status, 202);
      const s = await finished();
      assert.equal(s.status, 'failed');
      assert.match(s.error, /reader_failed/);
    });
  }
  test('the daily worker refreshes a due farm once', async () => {
    mode('ok');
    await forget();
    const { runDue } = await import('../../api/v1/farm/scans/engine.mjs');
    assert.equal(await runDue('scan.optical'), 1);
    assert.equal(await runDue('scan.optical'), 0);
  });
});
