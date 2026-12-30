// "Tell me when it's ready": who is emailed once something can be used, and who is not.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.SCAN_WORKER = '0';             // the test runs the worker itself
process.env.EMAIL_DRAIN_DISABLED = '1';    // and empties the email queue itself
process.env.EMAIL_RESEND_DISABLED = '1';   // nothing leaves this machine, whatever keys it has
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const feature = (await import('../../api/v1/farm/features/notify-ready/feature.mjs')).default;
const { drainOnce } = await import('../../api/v1/email/drain.mjs');
const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
const run = feature.workers[0].run;

// Rows of data, as a real feature enters the catalogue. The third needs the second.
const CAPS = ['made-up', 'made-up-scan', 'made-up-warnings'];
let owner; let manager; let viewer; let staff; let rival;

const ask = async (who, id = 'made-up') => { const r = await who.post(`/farm/catalogue/${id}/interest`); assert.equal(r.status, 200, r.text); };
const state = (s, ids = ['made-up']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const mail = async () => (await all(`SELECT recipient_email AS "to" FROM email.outbox ORDER BY created_at, recipient_email`)).map((r) => r.to);
const told = async () => (await all(
  `SELECT u.email, i.capability_id FROM platform.capability_interest i JOIN iam.user_profile u ON u.id = i.user_id
    WHERE i.told_at IS NOT NULL ORDER BY 1, 2`)).map((r) => `${r.email} ${r.capability_id}`);
const nothing = async (why) => {
  assert.equal(await run(), 0, why); assert.deepEqual(await mail(), [], why); assert.deepEqual(await told(), [], why);
};

before(async () => {
  await start();
  await db.query(`INSERT INTO platform.capability (id, kind, name, summary, built, depends_on, sort) VALUES
    ('made-up', 'feature', 'Made-up maps', 'Maps of things that are not there.', true, '{}', 900),
    ('made-up-scan', 'scan', 'Made-up scan', 'Looks for things that are not there.', true, '{}', 901),
    ('made-up-warnings', 'feature', 'Made-up warnings', 'Warns you about things that are not there.', true, '{made-up-scan}', 902)`);
  [owner, manager, viewer, staff, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'),
    login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
});
after(stop);
beforeEach(async () => {
  await state('planned', CAPS);
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id)
                  SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING`, [CAPS]);
  await db.query('DELETE FROM platform.capability_tester WHERE capability_id = ANY($1)', [CAPS]);
  for (const t of ['platform.capability_interest', 'email.outbox']) await db.query(`DELETE FROM ${t}`);
  await db.query(`UPDATE iam.user_profile SET status = 'active' WHERE id = ANY($1)`, [[owner.id, manager.id, viewer.id, staff.id, rival.id]]);
  await db.query(`UPDATE iam.tenant SET status = 'active' WHERE id = ANY($1)`, [[owner.tenant, rival.tenant]]);
});

describe('someone who asked', () => {
  test('is emailed once it can be used: what is ready, what it does, and a link', async () => {
    await ask(owner);
    await nothing('still coming soon');
    await state('on');
    assert.equal(await run(), 1);
    const [m, ...more] = await all('SELECT tenant_id, kind, recipient_email, recipient_user_id, payload FROM email.outbox');
    assert.deepEqual(more, []);
    assert.deepEqual([m.recipient_email, m.recipient_user_id, m.tenant_id, m.payload.template_key],
      ['owner@demo-buyer.demo', owner.id, owner.tenant, 'notifyReady']);
    const email = feature.emails.notifyReady(m.payload.vars);
    assert.equal(email.subject, 'Made-up maps is ready');
    for (const part of [email.text, email.html]) {
      assert.match(part, /Maps of things that are not there\./);
      assert.match(part, /https?:\/\/[^\s"]+\/operations\.html\?view=features/);
    }
    assert.deepEqual(await told(), ['owner@demo-buyer.demo made-up']);
    // The queue can send it: the template is found by its name.
    assert.deepEqual(await drainOnce(), { claimed: 1, sent: 1, failed: 0, dead_letter: 0, errors: 0 });
  });

  test('is told nothing while it is still off, in any of the ways it can be off', async () => {
    await ask(owner); await ask(owner, 'made-up-warnings');
    await nothing('coming soon');
    await state('testing', CAPS); await nothing('in testing, for other customers');
    await state('paused', CAPS); await nothing('paused');
    await state('retired', CAPS); await nothing('retired');
    await state('planned', CAPS); await state('on', ['made-up-warnings']); await nothing('what it needs is still off');
    await state('on', CAPS);
    await db.query('DELETE FROM platform.plan_capability WHERE capability_id = ANY($1) AND plan_version_id = platform.plan_for($2)', [CAPS, owner.tenant]);
    await nothing('on, but not in their plan');
    await db.query(`UPDATE platform.capability SET visible = false WHERE id = ANY($1)`, [CAPS]);
    try {
      await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT platform.plan_for($2), c FROM unnest($1::text[]) c ON CONFLICT DO NOTHING`, [CAPS, owner.tenant]);
      await nothing('hidden from customers');
    } finally { await db.query(`UPDATE platform.capability SET visible = true WHERE id = ANY($1)`, [CAPS]); }
    await db.query(`UPDATE iam.tenant SET status = 'suspended' WHERE id = $1`, [owner.tenant]);
    await nothing('the account is suspended');
    await db.query(`UPDATE iam.tenant SET status = 'active' WHERE id = $1`, [owner.tenant]);
    // None of that used the request up.
    assert.equal(await run(), 1);
    assert.deepEqual(await told(), ['owner@demo-buyer.demo made-up', 'owner@demo-buyer.demo made-up-warnings']);
  });

  test('gets one email, however often they asked and however often we look', async () => {
    await ask(owner); await ask(owner);
    await state('on');
    const both = await Promise.all([run(), run()]);   // two workers at the same moment
    assert.equal(both[0] + both[1], 1);
    assert.equal(await run(), 0); assert.equal(await run(), 0);
    assert.deepEqual(await mail(), ['owner@demo-buyer.demo']);
    // Not when it goes away and comes back, either.
    await state('paused'); await run(); await state('on');
    assert.equal(await run(), 0);
    assert.deepEqual(await mail(), ['owner@demo-buyer.demo']);
  });

  test('gets one email for several things that came ready together', async () => {
    await ask(owner); await ask(owner, 'made-up-warnings'); await ask(owner, 'made-up-scan');
    await state('on', CAPS);
    assert.equal(await run(), 1);
    const [m, ...more] = await all('SELECT payload FROM email.outbox');
    assert.deepEqual(more, []);
    const email = feature.emails.notifyReady(m.payload.vars);
    assert.equal(email.subject, '3 things you asked about are ready');
    for (const name of ['Made-up maps', 'Made-up warnings', 'Made-up scan']) assert.ok(email.text.includes(name), name);
    assert.equal((await told()).length, 3);
    assert.equal(await run(), 0);
  });

  test('and took it back is not emailed', async () => {
    await ask(owner);
    assert.equal((await owner.del('/farm/catalogue/made-up/interest')).status, 200);
    await state('on');
    await nothing('no longer asking');
  });
});

