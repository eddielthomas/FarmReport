// The draft plan changes of 2026-12-29 (693_plan_drafts.sql): the Free trial grants 100
// credits; Basic keeps the lender report and the field passport, each marked 'Needs a credit
// pack'; the four unbuilt paid imagery items are in no plan but stay 'Coming soon'; Buyer
// gets action cards and fix-check; radar moves from Basic to Pro. Only drafts change.
//   node scripts/dev/test.mjs tests/integration/plan-drafts-693.test.mjs
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const SQL = new URL('../../api/v1/db/sql/693_plan_drafts.sql', import.meta.url);
const IMAGERY = ['scan.sharp', 'sharp-imagery', 'scan.daily', 'scan.capture'];

const inPlan = async (key) => (await all(
  `SELECT pc.capability_id FROM platform.plan_capability pc JOIN platform.plan_version p ON p.id = pc.plan_version_id
    WHERE p.plan_key = $1 AND p.status = 'draft' ORDER BY 1`, [key])).map((r) => r.capability_id);
async function snapshot() {
  const plans = await all(
    `SELECT p.plan_key, p.version, p.status, p.approved_at, p.price, p.limits, p.credits,
            array_agg(pc.capability_id || '|' || pc.included || '|' || pc.note ORDER BY pc.capability_id) AS caps
       FROM platform.plan_version p LEFT JOIN platform.plan_capability pc ON pc.plan_version_id = p.id
      GROUP BY p.id ORDER BY p.plan_key, p.version`);
  const caps = await all('SELECT id, name, state, built, depends_on, credits FROM platform.capability ORDER BY id');
  return { plans, caps };
}
// Everything a plan holds, with everything it depends on, is in the plan.
async function missingDeps(key) {
  return all(
    `SELECT pc.capability_id AS id, d AS needs FROM platform.plan_capability pc
       JOIN platform.plan_version p ON p.id = pc.plan_version_id AND p.plan_key = $1 AND p.status = 'draft'
       JOIN platform.capability k ON k.id = pc.capability_id, unnest(k.depends_on) d
      WHERE NOT EXISTS (SELECT 1 FROM platform.plan_capability x WHERE x.plan_version_id = p.id AND x.capability_id = d)
      ORDER BY 1, 2`, [key]);
}

before(start);
after(stop);

