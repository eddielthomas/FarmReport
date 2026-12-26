// Field visits through the API (action cards, RF2): making them, recording each part,
// offline conflicts, the random sample, the export, who may do what, what customers see.
// RF2 is on for this file. Run with --features action-cards,action-cards-visits.
process.env.FARM_RF2 = '1';   // before the harness starts the API, so the server sees it
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pickSample } from '../../api/v1/farm/features/action-cards/visits-rules.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const NEEDS = ['action-cards', 'change-alerts', 'zone-rules', 'crop-health', 'scan.optical', 'weather-alerts', 'scan.weather'];
let owner; let manager; let viewer; let admin; let rival; let farm; let zone; let rivalFarm; let rivalZone; let since; let n = 0;

const state = (s, ids = ['action-cards']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const inPlans = (id) => db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
const raise = async (category, { zoneId = null, status = 'open', farmId = farm } = {}) => (await all(
  `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, status, dedup_key)
   VALUES ($1, $2, $3, 'medium', $4, $5, 'A test alert.', $6, $7) RETURNING id`,
  [manager.tenant, farmId, zoneId, category, `Test ${category}`, status, `test:${category}:${n++}`]))[0].id;
const base = (f = farm) => `/farm/farms/${f}/visits`;
const make = (body = {}, who = manager, f = farm) => who.post(base(f), { client_id: randomUUID(), zone_id: zone, ...body });
const sample = (body = {}, who = manager, f = farm) => who.post(`${base(f)}/sample`, { client_id: randomUUID(), ...body });
const step = (v, name, body = {}, who = manager, f = farm) => who.put(`${base(f)}/${v.id}/${name}`, { version: v.version, ...body });
const list = async (who = viewer) => { const r = await who.get(base()); assert.equal(r.status, 200, r.text); return r.data; };
const stored = async () => (await all('SELECT count(*)::int AS n, coalesce(sum(version), 0)::int AS v FROM farm.field_visit'))[0];
const NOTHING = { n: 0, v: 0 };
// Applies one step and returns the visit after it.
const apply = async (v, name, body = {}, who = manager) => { const r = await step(v, name, body, who); assert.equal(r.status, 200, `${name}: ${r.text}`); return r.data.visit; };
const extraZones = async (k) => (await all(
  `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom)
   SELECT tenant_id, farm_id, 'Extra ' || g, type, geom FROM farm.zone, generate_series(1, $2::int) g WHERE id = $1 RETURNING id`, [zone, k])).map((r) => r.id);
const audits = async (action, min = 1) => {
  for (let i = 0; i < 40; i++) {
    const got = await all('SELECT actor_id, resource_id, payload FROM iam.audit_event WHERE tenant_id = $1 AND action = $2 AND created_at >= $3 ORDER BY created_at', [manager.tenant, action, since]);
    if (got.length >= min) return got;
    await new Promise((r) => setTimeout(r, 100));
  }
  return [];
};

before(async () => {
  await start();
  await state('on', NEEDS); for (const c of NEEDS) await inPlans(c);
  [owner, manager, viewer, admin, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [manager.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1 ORDER BY created_at LIMIT 1', [farm]);
  const made = await rival.post('/farm/farms', { name: 'Rival farm', boundaries: square(-93.1, 42.1) });
  assert.equal(made.status, 201, made.text);
  rivalFarm = made.data.id;
  [{ id: rivalZone }] = await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Rival zone', 'field', ST_GeomFromGeoJSON($3)) RETURNING id`,
    [rival.tenant, rivalFarm, JSON.stringify(square(-93.1, 42.1, 0.001))]);
});
after(stop);
beforeEach(async () => {
  await state('on', NEEDS); for (const c of NEEDS) await inPlans(c);
  await db.query('DELETE FROM farm.field_visit');
  await db.query('DELETE FROM farm.alert');
  await db.query(`DELETE FROM farm.zone WHERE name LIKE 'Extra %'`);
  await db.query('DELETE FROM platform.demo_account');
  await new Promise((r) => setTimeout(r, 200));   // let the last test's audit entries land
  [{ since }] = await all('SELECT clock_timestamp() AS since');
});

describe('making a visit', () => {
  test('no visits: an empty list, the zones to choose from, and nothing stored by looking', async () => {
    const d = await list();
    assert.deepEqual([d.visits, d.more, d.photos], [[], false, 'not_collected']);
    assert.ok(d.zones.some((z) => z.id === zone));
    assert.deepEqual(d.limits.findings, ['verified', 'normal', 'unknown']);
    assert.deepEqual(await stored(), NOTHING);
  });
  test('a visit to a zone, given to someone; every part not yet recorded stays empty', async () => {
    const r = await make({ assign_to: owner.id });
    assert.equal(r.status, 201, r.text);
    const v = r.data;
    assert.deepEqual([v.zone_id, v.kind, v.origin, v.version, v.stage, v.sample, v.alert_id], [zone, 'requested', 'observed', 1, 'assigned', null, null]);
    assert.deepEqual([v.assigned.to, v.assigned.to_id, v.assigned.by], ['owner', owner.id, 'manager']);
    for (const k of ['acknowledged', 'visited', 'finding', 'action', 'recheck', 'reviewed']) assert.equal(v[k], null, k);
    assert.deepEqual((await list()).visits.map((x) => x.id), [v.id]);
  });
  test('the same visit sent twice (offline, a retry) is stored once', async () => {
    const client_id = randomUUID();
    const a = await make({ client_id });
    const b = await make({ client_id });
    assert.deepEqual([a.status, b.status, b.data.id], [201, 200, a.data.id]);
    const [x, y] = await Promise.all([make({ client_id: randomUUID().replace(/.$/, 'a') }), make({ client_id: randomUUID().replace(/.$/, 'b') })]);
    assert.deepEqual([x.status, y.status], [201, 201]);
    assert.equal((await stored()).n, 3);
    // Sent at the same moment with the same id: still one.
    const same = randomUUID();
    const both = await Promise.all([make({ client_id: same }), make({ client_id: same })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 201]);
    assert.equal((await stored()).n, 4);
  });
  test('a client id already used on another farm is refused', async () => {
    const [{ id: other }] = await all(
      `INSERT INTO farm.farm_profile (tenant_id, name, timezone, status) VALUES ($1, 'Second farm', 'America/Chicago', 'active') RETURNING id`, [manager.tenant]);
    const [{ id: otherZone }] = await all(
      `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) SELECT tenant_id, $2, 'Other', type, geom FROM farm.zone WHERE id = $1 RETURNING id`, [zone, other]);
    const client_id = randomUUID();
    assert.equal((await make({ client_id })).status, 201);
    const r = await make({ client_id, zone_id: otherZone }, manager, other);
    assert.deepEqual([r.status, r.json.error], [409, 'client_id_used']);
    await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [other]);
  });
  test('from an alert on the zone; an alert on another zone, another farm or of an unreadable kind is refused', async () => {
    const drop = await raise('greenness-drop', { zoneId: zone });
    const frost = await raise('frost');   // whole farm: any zone may be visited for it
    assert.equal((await make({ alert_id: drop })).data.alert_id, drop);
    assert.equal((await make({ alert_id: frost })).status, 201);
    const [extra] = await extraZones(1);
    const r = await make({ alert_id: drop, zone_id: extra });
    assert.deepEqual([r.status, r.json.error], [400, 'alert_is_about_another_zone']);
    const other = await raise('made-by-some-feature', { zoneId: zone });
    assert.equal((await make({ alert_id: other })).status, 404);
    assert.equal((await make({ alert_id: randomUUID() })).status, 404);
    assert.equal((await stored()).n, 2);
  });
  test('a return visit names the one it follows', async () => {
    const first = (await make()).data;
    const again = await make({ follows_id: first.id });
    assert.equal(again.data.follows_id, first.id);
    assert.equal((await make({ follows_id: randomUUID() })).status, 404);
  });
});

describe('recording each part', () => {
  test('assigned, acknowledged, visited, finding, action, recheck and review: each with its own person and time', async () => {
    let v = (await make()).data;
    v = await apply(v, 'assign', { user_id: owner.id });
    assert.deepEqual([v.version, v.stage, v.assigned.to, v.assigned.by], [2, 'assigned', 'owner', 'manager']);
    v = await apply(v, 'acknowledge', {}, owner);
    assert.deepEqual([v.version, v.stage, v.acknowledged.by], [3, 'acknowledged', 'owner']);
    v = await apply(v, 'visit', { at: '2026-12-22T14:30:00-06:00' }, owner);
    assert.deepEqual([v.stage, v.visited.by, v.visited.at], ['visited', 'owner', '2026-12-22T20:30:00.000Z']);
    v = await apply(v, 'finding', { finding: 'normal', note: 'Nothing unusual by the north fence.' }, owner);
    assert.deepEqual([v.stage, v.finding.value, v.finding.note, v.finding.by], ['found', 'normal', 'Nothing unusual by the north fence.', 'owner']);
    v = await apply(v, 'action', { text: 'None needed.' });
    assert.deepEqual([v.action.text, v.action.by], ['None needed.', 'manager']);
    const due = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    v = await apply(v, 'recheck', { due });
    assert.deepEqual([v.recheck.due, v.recheck.by], [due, 'manager']);
    v = await apply(v, 'review');
    assert.deepEqual([v.version, v.stage, v.reviewed.by], [8, 'reviewed', 'manager']);
    // A visit that found nothing is kept, in full.
    const [shown] = (await list()).visits;
    assert.deepEqual([shown.finding.value, shown.stage, shown.acknowledged.by, shown.visited.by], ['normal', 'reviewed', 'owner', 'owner']);
    const logged = await audits('farm.visit.finding');
    assert.equal(logged.length, 1);
    assert.ok(!JSON.stringify(logged[0].payload).includes('north fence'), 'notes are not copied into the audit log');
    assert.equal(logged[0].payload.was.had_note, false);
    assert.equal((await audits('farm.visit.created')).length, 1);
  });
  test('the same change sent again changes nothing, even naming an old version', async () => {
    let v = (await make({ assign_to: manager.id })).data;
    const old = v;
    v = await apply(v, 'visit');
    const again = await step(old, 'visit');
    assert.deepEqual([again.status, again.data.changed, again.data.visit.version], [200, false, v.version]);
    v = await apply(v, 'finding', { finding: 'verified' });
    const twice = await step({ ...v, version: 1 }, 'finding', { finding: 'verified' });
    assert.deepEqual([twice.status, twice.data.changed], [200, false]);
    assert.equal((await stored()).v, v.version);
  });
  test('a change made from an old copy is refused with 409 and the visit as it is now', async () => {
    const v = (await make()).data;
    const now = await apply(v, 'visit');
    const r = await step(v, 'assign', { user_id: owner.id });   // made from version 1
    assert.deepEqual([r.status, r.json.error, r.json.data.version, r.json.data.visited.by], [409, 'stale_version', now.version, 'manager']);
    assert.equal((await list()).visits[0].assigned, null);
    assert.equal((await apply(now, 'assign', { user_id: owner.id })).assigned.to, 'owner');
  });
  test('parts that need an earlier one are refused until it is there', async () => {
    const v = (await make()).data;
    for (const [name, body, error] of [['acknowledge', {}, 'nobody_assigned'], ['finding', { finding: 'unknown' }, 'not_visited_yet'],
      ['action', { text: 'x' }, 'not_visited_yet'], ['review', {}, 'no_finding_yet']]) {
      const r = await step(v, name, body);
      assert.deepEqual([r.status, r.json.error], [409, error], name);
    }
    assert.deepEqual(await stored(), { n: 1, v: 1 });
  });
  test('only the person assigned can acknowledge; a new person or a release clears it', async () => {
    let v = (await make({ assign_to: owner.id })).data;
    const r = await step(v, 'acknowledge');
    assert.deepEqual([r.status, r.json.error], [403, 'only_the_assignee']);
    v = await apply(v, 'acknowledge', {}, owner);
    v = await apply(v, 'assign', { user_id: manager.id });
    assert.deepEqual([v.assigned.to, v.acknowledged], ['manager', null]);
    v = await apply(v, 'acknowledge');
    v = await apply(v, 'assign', { user_id: null });
    assert.deepEqual([v.assigned, v.acknowledged, v.stage], [null, null, 'unassigned']);
  });
  test('a visit goes only to a manager or owner of this account', async () => {
    const v = (await make()).data;
    for (const user_id of [viewer.id, admin.id, rival.id, randomUUID()]) {
      const r = await step(v, 'assign', { user_id });
      assert.deepEqual([r.status, r.json.error], [400, 'not_assignable'], user_id);
    }
    assert.equal((await make({ assign_to: viewer.id })).status, 400);
    const ppl = await manager.get(`${base()}/people`);
    assert.equal(ppl.status, 200, ppl.text);
    const ids = ppl.data.people.map((p) => p.id);
    assert.ok(ids.includes(owner.id) && ids.includes(manager.id));
    assert.ok(!ids.includes(viewer.id) && !ids.includes(admin.id));
    assert.equal((await viewer.get(`${base()}/people`)).status, 403);
  });
  test('someone who has left the account stays unnamed; a removed zone leaves the visit in place', async () => {
    let v = (await make()).data;
    v = await apply(v, 'visit');
    await db.query('UPDATE farm.field_visit SET visited_by = $1 WHERE id = $2', [randomUUID(), v.id]);
    const [extra] = await extraZones(1);
    const w = (await make({ zone_id: extra })).data;
    await db.query('DELETE FROM farm.zone WHERE id = $1', [extra]);
    const d = await list();
    const byId = Object.fromEntries(d.visits.map((x) => [x.id, x]));
    assert.deepEqual([byId[v.id].visited.by, !!byId[v.id].visited.at], [null, true]);
    assert.deepEqual([byId[w.id].zone_id, byId[w.id].zone_name], [null, null]);
  });
});

describe('the random sample', () => {
  test('goes to a zone with no open alert and no open visit, and records how it was chosen', async () => {
    const [flagged, busy, quiet] = await extraZones(3);
    await raise('greenness-drop', { zoneId: zone }); await raise('greenness-drop', { zoneId: flagged });
    await make({ zone_id: busy });
    const r = await sample();
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.kind, r.data.zone_id, r.data.sample.pool], ['sample', quiet, 1]);
    // Anyone can redo the choice from what was stored.
    assert.equal(pickSample([quiet], r.data.sample.seed).zoneId, quiet);
    assert.equal(pickSample([quiet], r.data.sample.seed).poolDigest, r.data.sample.pool_digest);
    // Now every zone is flagged or busy.
    const none = await sample();
    assert.deepEqual([none.status, none.json.error], [409, 'no_unflagged_zone']);
  });
  test('the choice is redone from the seed and the zones that could be chosen', async () => {
    const extras = await extraZones(4);
    const r = await sample();
    const pool = [zone, ...extras];
    assert.equal(r.data.sample.pool, 5);
    const again = pickSample(pool, r.data.sample.seed);
    assert.deepEqual([again.zoneId, again.poolDigest], [r.data.zone_id, r.data.sample.pool_digest]);
    const [row] = await all('SELECT sample_seed, sample_pool FROM farm.field_visit WHERE id = $1', [r.data.id]);
    assert.deepEqual([row.sample_seed, row.sample_pool], [r.data.sample.seed, 5]);
  });
  test('sent twice, it is one visit; given to someone on the way', async () => {
    const client_id = randomUUID();
    const a = await sample({ client_id, assign_to: owner.id });
    const b = await sample({ client_id, assign_to: owner.id });
    assert.deepEqual([a.status, b.status, b.data.id, a.data.assigned.to], [201, 200, a.data.id, 'owner']);
    assert.equal((await stored()).n, 1);
  });
});

