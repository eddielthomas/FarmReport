// The farm's data agreement through the API: reading it, an owner agreeing and withdrawing,
// who may do what, the switch, the audit log. RF2 is on for this file.
process.env.FARM_RF2 = '1';   // before the harness starts the API, so the server sees it
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const CAP = 'farm-consent';
let owner; let manager; let viewer; let admin; let rival; let farm; let rivalFarm; let fresh; let since;

const state = (s, ids = [CAP]) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const inPlans = (id) => db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
const url = (f = farm) => `/farm/farms/${f}/consent`;
const give = (who = owner, body = { version: 'v1' }, f = farm) => who.post(url(f), body);
const withdraw = (who = owner, f = farm) => who.del(url(f));
const read = async (who = viewer) => { const r = await who.get(url()); assert.equal(r.status, 200, r.text); return r.data; };
const rows = () => all('SELECT version, given_by, revoked_by, (revoked_at IS NOT NULL) AS revoked FROM farm.farm_consent ORDER BY given_at, id');
const audits = async (action, n) => {
  // The audit log is written after the answer; give it a moment.
  for (let i = 0; i < 40; i++) {
    const got = await all(`SELECT actor_id, resource, resource_id, payload FROM iam.audit_event WHERE tenant_id = $1 AND action = $2 AND created_at >= $3 ORDER BY created_at`, [owner.tenant, action, since]);
    if (got.length >= n) return got;
    await new Promise((r) => setTimeout(r, 100));
  }
  return all(`SELECT actor_id, resource, resource_id, payload FROM iam.audit_event WHERE tenant_id = $1 AND action = $2 AND created_at >= $3`, [owner.tenant, action, since]);
};

