// Credits: held before work, kept only for what was delivered, never lost or made up.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeStripe } from '../fixtures/fake-stripe.mjs';
import { approvePlan } from '../fixtures/stripe-plans.mjs';

const MODE = join(tmpdir(), `fake-reader-credits-${process.pid}`);
process.env.PYTHON_BIN = process.execPath;
process.env.CROP_READER_SCRIPT = fileURLToPath(new URL('../fixtures/fake-reader.mjs', import.meta.url));
process.env.FAKE_READER_MODE_FILE = MODE;
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];

let admin, ops, req, farm, credits, engine, stripe;
const left = async () => (await one(`SELECT COALESCE(sum(remaining),0)::int AS n FROM billing.credit_lot WHERE tenant_id = $1 AND expires_at > now()`, [req.tenant.id])).n;
const lot = async (n, expires, ref) => {
  const { id } = await one(`INSERT INTO billing.credit_lot (tenant_id, source, ref, credits, remaining, expires_at) VALUES ($1,'pack',$2,$3,$3, now() + $4::interval) RETURNING id`, [req.tenant.id, ref, n, expires]);
  await db.query(`INSERT INTO billing.credit_entry (tenant_id, lot_id, kind, delta) VALUES ($1,$2,'grant',$3)`, [req.tenant.id, id, n]);
  return id;
};
const remaining = async (id) => (await one('SELECT remaining AS n FROM billing.credit_lot WHERE id = $1', [id])).n;
// The rule behind everything: what a lot has left is the sum of its history.
const balanced = async () => assert.deepEqual((await db.query(
  `SELECT l.id FROM billing.credit_lot l LEFT JOIN billing.credit_entry e ON e.lot_id = l.id
    GROUP BY l.id HAVING l.remaining <> COALESCE(sum(e.delta), 0)`)).rows, []);

before(async () => {
  writeFileSync(MODE, 'ok');
  // Approving a plan asks Stripe whether its prices match (docs/core/pay-sell.md).
  stripe = await startFakeStripe(harness.fakePort(1));
  Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_API_BASE: `http://127.0.0.1:${harness.fakePort(1)}` });
  await start();
  credits = await import('../../api/v1/billing/credits.mjs');
  engine = await import('../../api/v1/farm/scans/engine.mjs');
  admin = await login('admin', 'demo-buyer');
  ops = await login('ops', 'demo-buyer');
  req = { tenant: { id: ops.tenant } };
  farm = (await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [ops.tenant])).id;
  await harness.giveReading(farm);
});
after(async () => { await stop(); await stripe?.close(); rmSync(MODE, { force: true }); });

// Runs the crop scan as if it had last looked `n` days ago.
async function scanAsIfLastSeen(n) {
  await db.query(`DELETE FROM farm.observation WHERE acquired_at > now() - ($1 || ' days')::interval`, [n]);
  await db.query(`UPDATE farm.scan SET started_at = started_at - interval '2 days'`);
  const r = await engine.startScan(req, 'scan.optical', farm);
  return r.done ? { ...r, ...(await r.done) } : r;
}

describe('while prices are a draft', () => {
  test('work is recorded at its price and nothing is charged', async () => {
    const h = await credits.hold(req, { capability: 'report.field', ref: 'draft', min: 90, max: 90 });
    assert.equal(h.charged, false);
    assert.deepEqual(await credits.settle(req, h.id, 90), { used: 90, charged: false });
    assert.equal(await left(), 0);
    assert.equal((await ops.get('/billing/credits')).data.charging, false);
  });
});