describe('the export', () => {
  test('a farm\'s visits as JSON, with no names, no notes, no words of what was done and no ids', async () => {
    let v = (await make({ assign_to: manager.id })).data;
    v = await apply(v, 'visit');
    v = await apply(v, 'finding', { finding: 'verified', note: 'Secret note about the pump.' });
    v = await apply(v, 'action', { text: 'Called the neighbour Jo.' });
    await make({ follows_id: v.id });
    const r = await manager.get(`${base()}/export`);
    assert.equal(r.status, 200, r.text);
    const text = JSON.stringify(r.data);
    for (const secret of ['manager', 'owner', manager.id, owner.id, 'Secret', 'pump', 'Jo.', v.id, zone]) assert.ok(!text.includes(secret), secret);
    assert.deepEqual([r.data.count, r.data.more, r.data.visits[0].number, r.data.visits[1].follows], [2, false, 1, 1]);
    assert.deepEqual([r.data.visits[0].finding, r.data.visits[0].note_recorded, r.data.visits[0].action_recorded], ['verified', true, true]);
    assert.ok(r.data.leaves_out.length >= 4);
    assert.equal((await audits('farm.visit.exported')).length, 1);
  });
  test('only managers and owners export', async () => {
    assert.equal((await viewer.get(`${base()}/export`)).status, 403);
    assert.equal((await owner.get(`${base()}/export`)).status, 200);
  });
});

