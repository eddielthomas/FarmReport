// With FARM_RF2 off, the science import and its three views are not there at all: 404 for
// everyone, staff included, even with the capabilities switched on and in the plan.
delete process.env.FARM_RF2;

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { doc } from '../fixtures/science-estimates-doc.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const CAPS = ['thermal-iq', 'electrical-iq', 'ground-iq'];

let viewer; let admin; let farm;
before(async () => {
  await start();
  [viewer, admin] = await Promise.all([login('viewer', 'demo-buyer'), login('admin', 'demo-buyer')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [viewer.tenant]);
  await all(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [CAPS]);
  await all('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  await all(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v1')`, [viewer.tenant, farm]);
});
after(stop);

test('every route answers 404 and nothing is stored', async () => {
  for (const view of CAPS) {
    for (const who of [viewer, admin]) assert.equal((await who.get(`/farm/farms/${farm}/${view}`)).status, 404, `${view}`);
  }
  assert.equal((await admin.get(`/farm/farms/${farm}/science-estimates`)).status, 404);
  const r = await admin.post(`/farm/farms/${farm}/science-estimates`, { document: doc({}, []), zone_map: {}, origin: 'observed' });
  assert.equal(r.status, 404);
  assert.deepEqual(await all('SELECT count(*)::int AS n FROM farm.science_import'), [{ n: 0 }]);
});

test('the migrations still ran: the catalogue rows are marked built with their wording', async () => {
  const rows = await all('SELECT id, built, summary, limits_text FROM platform.capability WHERE id = ANY($1) ORDER BY id', [CAPS]);
  assert.equal(rows.length, 3);
  for (const r of rows) {
    assert.equal(r.built, true, r.id);
    assert.ok(r.summary.length > 40 && r.limits_text.length > 80, r.id);
    assert.match(r.limits_text, /provisional|not a probe reading/);
  }
  const checks = await all(`SELECT capability_id FROM platform.capability_check WHERE capability_id = ANY($1) AND gate = 'tests' ORDER BY 1`, [CAPS]);
  assert.deepEqual(checks.map((c) => c.capability_id), ['electrical-iq', 'ground-iq', 'thermal-iq']);
});

test('the migrations are safe to run again', async () => {
  const { runMigrations } = await import('../../api/v1/db/migrate.mjs');
  const { readFileSync } = await import('node:fs');
  for (const n of ['662_feat_science-estimates', '663_feat_thermal-iq', '664_feat_electrical-iq', '665_feat_ground-iq']) {
    await harness.db.query(readFileSync(new URL(`../../api/v1/db/sql/${n}.sql`, import.meta.url), 'utf8'));
  }
  await runMigrations(harness.db, { log: () => {} });
  const [{ n }] = await all('SELECT count(*)::int AS n FROM platform.capability_check WHERE capability_id = ANY($1)', [CAPS]);
  assert.equal(n, 3);
});