describe('only the right people', () => {
  test('someone who has left the account gets none', async () => {
    await ask(viewer); await ask(owner);
    const gone = await owner.del(`/team/${viewer.id}`);
    assert.equal(gone.status, 200, gone.text);
    await state('on');
    assert.equal(await run(), 1);
    assert.deepEqual(await mail(), ['owner@demo-buyer.demo']);
    assert.deepEqual(await told(), ['owner@demo-buyer.demo made-up']);
    assert.equal(await run(), 0);
    // Given access again, they asked and can use it: now they hear.
    await db.query(`UPDATE iam.user_profile SET status = 'active' WHERE id = $1`, [viewer.id]);
    assert.equal(await run(), 1);
    assert.deepEqual(await mail(), ['owner@demo-buyer.demo', 'viewer@demo-buyer.demo']);
  });

  test('the person who asked, not the rest of their account', async () => {
    await ask(viewer);
    await state('on');
    assert.equal(await run(), 1);
    assert.deepEqual(await mail(), ['viewer@demo-buyer.demo']);
  });

  test('the account that can use it, not another one that also asked', async () => {
    await ask(owner); await ask(rival);
    await db.query(`INSERT INTO platform.capability_tester (capability_id, tenant_id) VALUES ('made-up', $1)`, [rival.tenant]);
    await state('testing');
    assert.equal(await run(), 1);
    const [m, ...more] = await all('SELECT tenant_id, recipient_email, payload FROM email.outbox');
    assert.deepEqual(more, []);
    assert.deepEqual([m.recipient_email, m.tenant_id], ['owner@acme-produce.demo', rival.tenant]);
    const email = feature.emails.notifyReady(m.payload.vars);
    assert.equal(email.subject, 'Made-up maps is ready for you to try');
    assert.match(email.text, /still being tested/);
    // Switched on for everyone: the other account hears now, and the first not again.
    await state('on');
    assert.equal(await run(), 1);
    assert.deepEqual(await mail(), ['owner@acme-produce.demo', 'owner@demo-buyer.demo']);
  });

  test('something on for everyone, but resting on something still in testing, is not called finished', async () => {
    // made-up-warnings needs made-up-scan. Only this account is testing the scan.
    await ask(owner, 'made-up-warnings');
    await state('on', ['made-up-warnings']);
    await db.query(`INSERT INTO platform.capability_tester (capability_id, tenant_id) VALUES ('made-up-scan', $1)`, [owner.tenant]);
    await state('testing', ['made-up-scan']);
    assert.equal(await run(), 1);
    const [m] = await all('SELECT payload FROM email.outbox');
    const email = feature.emails.notifyReady(m.payload.vars);
    assert.equal(email.subject, 'Made-up warnings is ready for you to try');
    assert.match(email.text, /still being tested/);
    assert.doesNotMatch(email.text, /you can use/i);
  });

  test('staff looking at a customer account are not emailed', async () => {
    await ask(staff);
    await state('on');
    await nothing('staff');
  });
});