describe('693', () => {
  test('the Free trial grants 100 credits once', async () => {
    const [t] = await all(`SELECT credits, price FROM platform.plan_version WHERE plan_key = 'trial' AND status = 'draft'`);
    assert.deepEqual(t.credits, { once: 100 });
    assert.deepEqual(t.price, { free_days: 14, card_required: true });
  });

  test('Basic keeps the lender report and the passport, each needing a credit pack', async () => {
    const rows = await all(
      `SELECT pc.capability_id, pc.note FROM platform.plan_capability pc JOIN platform.plan_version p ON p.id = pc.plan_version_id
        WHERE p.plan_key = 'starter' AND p.status = 'draft' AND pc.note <> '' ORDER BY 1`);
    assert.deepEqual(rows, [{ capability_id: 'report.lender', note: 'Needs a credit pack' }, { capability_id: 'report.passport', note: 'Needs a credit pack' }]);
    const [credits] = await all(`SELECT credits FROM platform.plan_version WHERE plan_key = 'starter' AND status = 'draft'`);
    assert.deepEqual(credits.credits, { per_month: 100 }, 'Basic credits unchanged');
    // Only Basic carries the note.
    assert.equal((await all(`SELECT 1 FROM platform.plan_capability pc JOIN platform.plan_version p ON p.id = pc.plan_version_id
                               WHERE p.plan_key <> 'starter' AND pc.note <> ''`)).length, 0);
  });

  test('the four unbuilt imagery items are in no plan, and are still shown as coming soon', async () => {
    assert.deepEqual(await all(`SELECT capability_id FROM platform.plan_capability WHERE capability_id = ANY($1)`, [IMAGERY]), []);
    const rows = await all(`SELECT id, state, visible FROM platform.capability WHERE id = ANY($1) ORDER BY id`, [IMAGERY]);
    assert.deepEqual(rows.map((r) => [r.id, r.state, r.visible]), [...IMAGERY].sort().map((id) => [id, 'planned', true]));
    const owner = await login('admin', 'demo-buyer');
    const shown = (await owner.get('/farm/catalogue')).data.filter((c) => IMAGERY.includes(c.id));
    assert.deepEqual(shown.map((c) => [c.id, c.status]).sort(), [...IMAGERY].sort().map((id) => [id, 'coming_soon']));
  });

  test('Buyer has action cards and fix-check, and everything they need', async () => {
    const buyer = await inPlan('buyer');
    for (const id of ['action-cards', 'fix-check', 'change-alerts', 'zone-rules', 'crop-health', 'scan.optical', 'weather-alerts', 'reports']) {
      assert.ok(buyer.includes(id), id);
    }
    // Field visits are part of action cards: no row of their own.
    assert.equal((await all(`SELECT 1 FROM platform.capability WHERE id LIKE '%visit%'`)).length, 0);
    assert.deepEqual(await missingDeps('buyer'), []);
  });

  test('radar is out of Basic, still in Pro, Business and Buyer', async () => {
    const basic = await inPlan('starter');
    for (const id of ['scan.radar', 'report.flood']) assert.ok(!basic.includes(id), id);
    for (const key of ['growth', 'enterprise', 'buyer']) {
      const caps = await inPlan(key);
      for (const id of ['scan.radar', 'report.flood']) assert.ok(caps.includes(id), `${key} ${id}`);
    }
    assert.deepEqual(await missingDeps('starter'), []);
  });

  test('no draft plan holds something whose needs are missing', async () => {
    for (const key of ['trial', 'starter', 'growth', 'enterprise', 'buyer']) assert.deepEqual(await missingDeps(key), [], key);
  });

  test('nothing switched on, no plan approved, no price changed', async () => {
    const { plans, caps } = await snapshot();
    assert.ok(plans.every((p) => p.status === 'draft' && p.approved_at === null));
    for (const id of ['action-cards', 'fix-check', 'report.lender', 'report.passport', 'scan.radar', ...IMAGERY]) {
      assert.equal(caps.find((c) => c.id === id).state, 'planned', id);
    }
    assert.deepEqual(caps.filter((c) => ['report.lender', 'report.passport'].includes(c.id)).map((c) => c.credits), [1490, 1990]);
  });

  test('running it again changes nothing, and it puts back only what it changes', async () => {
    const was = await snapshot();
    await harness.db.query(await readFile(SQL, 'utf8'));
    assert.deepEqual(await snapshot(), was);
    // An approved plan is never touched.
    const growth = await inPlan('growth');
    await all(`UPDATE platform.plan_version SET status = 'approved', approved_at = now() WHERE plan_key = 'growth'`);
    await all(`INSERT INTO platform.plan_capability (plan_version_id, capability_id)
               SELECT id, 'scan.daily' FROM platform.plan_version WHERE plan_key = 'growth'`);
    await harness.db.query(await readFile(SQL, 'utf8'));
    assert.ok((await all(`SELECT 1 FROM platform.plan_capability pc JOIN platform.plan_version p ON p.id = pc.plan_version_id
                           WHERE p.plan_key = 'growth' AND pc.capability_id = 'scan.daily'`)).length === 1, 'approved kept');
    await all(`DELETE FROM platform.plan_capability pc USING platform.plan_version p
                WHERE p.id = pc.plan_version_id AND p.plan_key = 'growth' AND pc.capability_id = 'scan.daily'`);
    await all(`UPDATE platform.plan_version SET status = 'draft', approved_at = NULL WHERE plan_key = 'growth'`);
    assert.deepEqual(await all(`SELECT 1 FROM platform.plan_capability pc JOIN platform.plan_version p ON p.id = pc.plan_version_id
                                 WHERE p.plan_key = 'growth' AND pc.capability_id = 'scan.daily'`), []);
    assert.deepEqual(await inPlan('growth'), growth);
    assert.deepEqual(await snapshot(), was);
    // A trial changed by the owner since is left as it is.
    await all(`UPDATE platform.plan_version SET credits = '{"once":75}' WHERE plan_key = 'trial' AND status = 'draft'`);
    await harness.db.query(await readFile(SQL, 'utf8'));
    assert.deepEqual((await all(`SELECT credits FROM platform.plan_version WHERE plan_key = 'trial'`))[0].credits, { once: 75 });
    await all(`UPDATE platform.plan_version SET credits = '{"once":100}' WHERE plan_key = 'trial' AND status = 'draft'`);
  });

  test('Fix-check is left out when what it needs is missing', async () => {
    await all(`DELETE FROM platform.plan_capability pc USING platform.plan_version p
                WHERE p.id = pc.plan_version_id AND p.plan_key = 'buyer' AND pc.capability_id IN ('fix-check', 'crop-health')`);
    await harness.db.query(await readFile(SQL, 'utf8'));
    assert.ok(!(await inPlan('buyer')).includes('fix-check'));
    await all(`INSERT INTO platform.plan_capability (plan_version_id, capability_id)
               SELECT id, unnest(ARRAY['crop-health']) FROM platform.plan_version WHERE plan_key = 'buyer' AND status = 'draft'`);
    await harness.db.query(await readFile(SQL, 'utf8'));
    assert.ok((await inPlan('buyer')).includes('fix-check'));
  });

  test('it warns if something left in Basic needs radar, and says nothing otherwise', async () => {
    const run = async () => {
      const c = await harness.db.connect(); const said = [];
      c.on('notice', (n) => said.push(n.message));
      try { await c.query(await readFile(SQL, 'utf8')); } finally { c.release(); }
      return said.filter((m) => m.startsWith('693:'));
    };
    assert.deepEqual(await run(), []);
    await all(`INSERT INTO platform.capability (sort, id, kind, name, summary, depends_on) VALUES (999, 'test.needs-radar', 'feature', 'x', 'x', '{report.flood}')`);
    await all(`INSERT INTO platform.plan_capability (plan_version_id, capability_id)
               SELECT id, 'test.needs-radar' FROM platform.plan_version WHERE plan_key = 'starter' AND status = 'draft'`);
    assert.deepEqual(await run(), ['693: Basic still has test.needs-radar that needs radar']);
    await all(`DELETE FROM platform.capability WHERE id = 'test.needs-radar'`);
  });

  test('the plan cards and price list carry the note', async () => {
    const { sellablePlans } = await import('../../api/v1/platform/catalogue.mjs');
    await all(`UPDATE platform.capability SET state = 'on' WHERE id IN ('report.lender', 'reports', 'crop-health', 'scan.optical')`);
    try {
      const basic = (await sellablePlans({ includeDrafts: true })).find((p) => p.key === 'starter');
      assert.deepEqual(basic.includes.find((c) => c.id === 'report.lender'), { id: 'report.lender', name: 'Lender field report', note: 'Needs a credit pack' });
      assert.equal(basic.includes.find((c) => c.id === 'reports').note, null);
    } finally {
      await all(`UPDATE platform.capability SET state = CASE WHEN id = 'report.lender' THEN 'planned' ELSE 'testing' END
                  WHERE id IN ('report.lender', 'reports', 'crop-health', 'scan.optical')`);
    }
  });
});