describe('who may do what', () => {
  test('a viewer reads visits and cannot change anything', async () => {
    const v = (await make({ assign_to: manager.id })).data;
    const was = await stored();
    assert.equal((await list(viewer)).visits.length, 1);
    for (const r of [await make({}, viewer), await sample({}, viewer), await step(v, 'visit', {}, viewer), await step(v, 'assign', { user_id: null }, viewer),
      await step(v, 'recheck', { due: null }, viewer)]) assert.equal(r.status, 403, r.text);
    assert.deepEqual(await stored(), was);
  });
  test('another customer gets 404 on every route, also through a farm of their own', async () => {
    const v = (await make()).data;
    const was = await stored();
    for (const r of [await rival.get(base()), await rival.get(`${base()}/people`), await rival.get(`${base()}/export`), await make({}, rival),
      await sample({}, rival), await step(v, 'visit', {}, rival),
      await step(v, 'visit', {}, rival, rivalFarm), await make({ zone_id: zone }, rival, rivalFarm)]) assert.equal(r.status, 404, r.text);
    assert.deepEqual(await stored(), was);
    // And the other way round: the rival's farm and zone are not reachable from here.
    assert.equal((await manager.get(base(rivalFarm))).status, 404);
    assert.equal((await make({ zone_id: rivalZone })).status, 404);
    const theirs = await rival.post(base(rivalFarm), { client_id: randomUUID(), zone_id: rivalZone });
    assert.equal(theirs.status, 201, theirs.text);
    assert.deepEqual((await list()).visits.map((x) => x.id), [v.id]);
    assert.equal((await step(theirs.data, 'visit')).status, 404);
  });
  test('switched off: every route is refused and nothing is stored', async () => {
    const v = (await make()).data;
    await state('planned');
    for (const r of [await viewer.get(base()), await manager.get(`${base()}/people`), await manager.get(`${base()}/export`), await make(), await sample(), await step(v, 'visit')]) {
      assert.deepEqual([r.status, r.json.error], [403, 'feature_not_available'], r.text);
    }
    assert.deepEqual(await stored(), { n: 1, v: 1 });
  });
  test('paused: visits stay readable and exportable, and nothing can be changed', async () => {
    const v = (await make()).data;
    await state('paused');
    assert.equal((await list()).visits.length, 1);
    assert.equal((await manager.get(`${base()}/export`)).status, 200);
    for (const r of [await make(), await sample(), await step(v, 'visit')]) assert.equal(r.status, 403, r.text);
    assert.deepEqual(await stored(), { n: 1, v: 1 });
  });
});

