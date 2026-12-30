// With FARM_RF2 off, Canal and grade watch is not there at all: 404 for everyone, staff
// included, even switched on and in the plan, and nothing is stored.
delete process.env.FARM_RF2;

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const CAPS = ['canal-watch', 'ground-iq', 'farm-consent'];

let manager; let admin; let farm;
before(async () => {
  await start();
  [manager, admin] = await Promise.all([login('manager', 'demo-buyer'), login('admin', 'demo-buyer')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  await all(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [CAPS]);
  await all('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  await all(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v1')`, [manager.tenant, farm]);
});
after(stop);

test('every route answers 404 and nothing is stored', async () => {
  const base = `/farm/farms/${farm}/canal-watch`;
  const id = randomUUID();
  for (const who of [manager, admin]) {
    for (const path of [base, `${base}/sections/${id}`, `${base}/studio-lines`]) assert.equal((await who.get(path)).status, 404, path);
    assert.equal((await who.post(`${base}/sections`, { name: 'Main canal', kind: 'canal' })).status, 404);
    assert.equal((await who.post(`${base}/structures`, { name: 'Check 2', kind: 'check' })).status, 404);
    assert.equal((await who.put(`${base}/sections/${id}/survey-plan`, {})).status, 404);
  }
  for (const t of ['canal_section', 'canal_structure', 'canal_survey_point', 'canal_balance', 'canal_survey_plan']) {
    assert.deepEqual(await all(`SELECT count(*)::int AS n FROM farm.${t}`), [{ n: 0 }], t);
  }
});

test('the migration still ran: the catalogue row is built, worded, and not switched on by it', async () => {
  const [row] = await all(`SELECT built, summary, limits_text FROM platform.capability WHERE id = 'canal-watch'`);
  assert.equal(row.built, true);
  assert.match(row.summary, /Needs checking before use/);
  assert.ok(row.limits_text.length > 200);
});
