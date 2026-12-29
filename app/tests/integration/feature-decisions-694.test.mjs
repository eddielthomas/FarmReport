// The owner's feature decisions of 2026-12-29 (694_feature_decisions.sql): the regional
// trends wording is approved, so its limits stop calling it a draft; late-water alerts are
// emailed as well as shown, with the switch per kind kept. Nothing is switched on or approved.
//   node scripts/dev/test.mjs tests/integration/feature-decisions-694.test.mjs
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const harness = await import('./harness.mjs');
const { start, stop } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const SQL = new URL('../../api/v1/db/sql/694_feature_decisions.sql', import.meta.url);

async function snapshot() {
  const plans = await all('SELECT plan_key, version, status, approved_at, price FROM platform.plan_version ORDER BY plan_key, version');
  const caps = await all('SELECT id, state, built, limits_text FROM platform.capability ORDER BY id');
  const kinds = await all('SELECT kind, capability_id, emails, reason, updated_by FROM platform.alert_kind_email ORDER BY kind');
  const checks = await all('SELECT capability_id, gate FROM platform.capability_check ORDER BY 1, 2');
  return { plans, caps, kinds, checks };
}
const cap = async (id) => (await all('SELECT state, limits_text FROM platform.capability WHERE id = $1', [id]))[0];

before(start);
after(stop);

describe('694', () => {
  test('regional trends: the limits no longer say the wording is a draft, and keep the rest', async () => {
    const r = await cap('regional-intel');
    if (!r?.limits_text) return;   // the feature's own migration is not loaded in this run
    assert.doesNotMatch(r.limits_text, /draft|not approved/i);
    assert.match(r.limits_text, /^Shows groups of farms only, never one farm\./);
    assert.match(r.limits_text, /It does not say why a group differs from another\.$/);
  });
  test('late water: emailed from the start, with its switch kept for staff', async () => {
    const rows = await all(`SELECT capability_id, emails, updated_by FROM platform.alert_kind_email WHERE kind = 'water-late'`);
    assert.deepEqual(rows, [{ capability_id: 'water-arrival', emails: true, updated_by: null }]);
    const w = await cap('water-arrival');
    if (w?.limits_text) {
      assert.match(w.limits_text, /shown on screen and emailed to the people who get farm alerts\. Report\.Farm can switch these emails off\.$/);
      assert.doesNotMatch(w.limits_text, /not emailed/);
    }
  });
  test('nothing switched on, no plan approved', async () => {
    const { plans, caps } = await snapshot();
    assert.ok(plans.every((p) => p.status === 'draft' && p.approved_at === null));
    for (const id of ['regional-intel', 'water-arrival']) {
      const c = caps.find((x) => x.id === id);
      if (c) assert.equal(c.state, 'planned', id);
    }
  });
  test('running it again changes nothing', async () => {
    const was = await snapshot();
    await harness.db.query(await readFile(SQL, 'utf8'));
    assert.deepEqual(await snapshot(), was);
  });
});
