// Alert email switches and the catalogue changes of 2026-12-29 (691_catalogue_tweaks.sql;
// 694_feature_decisions.sql turned the water-late emails on). An alert kind with its own
// email switch is shown on screen and emailed only while the switch is on; every other kind
// is emailed exactly as before. Plans and dependencies
// changed only in drafts, nothing switched on or approved.
//   node scripts/dev/test.mjs tests/integration/alert-email-switch.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;

let admin, owner, farm, kit, pool;
const raise = (category, opts = {}) => pool.withTenantConn({ tenant: { id: owner.tenant } }, (c) => kit.raiseAlerts(c,
  { tenantId: owner.tenant, farmId: farm, ...opts }, [{ category, title: `A ${category} alert`, summary: 'Made up.', dedupKey: randomUUID() }]));
const mails = () => all(`SELECT payload FROM email.outbox WHERE kind = 'farm_alert'`);
const saved = (category) => all(`SELECT channels FROM farm.alert WHERE category = $1 ORDER BY created_at`, [category]);
const flip = (kind, emails, reason = 'test') => admin.put(`/platform/alert-emails/${kind}`, { emails, reason });

// Everything 691 decides, read back.
async function snapshot() {
  const plans = await all(
    `SELECT p.plan_key, p.status, p.approved_at, p.price, array_agg(pc.capability_id ORDER BY pc.capability_id) AS caps
       FROM platform.plan_version p LEFT JOIN platform.plan_capability pc ON pc.plan_version_id = p.id
      GROUP BY p.id ORDER BY p.plan_key, p.version`);
  const caps = await all(`SELECT id, state, depends_on, limits_text FROM platform.capability ORDER BY id`);
  const kinds = await all(`SELECT kind, capability_id, emails FROM platform.alert_kind_email ORDER BY kind`);
  return { plans, caps, kinds };
}

before(async () => {
  await start();
  kit = await import('../../api/v1/farm/kit.mjs');
  pool = await import('../../api/v1/db/pool.mjs');
  [admin, owner] = await Promise.all([login('admin', 'demo-buyer'), login('owner', 'demo-buyer')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [owner.tenant]);
});
after(stop);
beforeEach(async () => {
  await all(`UPDATE platform.alert_kind_email SET emails = true WHERE kind = 'water-late'`);   // as 694 leaves it
  await all('DELETE FROM farm.alert'); await all('DELETE FROM email.outbox');
});

describe('alert emails', () => {
  test('a kind with no switch is emailed exactly as before', async () => {
    for (const kind of ['livestock-heat', 'demo-note', 'some-other-kind']) {
      assert.equal(await raise(kind, { note: 'Closing line.' }), 1);
      assert.deepEqual((await saved(kind)).map((r) => r.channels), [['email']], kind);
    }
    const m = await mails();
    assert.ok(m.length >= 3, 'the people who get alert emails were emailed about each');
    assert.ok(m.every((x) => x.payload.template_key === 'farmAlert' && x.payload.vars.kind === 'other' && x.payload.vars.note === 'Closing line.'));
  });
  test('a feature may raise an alert for the screen only', async () => {
    assert.equal(await raise('livestock-heat', { email: false }), 1);
    assert.deepEqual((await saved('livestock-heat')).map((r) => r.channels), [[]]);
    assert.deepEqual(await mails(), []);
  });
  test('water-late is emailed from the start (694); staff can switch it off, and on again', async () => {
    const [row] = await all(`SELECT capability_id, emails, updated_by, reason FROM platform.alert_kind_email WHERE kind = 'water-late'`);
    assert.deepEqual([row.capability_id, row.emails, row.updated_by], ['water-arrival', true, null]);
    assert.match(row.reason, /^Owner, 2026-12-29: emailed as well as shown/);
    assert.equal(await raise('water-late'), 1);
    assert.deepEqual((await saved('water-late')).map((r) => r.channels), [['email']]);
    assert.ok((await mails()).length >= 1, 'emailed');

    const r = await flip('water-late', false, 'Too many emails this week.');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data, { kind: 'water-late', capability_id: 'water-arrival', emails: false });
    await all('DELETE FROM email.outbox');
    assert.equal(await raise('water-late'), 1);
    assert.deepEqual((await saved('water-late')).map((x) => x.channels), [['email'], []]);
    assert.deepEqual(await mails(), [], 'saved, not emailed, while off');

    assert.equal((await flip('water-late', true)).status, 200);
    await raise('water-late');
    const m = await mails();
    assert.ok(m.length >= 1 && m.every((x) => x.payload.vars.changes.length === 1), 'only the new one, not the one raised while off');
  });
  test('694 does not undo a switch staff have set', async () => {
    assert.equal((await flip('water-late', false, 'Staff turned it off.')).status, 200);
    await harness.db.query(await readFile(new URL('../../api/v1/db/sql/694_feature_decisions.sql', import.meta.url), 'utf8'));
    assert.deepEqual(await all(`SELECT emails, reason FROM platform.alert_kind_email WHERE kind = 'water-late'`), [{ emails: false, reason: 'Staff turned it off.' }]);
  });
  test('one call with a quiet kind and an ordinary kind emails only the ordinary one', async () => {
    await all(`UPDATE platform.alert_kind_email SET emails = false WHERE kind = 'water-late'`);
    await pool.withTenantConn({ tenant: { id: owner.tenant } }, (c) => kit.raiseAlerts(c, { tenantId: owner.tenant, farmId: farm }, [
      { category: 'water-late', title: 'Late', dedupKey: randomUUID() }, { category: 'livestock-heat', title: 'Hot', dedupKey: randomUUID() }]));
    const m = await mails();
    assert.ok(m.length >= 1 && m.every((x) => x.payload.vars.changes.map((c) => c.title).join() === 'Hot'));
  });
  test('the switch is on the control page, with a reason, and only staff may move it', async () => {
    const cat = await admin.get('/platform/catalogue');
    assert.ok(cat.data.alert_emails.some((a) => a.kind === 'water-late' && a.capability_id === 'water-arrival' && a.emails === true));
    assert.equal((await admin.put('/platform/alert-emails/water-late', { emails: true })).status, 400, 'a reason is needed');
    assert.equal((await admin.put('/platform/alert-emails/water-late', { emails: 'yes', reason: 'x' })).status, 400);
    assert.equal((await flip('no-such-kind', true)).status, 404);
    assert.equal((await owner.put('/platform/alert-emails/water-late', { emails: false, reason: 'x' })).status, 403);
    assert.equal((await raw('PUT', '/platform/alert-emails/water-late', { pass: await passToken(), body: { emails: false, reason: 'x' } })).status, 401);
    const as = (sql) => pool.withTenantConn({ tenant: { id: owner.tenant } }, (c) => c.query(sql));
    await assert.rejects(as(`UPDATE platform.alert_kind_email SET emails = false`), /permission denied/);
    await assert.rejects(as(`INSERT INTO platform.alert_kind_email (kind, capability_id) VALUES ('x', 'water-arrival')`), /permission denied/);
    assert.equal((await all(`SELECT emails FROM platform.alert_kind_email WHERE kind = 'water-late'`))[0].emails, true);
  });
});