describe('once a plan is approved', () => {
  before(async () => {
    const p = (await admin.get('/platform/catalogue')).data.plans.find((x) => x.plan_key === 'buyer');
    assert.deepEqual(p.included, ['scan.optical'], 'crop health is part of the buyer price');
    assert.equal((await admin.put(`/platform/plans/${p.id}`, { included: ['scan.radar', 'scan.lband'] })).status, 400, 'must be in the plan');
    // Charge for it here, so the rules for charged scans are tested too.
    assert.equal((await admin.put(`/platform/plans/${p.id}`, { included: [] })).status, 200);
    assert.equal((await approvePlan(admin, stripe, p)).status, 200);
  });
  test('the plan\'s credits arrive once', async () => {
    for (let i = 0; i < 3; i++) assert.equal((await ops.get('/billing/credits')).data.available, 300);   // one supplier farm
    await balanced();
  });
  test('the credits expiring soonest go first, and unused ones come back', async () => {
    const soon = await lot(10, '1 day', 'soon');
    const before = await left();
    const h = await credits.hold(req, { capability: 'report.field', ref: 'a', min: 1, max: 40 });
    assert.equal(await left(), before - 40);
    assert.deepEqual(await credits.settle(req, h.id, 15), { used: 15, charged: true });
    assert.equal(await left(), before - 15);
    assert.equal(await remaining(soon), 0);
    assert.equal(await credits.settle(req, h.id, 0), null, 'settling twice does nothing');
    assert.equal(await left(), before - 15);
    await balanced();
  });
  test('expired credits cannot be spent', async () => {
    const old = await lot(1000, '-1 day', 'old');
    assert.equal((await credits.hold(req, { capability: 'report.field', ref: 'b', min: 900, max: 900 })).refused, true);
    assert.equal(await remaining(old), 1000);
  });
  test('many requests at once cannot spend the same credits', async () => {
    const before = await left();
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      credits.hold(req, { capability: 'report.field', ref: `race${i}`, min: 60, max: 60 })));
    const got = all.filter((r) => r.id);
    assert.equal(got.length, Math.floor(before / 60));
    for (const h of got) await credits.settle(req, h.id, 0);
    assert.equal(await left(), before);
    await balanced();
  });
  test('the same work cannot be charged twice', async () => {
    const h = await credits.hold(req, { capability: 'report.field', ref: 'same', min: 1, max: 1 });
    await assert.rejects(credits.hold(req, { capability: 'report.field', ref: 'same', min: 1, max: 1 }));
    await credits.settle(req, h.id, 0);
  });
  test('work that died gives its credits back', async () => {
    const before = await left();
    const h = await credits.hold(req, { capability: 'report.field', ref: 'dead', min: 5, max: 5 });
    assert.equal(await credits.returnAbandoned(), 0);
    await db.query(`UPDATE billing.credit_hold SET created_at = now() - interval '7 hours' WHERE id = $1`, [h.id]);
    assert.equal(await credits.returnAbandoned(), 1);
    assert.equal(await left(), before);
  });

  test('a report costs its price; one that fails costs nothing', async () => {
    const before = await left();
    assert.equal((await admin.post('/farm/reports/generate', { farm_id: farm, type: 'field' })).status, 201);
    assert.equal(await left(), before - 90);
    await db.query(`ALTER TABLE farm.report ADD CONSTRAINT broken CHECK (false) NOT VALID`);
    assert.equal((await admin.post('/farm/reports/generate', { farm_id: farm, type: 'field' })).status, 500);
    await db.query(`ALTER TABLE farm.report DROP CONSTRAINT broken`);
    assert.equal((await admin.post('/farm/reports/generate', { farm_id: '00000000-0000-4000-8000-000000000000', type: 'field' })).status, 404);
    assert.equal(await left(), before - 90);
  });

  test('crop health: history is free, then each new clear pass is charged by area', async () => {
    const { acres } = await one('SELECT (sum(ST_Area(geom)) / 4046.8564)::float8 AS acres FROM farm.zone WHERE farm_id = $1', [farm]);
    const perPass = Math.ceil(acres / 50);
    const before = await left();
    assert.deepEqual([(await scanAsIfLastSeen(400)).credits, await left()], [0, before], 'first run');
    // The reader returns passes 31, 10, 6 and 1 days old, and one cloudy one.
    const r = await scanAsIfLastSeen(8);
    assert.equal(r.credits, 2 * perPass);
    assert.equal(await left(), before - 2 * perPass);
    assert.deepEqual([(await scanAsIfLastSeen(0)).credits, await left()], [0, before - 2 * perPass], 'nothing new');
    await balanced();
  });
  test('crop health: a failed run costs nothing', async () => {
    const before = await left();
    writeFileSync(MODE, 'cut-short');
    const r = await scanAsIfLastSeen(8);
    writeFileSync(MODE, 'ok');
    assert.equal(r.status, 'failed');
    assert.equal(await left(), before);
  });
  test('crop health: without credits the run is skipped and says why', async () => {
    await db.query('DELETE FROM billing.credit_entry');
    await db.query('UPDATE billing.credit_lot SET remaining = 0');
    const r = await scanAsIfLastSeen(8);
    assert.equal(r.state, 'not_enough_credits');
    const shown = (await ops.get(`/farm/farms/${farm}/crop-health`)).data;
    assert.deepEqual([shown.last_run.status, shown.last_run.error], ['skipped', 'not_enough_credits']);
    assert.ok(shown.zones[0].readings.length > 0, 'history is still there');
    assert.equal((await admin.post('/farm/reports/generate', { farm_id: farm, type: 'field' })).status, 402);
  });
  test('a scan the plan includes runs with no credits left and uses none', async () => {
    await db.query(`UPDATE platform.plan_capability pc SET included = true FROM platform.plan_version p
                     WHERE p.id = pc.plan_version_id AND p.plan_key = 'buyer' AND pc.capability_id = 'scan.optical'`);
    assert.equal(await left(), 0);
    const r = await scanAsIfLastSeen(8);
    assert.deepEqual([r.status, r.credits], ['complete', 0]);
    const shown = (await ops.get('/farm/catalogue')).data;
    assert.equal(shown.find((c) => c.id === 'scan.optical').included, true);
    assert.equal(shown.find((c) => c.id === 'report.field').included, false);
    assert.equal((await admin.post('/farm/reports/generate', { farm_id: farm, type: 'field' })).status, 402, 'reports still need credits');
  });
  test('editing what a plan contains, or copying it, keeps what it includes', async () => {
    const plans = async () => (await admin.get('/platform/catalogue')).data.plans.filter((x) => x.plan_key === 'buyer');
    const [live] = await plans();
    const d = await admin.post(`/platform/plans/${live.id}/draft`);
    assert.equal((await admin.put(`/platform/plans/${d.data.id}`, { capabilities: live.capabilities.filter((c) => c !== 'report.land') })).status, 200);
    assert.deepEqual((await plans()).find((x) => x.id === d.data.id).included, ['scan.optical']);
  });
  test('another customer cannot see or spend these credits', async () => {
    const other = await login('ops', 'acme-produce');
    const d = (await other.get('/billing/credits')).data;
    assert.deepEqual([d.available, d.recent.length], [0, 0]);
  });
});
