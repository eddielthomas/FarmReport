// With FARM_RF2 off, sensor disagreement is not there at all: 404 for everyone, even with
// the capability switched on and in the plan. Also: the migration marks the catalogue row
// built without touching its state, and is safe to run again.
delete process.env.FARM_RF2;

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const CAPS = ['sensor-disagreement', 'electrical-iq', 'farm-instruments', 'farm-consent'];

let owner; let viewer; let farm; let zone;
before(async () => {
  await start();
  [owner, viewer] = await Promise.all([login('owner', 'demo-buyer'), login('viewer', 'demo-buyer')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [owner.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
});
after(stop);

test('the migration marks the row built, with honest wording, and leaves its state alone', async () => {
  const [r] = await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'sensor-disagreement'`);
  assert.deepEqual([r.built, r.state], [true, 'planned']);
  assert.match(r.limits_text, /provisional/);
  assert.match(r.limits_text, /data agreement/);
  assert.match(r.limits_text, /never that irrigation should change/);
  assert.deepEqual(await all(`SELECT gate FROM platform.capability_check WHERE capability_id = 'sensor-disagreement'`), [{ gate: 'tests' }]);
});

test('every route answers 404 and nothing is stored', async () => {
  await all(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [CAPS]);
  await all('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  await all(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v1')`, [owner.tenant, farm]);
  const path = `/farm/farms/${farm}/sensor-disagreement`;
  for (const who of [owner, viewer]) assert.equal((await who.get(path)).status, 404);
  assert.equal((await owner.put(`${path}/zones/${zone}/pair`, { probe_id: zone, estimate_depth_cm: 30, support_note: 'abc' })).status, 404);
  assert.equal((await owner.del(`${path}/zones/${zone}/pair`)).status, 404);
  assert.deepEqual(await all('SELECT count(*)::int AS n FROM farm.sensor_pair'), [{ n: 0 }]);
});

test('the migration is safe to run again', async () => {
  const before = await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'sensor-disagreement'`);
  await harness.db.query(readFileSync(new URL('../../api/v1/db/sql/667_feat_sensor-disagreement.sql', import.meta.url), 'utf8'));
  await harness.db.query(readFileSync(new URL('../../api/v1/db/sql/667_feat_sensor-disagreement.sql', import.meta.url), 'utf8'));
  assert.deepEqual(await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'sensor-disagreement'`), before);
  assert.deepEqual(await all(`SELECT count(*)::int AS n FROM platform.capability_check WHERE capability_id = 'sensor-disagreement'`), [{ n: 1 }]);
});