describe('catalogue changes of 2026-12-29', () => {
  const plansWith = async (cap) => (await all(
    `SELECT p.plan_key FROM platform.plan_capability pc JOIN platform.plan_version p ON p.id = pc.plan_version_id
      WHERE pc.capability_id = $1 AND p.status = 'draft' ORDER BY p.plan_key`, [cap])).map((r) => r.plan_key);
  test('drainage watch needs the soil and land profile', async () => {
    const [d] = await all(`SELECT depends_on FROM platform.capability WHERE id = 'drainage-watch'`);
    assert.deepEqual(d.depends_on.slice().sort(), ['land-profile', 'response-iq']);
  });
  test('regional trends are in every draft plan', async () => {
    const drafts = (await all(`SELECT plan_key FROM platform.plan_version WHERE status = 'draft' ORDER BY plan_key`)).map((r) => r.plan_key);
    assert.deepEqual(drafts, ['buyer', 'enterprise', 'growth', 'starter', 'trial']);
    assert.deepEqual(await plansWith('regional-intel'), drafts);
  });
  test('canal watch is in exactly the plans ground movement is in', async () => {
    assert.deepEqual(await plansWith('canal-watch'), await plansWith('ground-iq'));
    assert.deepEqual(await plansWith('canal-watch'), ['enterprise', 'growth']);
  });
  test('nothing switched on, no plan approved, the water arrival wording says emailed (694)', async () => {
    const { plans, caps } = await snapshot();
    assert.ok(plans.every((p) => p.status === 'draft' && p.approved_at === null));
    for (const id of ['water-arrival', 'irrigation-recovery', 'drainage-watch', 'pump-efficiency', 'canal-watch', 'regional-intel']) {
      assert.equal(caps.find((c) => c.id === id).state, 'planned', id);
    }
    const wa = caps.find((c) => c.id === 'water-arrival').limits_text;
    if (wa) {   // written by the feature's own migration, when it is loaded
      assert.doesNotMatch(wa, /emailed like other alerts|not emailed/);
      assert.match(wa, /shown on screen and emailed to the people who get farm alerts\. Report\.Farm can switch these emails off\./);
    }
  });
  test('running it again changes nothing', async () => {
    const was = await snapshot();
    await harness.db.query(await readFile(new URL('../../api/v1/db/sql/691_catalogue_tweaks.sql', import.meta.url), 'utf8'));
    assert.deepEqual(await snapshot(), was);
  });
});