describe('when something goes wrong', () => {
  test('an email that cannot be queued is tried again, and the others still go', async () => {
    await db.query(`CREATE OR REPLACE FUNCTION public.refuse_viewer() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.recipient_email LIKE 'viewer@%' THEN RAISE EXCEPTION 'the queue is broken for this one'; END IF; RETURN NEW; END $$`);
    await db.query('CREATE TRIGGER refuse_viewer BEFORE INSERT ON email.outbox FOR EACH ROW EXECUTE FUNCTION public.refuse_viewer()');
    try {
      await ask(viewer); await ask(owner);   // the one that fails is first in line
      await state('on');
      assert.equal(await run(), 1);
      assert.deepEqual(await mail(), ['owner@demo-buyer.demo']);
      assert.deepEqual(await told(), ['owner@demo-buyer.demo made-up'], 'not recorded as told');
    } finally { await db.query('DROP TRIGGER refuse_viewer ON email.outbox'); }
    assert.equal(await run(), 1);
    assert.deepEqual(await mail(), ['owner@demo-buyer.demo', 'viewer@demo-buyer.demo']);
  });

  test('a customer connection cannot write the record of who was told', async () => {
    await ask(owner);
    const as = (sql) => withTenantConn({ tenant: { id: owner.tenant } }, (c) => c.query(sql));
    await assert.rejects(as('UPDATE platform.capability_interest SET told_at = now()'), /permission denied/);
    assert.deepEqual(await told(), []);
  });
});
