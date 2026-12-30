// The catalogue fixes of 2026-12-29 (692_quick_fixes.sql): the Free trial's draft gets
// change-alerts, which action-cards needs, and 'Regional intelligence' is called
// 'Regional trends'. Only drafts change; nothing is switched on, approved or repriced.
//   TEST_PGDATABASE=..._test TEST_API_PORT=... node --test tests/integration/quick-fixes-692.test.mjs
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const harness = await import('./harness.mjs');
const { start, stop } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const SQL = new URL('../../api/v1/db/sql/692_quick_fixes.sql', import.meta.url);

const inTrial = async () => (await all(
  `SELECT pc.capability_id FROM platform.plan_capability pc JOIN platform.plan_version p ON p.id = pc.plan_version_id
    WHERE p.plan_key = 'trial' AND p.status = 'draft' ORDER BY 1`)).map((r) => r.capability_id);
async function snapshot() {
  const plans = await all(
    `SELECT p.plan_key, p.version, p.status, p.approved_at, p.price, p.limits, p.credits,
            array_agg(pc.capability_id ORDER BY pc.capability_id) AS caps
       FROM platform.plan_version p LEFT JOIN platform.plan_capability pc ON pc.plan_version_id = p.id
      GROUP BY p.id ORDER BY p.plan_key, p.version`);
  const caps = await all('SELECT id, name, state, built, depends_on, credits FROM platform.capability ORDER BY id');
  return { plans, caps };
}

before(start);
after(stop);

describe('692', () => {
  test('the Free trial has change-alerts, and everything action-cards needs', async () => {
    const trial = await inTrial();
    for (const id of ['action-cards', 'change-alerts', 'zone-rules', 'crop-health', 'scan.optical']) assert.ok(trial.includes(id), id);
    const deps = await all(`SELECT id, depends_on FROM platform.capability WHERE id = ANY($1)`, [['action-cards', 'change-alerts', 'zone-rules', 'crop-health']]);
    assert.deepEqual(Object.fromEntries(deps.map((d) => [d.id, d.depends_on])),
      { 'action-cards': ['change-alerts'], 'change-alerts': ['zone-rules'], 'zone-rules': ['crop-health'], 'crop-health': ['scan.optical'] });
  });
  test('only the trial gained a capability, and the other plans are as the seed left them', async () => {
    const plans = await all(
      `SELECT p.plan_key FROM platform.plan_capability pc JOIN platform.plan_version p ON p.id = pc.plan_version_id
        WHERE pc.capability_id = 'change-alerts' ORDER BY 1`);
    assert.deepEqual(plans.map((r) => r.plan_key), ['buyer', 'enterprise', 'growth', 'starter', 'trial']);
  });
  test('Regional trends, under the same id', async () => {
    const [r] = await all(`SELECT id, name FROM platform.capability WHERE id = 'regional-intel'`);
    assert.deepEqual(r, { id: 'regional-intel', name: 'Regional trends' });
    assert.equal((await all(`SELECT 1 FROM platform.capability WHERE name = 'Regional intelligence'`)).length, 0);
  });
  test('nothing switched on, no plan approved, no price changed', async () => {
    const { plans, caps } = await snapshot();
    assert.ok(plans.every((p) => p.status === 'draft' && p.approved_at === null));
    const trial = plans.find((p) => p.plan_key === 'trial');
    assert.deepEqual([trial.price, trial.credits], [{ free_days: 14, card_required: true }, { once: 100 }]);   // 100 since 693
    for (const id of ['change-alerts', 'action-cards', 'regional-intel']) assert.equal(caps.find((c) => c.id === id).state, 'planned', id);
  });
  test('running it again changes nothing, and it puts back only what it adds', async () => {
    const was = await snapshot();
    await harness.db.query(await readFile(SQL, 'utf8'));
    assert.deepEqual(await snapshot(), was);
    // Taken out of the trial by hand, it comes back; nothing else in the trial moves.
    await all(`DELETE FROM platform.plan_capability pc USING platform.plan_version p
                WHERE p.id = pc.plan_version_id AND p.plan_key = 'trial' AND pc.capability_id = 'change-alerts'`);
    await harness.db.query(await readFile(SQL, 'utf8'));
    assert.deepEqual((await snapshot()).plans, was.plans);
  });
});
