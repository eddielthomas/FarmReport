// What the portfolio and onboarding screens rely on (docs/core/farm-wording.md):
//  - nothing calculates a risk score or revenue at risk yet, so the screens hide them;
//  - the screens ask the catalogue whether 'auto-trace' and 'twin-layers' are usable, and the
//    server refuses the find-my-farm lookups exactly when the catalogue says they are not.
// Changes no capability state: it reads what a new database has.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { riskShown, revenueShown, drawableBand, numberOrNull } from '../../src/crm/components/farm/farm-words.ts';

const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;

let owner; let rival;

before(async () => {
  await start();
  [owner, rival] = await Promise.all([login('owner', 'demo-buyer'), login('owner', 'acme-produce')]);
  // A supplier with the demo farm, so the supplier rollup has a row to look at.
  const [{ id: supplier }] = await all(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Wording supplier') RETURNING id`, [owner.tenant]);
  await harness.db.query('UPDATE farm.farm_profile SET supplier_id = $2 WHERE tenant_id = $1', [owner.tenant, supplier]);
});
after(stop);

test('no risk score and no revenue at risk exist, so the screens hide them', async () => {
  // What the screen reads: the portfolio API (it sends null where the views would add up to 0).
  const sr = await owner.get('/farm/portfolio/suppliers');
  assert.equal(sr.status, 200);
  const suppliers = sr.data;
  assert.ok(suppliers.length >= 1, 'the supplier rollup has a row');
  assert.equal(riskShown(suppliers.map((s) => s.max_risk_score)), false);
  assert.equal(revenueShown(suppliers.map((s) => s.revenue_at_risk_usd)), false);
  const br = await owner.get('/farm/portfolio/rollup');
  assert.equal(br.status, 200);
  const b = br.data;
  assert.equal(riskShown([b.max_risk_score]), false);
  assert.equal(revenueShown([b.revenue_at_risk_usd]), false);
  const [{ n }] = await all('SELECT count(*)::int AS n FROM farm.risk_score');
  assert.equal(n, 0, 'nothing writes risk scores yet; when something does, the screens show them');
});

for (const who of ['owner', 'rival']) {
  test(`${who}: find-my-farm is refused exactly when the catalogue says auto-trace is not usable`, async () => {
    const caller = who === 'owner' ? owner : rival;
    const list = await caller.get('/farm/catalogue');
    assert.equal(list.status, 200, list.text);
    const item = list.data.find((c) => c.id === 'auto-trace');
    assert.ok(item, 'auto-trace is in the catalogue');
    for (const path of ['/farm/gw/parcel?lat=42.20&lon=-93.40', '/farm/gw/parcel-by-address?q=somewhere']) {
      const r = await caller.get(path);
      const refused = r.json?.error === 'feature_not_available' || r.json?.error === 'feature_not_in_plan';
      assert.equal(refused, item.status !== 'available', `${path}: ${r.status} ${r.text.slice(0, 200)} with status ${item.status}`);
    }
  });
}

test('the capability the farm map link asks for exists in the catalogue', async () => {
  const list = await owner.get('/farm/catalogue');
  assert.ok(list.data.find((c) => c.id === 'twin-layers'), 'twin-layers is in the catalogue');
});

// Runs last: it writes the first risk score, which the test above checks is absent.
test('the first real risk score, in a band the pill does not know, still gives the pill something to draw', async () => {
  const farms = await owner.get('/farm/farms');
  assert.equal(farms.status, 200, farms.text);
  const farm = farms.data[0];
  assert.ok(farm, 'the demo account has a farm');
  // 'low' is in the database's own vocabulary (207_farm_rollup.sql) but not a band the pill draws.
  await harness.db.query(
    `INSERT INTO farm.risk_score (tenant_id, subject_type, subject_id, bucket_date, score, band)
     VALUES ($1, 'farm', $2, current_date, 12, 'low')`, [owner.tenant, farm.id]);
  const after = await owner.get('/farm/farms');
  const row = after.data.find((f) => f.id === farm.id);
  assert.equal(row.latest_risk_band, 'low', 'the API passes the stored band through');
  assert.equal(drawableBand(row.latest_risk_band), null, 'an unknown band is not handed to the pill as is');
  assert.ok(numberOrNull(row.latest_risk_score) !== null, 'the score is there for the pill to fall back to');
  assert.equal(riskShown([row.latest_risk_score]), true, 'and the risk column now shows');
});