describe('bad input', () => {
  test('making a visit: nonsense is refused and nothing is stored', async () => {
    for (const [body, error] of [
      [{ client_id: 'x' }, 'client_id_must_be_an_id'], [{ client_id: undefined }, 'client_id_must_be_an_id'], [{ zone_id: 'x' }, 'zone_id_must_be_an_id'],
      [{ zone_id: undefined }, 'zone_id_must_be_an_id'], [{ alert_id: 5 }, 'alert_id_must_be_an_id_or_null'], [{ follows_id: 'no' }, 'follows_id_must_be_an_id_or_null'],
      [{ assign_to: 'bob' }, 'assign_to_must_be_an_id_or_null']]) {
      const r = await make(body);
      assert.deepEqual([r.status, r.json.error], [400, error], JSON.stringify(body));
    }
    for (const body of [[], 'visit', null]) assert.equal((await manager.post(base(), body)).status, 400);
    assert.equal((await manager.post(`${base()}/sample`, { client_id: 'nope' })).status, 400);
    assert.equal((await make({ zone_id: randomUUID() })).status, 404);
    assert.deepEqual(await stored(), NOTHING);
  });
  test('recording a part: nonsense is refused and nothing changes', async () => {
    const v = (await make()).data;
    const seen = await apply(v, 'visit');
    for (const [name, body, error] of [
      ['visit', { version: 'one' }, 'version_must_be_a_whole_number'], ['visit', { version: seen.version, at: 'yesterday' }, 'at_must_be_a_time_with_zone'],
      ['visit', { version: seen.version, at: new Date(Date.now() + 3 * 3600_000).toISOString() }, 'at_in_future'],
      ['finding', { version: seen.version, finding: 'fine' }, 'finding_must_be_verified_normal_or_unknown'],
      ['finding', { version: seen.version, finding: 'normal', note: 'x'.repeat(1001) }, 'note_too_long'],
      ['action', { version: seen.version, text: '' }, 'text_is_empty'], ['recheck', { version: seen.version, due: '2020-01-01' }, 'due_in_past'],
      ['assign', { version: seen.version, user_id: 'me' }, 'user_id_must_be_an_id_or_null']]) {
      const r = await manager.put(`${base()}/${v.id}/${name}`, body);
      assert.deepEqual([r.status, r.json.error], [400, error], `${name} ${JSON.stringify(body)}`);
    }
    assert.equal((await step(seen, 'delete')).status, 404, 'there is no such part');
    assert.equal((await step({ id: randomUUID(), version: 1 }, 'visit')).status, 404);
    assert.equal((await manager.put(`${base()}/not-an-id/visit`, { version: 1 })).status, 404);
    assert.deepEqual(await stored(), { n: 1, v: 2 });
  });
});