before(async () => {
  await start();
  [fresh] = await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = $1`, [CAP]);
  await state('on'); await inPlans(CAP);
  [owner, manager, viewer, admin, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [owner.tenant]);
  const made = await rival.post('/farm/farms', { name: 'Rival farm', boundaries: square(-93.1, 42.1) });
  assert.equal(made.status, 201, made.text);
  rivalFarm = made.data.id;
});
after(stop);
beforeEach(async () => {
  await state('on'); await inPlans(CAP);
  await db.query('DELETE FROM farm.farm_consent');
  // The audit log cannot be emptied (it is append-only): count only what comes after now.
  await new Promise((r) => setTimeout(r, 300));   // let the last test's entries land first
  [{ since }] = await all('SELECT clock_timestamp() AS since');
});

describe('reading', () => {
  test('never given: not given, with the words to agree to, and nothing stored by looking', async () => {
    const d = await read();
    assert.deepEqual([d.state, d.current_version, d.live, d.history], ['not_given', 'v1', null, []]);
    assert.equal(d.agreement_text.version, 'v1');
    assert.equal(d.agreement_text.draft, true);
    assert.ok(d.agreement_text.paragraphs.length >= 4);
    assert.deepEqual(await rows(), []);
  });
  test('an unknown farm is 404', async () => {
    assert.equal((await viewer.get(url(randomUUID()))).status, 404);
  });
});

describe('agreeing and withdrawing', () => {
  test('an owner agrees; it is shown with who and when; agreeing again changes nothing', async () => {
    const r = await give();
    assert.deepEqual([r.status, r.data], [201, { state: 'given', version: 'v1', changed: true }], r.text);
    const d = await read();
    assert.equal(d.state, 'given');
    assert.equal(d.live.version, 'v1'); assert.equal(d.live.given_by, 'owner');
    assert.ok(Math.abs(Date.now() - Date.parse(d.live.given_at)) < 60_000);
    const again = await give();
    assert.deepEqual([again.status, again.data], [200, { state: 'given', version: 'v1', changed: false }]);
    assert.deepEqual(await rows(), [{ version: 'v1', given_by: owner.id, revoked_by: null, revoked: false }]);
    const logged = await audits('farm.consent.given', 1);
    assert.equal(logged.length, 1);
    assert.deepEqual([logged[0].actor_id, logged[0].resource, logged[0].payload.farm_id, logged[0].payload.version], [owner.id, 'farm.farm_consent', farm, 'v1']);
  });
  test('an owner withdraws; withdrawing again changes nothing; the history keeps both', async () => {
    await give();
    const r = await withdraw();
    assert.deepEqual([r.status, r.data], [200, { state: 'not_given', changed: true }], r.text);
    assert.deepEqual((await withdraw()).data, { state: 'not_given', changed: false });
    const d = await read();
    assert.deepEqual([d.state, d.live, d.history.length], ['not_given', null, 1]);
    assert.equal(d.history[0].revoked_by, 'owner'); assert.ok(d.history[0].revoked_at);
    assert.deepEqual(await rows(), [{ version: 'v1', given_by: owner.id, revoked_by: owner.id, revoked: true }]);
    assert.equal((await audits('farm.consent.revoked', 1)).length, 1);
    // Agreeing again after withdrawing is a new row.
    assert.equal((await give()).status, 201);
    assert.equal((await rows()).length, 2);
    assert.equal((await read()).state, 'given');
  });
  test('agreeing over an older version withdraws the old one in the same step', async () => {
    await db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version, given_by, given_at) VALUES ($1, $2, 'v0', $3, now() - interval '1 day')`, [owner.tenant, farm, owner.id]);
    assert.equal((await read()).state, 'outdated');
    assert.equal((await give()).status, 201);
    assert.deepEqual((await rows()).map((x) => [x.version, x.revoked]), [['v0', true], ['v1', false]]);
    assert.equal((await read()).state, 'given');
  });
  test('two agreements at once make one row', async () => {
    const [a, b] = await Promise.all([give(), give()]);
    assert.deepEqual([a.status, b.status].sort(), [200, 201]);
    assert.equal((await rows()).length, 1);
  });
  test('someone who has left the account is not named', async () => {
    await db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version, given_by) VALUES ($1, $2, 'v1', $3)`, [owner.tenant, farm, randomUUID()]);
    const d = await read();
    assert.deepEqual([d.state, d.live.given_by], ['given', null]);
  });
});

describe('bad input', () => {
  test('words not shown, or nonsense, are refused and nothing is stored', async () => {
    for (const [body, error] of [[{ version: 'v0' }, 'not_the_current_version'], [{ version: 'v2' }, 'not_the_current_version'], [{}, 'version_must_be_text'],
      [{ version: 1 }, 'version_must_be_text'], [[], 'invalid_body'], [null, 'invalid_body'], ['v1', 'invalid_body']]) {
      const r = await give(owner, body);
      assert.deepEqual([r.status, r.json.error], [400, error], JSON.stringify(body));
    }
    const empty = await owner.post(url());   // no body at all
    assert.deepEqual([empty.status, empty.json.error], [400, 'invalid_body']);
    assert.deepEqual(await rows(), []);
  });
});

describe('who may do what', () => {
  test('a manager and a viewer read it and can neither agree nor withdraw', async () => {
    await give();
    for (const who of [manager, viewer]) {
      assert.equal((await who.get(url())).status, 200);
      assert.equal((await give(who)).status, 403);
      assert.equal((await withdraw(who)).status, 403);
    }
    assert.deepEqual((await rows()).map((x) => x.revoked), [false]);
  });
  test('staff cannot agree for a farm, and can withdraw for one', async () => {
    const r = await give(admin);
    assert.deepEqual([r.status, r.json.error], [403, 'owner_must_agree']);
    assert.deepEqual(await rows(), []);
    await give();
    assert.equal((await withdraw(admin)).status, 200);
    assert.deepEqual((await rows()).map((x) => x.revoked), [true]);
    const [logged] = await audits('farm.consent.revoked', 1);
    assert.equal(logged.payload.by_staff, true);
  });
  test('another customer gets 404 on every route, also through a farm of their own', async () => {
    await give();
    for (const r of [await rival.get(url()), await give(rival), await withdraw(rival)]) assert.equal(r.status, 404, r.text);
    assert.deepEqual((await rows()).map((x) => x.revoked), [false]);
    assert.equal((await owner.get(url(rivalFarm))).status, 404);
    assert.equal((await give(owner, { version: 'v1' }, rivalFarm)).status, 404);
    assert.equal((await withdraw(owner, rivalFarm)).status, 404);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.farm_consent WHERE farm_id = $1', [rivalFarm]))[0].n, 0);
  });
});

describe('the switch', () => {
  test('switched off: reading and agreeing are refused; withdrawing still works', async () => {
    await give();
    await state('planned');
    for (const r of [await viewer.get(url()), await give()]) assert.deepEqual([r.status, r.json.error], [403, 'feature_not_available'], r.text);
    const w = await withdraw();
    assert.deepEqual([w.status, w.data], [200, { state: 'not_given', changed: true }]);
    assert.equal((await give()).status, 403);
    assert.deepEqual((await rows()).map((x) => x.revoked), [true]);
  });
  test('paused: still readable; agreeing is refused; withdrawing works', async () => {
    await give();
    await state('paused');
    assert.equal((await read()).state, 'given');
    await withdraw();
    assert.equal((await give()).status, 403);
    assert.equal((await read()).state, 'not_given');
  });
  test('not in the plan: refused as an upgrade', async () => {
    await db.query('DELETE FROM platform.plan_capability WHERE capability_id = $1', [CAP]);
    const r = await viewer.get(url());
    assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']);
  });
});

test('consentOf, which the other RF2 views ask, follows what the owner did', async () => {
  const { consentOf } = await import('../../api/v1/farm/features/_rf2/shared.mjs');
  const c = { query: (...a) => harness.db.query(...a) };
  assert.equal(await consentOf(c, farm, owner.tenant), null);
  await give();
  assert.equal((await consentOf(c, farm, owner.tenant)).version, 'v1');
  assert.equal(await consentOf(c, farm, rival.tenant), null, 'another customer\'s id finds nothing');
  await withdraw();
  assert.equal(await consentOf(c, farm, owner.tenant), null);
});

test('an agreement to older words is no agreement until it is given again', async () => {
  const { consentOf, liveAgreement } = await import('../../api/v1/farm/features/_rf2/shared.mjs');
  const c = { query: (...a) => harness.db.query(...a) };
  await db.query('DELETE FROM farm.farm_consent');
  await db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version, given_by) VALUES ($1, $2, 'v0', $3)`, [owner.tenant, farm, owner.id]);
  assert.equal(await consentOf(c, farm, owner.tenant), null, 'v0 is not the current version');
  assert.equal((await liveAgreement(c, farm, owner.tenant)).version, 'v0', 'the page still sees it, as outdated');
  assert.equal((await read()).state, 'outdated');
  const r = await give();
  assert.equal(r.status, 201, r.text);
  assert.equal((await consentOf(c, farm, owner.tenant)).version, 'v1');
  await withdraw();
});

test('the migration ships it built, worded honestly, and not switched on', async () => {
  const src = readFileSync(new URL('../../api/v1/db/sql/651_feat_farm-consent.sql', import.meta.url), 'utf8');
  assert.ok(!/state\s*=/.test(src));
  assert.deepEqual([fresh.built, fresh.state], [true, 'planned']);
  assert.match(fresh.summary, /own instrument records/); assert.match(fresh.limits_text, /draft/);
  await db.query(src);   // safe to run twice
  const [again] = await all(`SELECT built, state, summary FROM platform.capability WHERE id = $1`, [CAP]);
  assert.deepEqual([again.built, again.summary], [true, fresh.summary]);
});