describe('what customers see', () => {
  const insertOrigin = (origin) => db.query(
    `INSERT INTO farm.field_visit (tenant_id, farm_id, zone_id, client_id, kind, origin) VALUES ($1, $2, $3, $4, 'requested', $5)`,
    [manager.tenant, farm, zone, randomUUID(), origin]);
  test('a customer sees observed visits only; a demo account sees every origin, labelled', async () => {
    const mine = (await make()).data;
    await insertOrigin('public_reference'); await insertOrigin('simulated');
    const [hidden] = await all(`SELECT id, version FROM farm.field_visit WHERE origin = 'simulated'`);
    let d = await list();
    assert.deepEqual(d.visits.map((v) => [v.id, v.origin]), [[mine.id, 'observed']]);
    const ex = await manager.get(`${base()}/export`);
    assert.deepEqual(ex.data.visits.map((v) => v.origin), ['observed']);
    assert.equal((await step(hidden, 'visit')).status, 404, 'a row a customer cannot see cannot be changed either');
    assert.equal((await make({ follows_id: hidden.id })).status, 404);
    await db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'trial')`, [manager.tenant]);
    d = await list();
    assert.deepEqual(d.visits.map((v) => v.origin).sort(), ['observed', 'public_reference', 'simulated']);
    assert.equal((await manager.get(`${base()}/export`)).data.count, 3);
  });
  test('the random sample never counts a simulated visit as making a zone busy for a customer', async () => {
    await insertOrigin('simulated');
    const r = await sample();
    assert.deepEqual([r.status, r.data.zone_id], [201, zone]);
  });
});

test('the migration adds the table safely, keeps customers apart, and switches nothing on', async () => {
  const src = readFileSync(new URL('../../api/v1/db/sql/655_feat_action-cards-visits.sql', import.meta.url), 'utf8');
  assert.ok(!/state\s*=/.test(src));
  const [cap] = await all(`SELECT built, state FROM platform.capability WHERE id = 'action-cards'`);
  assert.deepEqual([cap.built], [true]);
  await make();
  await db.query(src);   // safe to run twice
  assert.equal((await stored()).n, 1);
  const [{ rls, policies }] = await all(
    `SELECT c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid AND p.polpermissive) AS policies FROM pg_class c WHERE c.oid = 'farm.field_visit'::regclass`);
  assert.deepEqual([rls, policies], [true, 1]);
  const c = await harness.db.connect();
  const seen = async (tenant) => {
    await c.query('BEGIN');
    try {
      await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('role', 'farm_app', true)`, [tenant]);
      return (await c.query('SELECT count(*)::int AS n FROM farm.field_visit')).rows[0].n;
    } finally { await c.query('ROLLBACK'); }
  };
  try {
    assert.equal(await seen(rival.tenant), 0);
    assert.equal(await seen(manager.tenant), 1);
  } finally { c.release(); }
});
