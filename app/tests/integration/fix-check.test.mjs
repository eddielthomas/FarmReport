// "Did the fix work?": recording an action, the verdict from stored readings, and the
// action made when an alert is closed as dealt with.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { dispatch } = await import('../../api/v1/platform/events.mjs');
const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
const { dayIn, CAVEAT, MAX_WHAT } = await import('../../api/v1/farm/features/fix-check/rules.mjs');

const CAP = 'fix-check';
const NEEDED = ['scan.optical', 'crop-health', 'zone-rules', 'change-alerts', CAP];
const NOW = Date.now();
const day = (ago) => new Date(NOW - ago * 86_400_000).toISOString().slice(0, 10);
const at = (ago) => new Date(NOW - ago * 86_400_000);

let owner; let manager; let viewer; let rival; let farm; let zone; let otherFarm; let otherZone; let rivalFarm; let rivalZone; let fresh;
const path = (f = farm) => `/farm/farms/${f}/fix-check`;
const state = (s, ids = [CAP]) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const stored = (where = 'true') => all(`SELECT * FROM farm.fix_check_action WHERE ${where} ORDER BY created_at`);
const shown = async (who = viewer, f = farm) => (await who.get(path(f))).data.actions;
const record = (body, who = manager, f = farm) => who.post(path(f), { zone_id: zone, acted_on: day(10), what: 'Fixed the pivot nozzle', ...body });
// [days ago, value], … for the demo zone
const readings = async (...points) => {
  await db.query('DELETE FROM farm.observation WHERE zone_id = $1', [zone]);
  for (const [ago, value] of points) {
    await db.query(
      `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
       VALUES ($1, $2, $3, $4, 'ndvi', $5, 'index', 'satellite', $6)`, [manager.tenant, farm, zone, `ndvi:${ago}`, value, at(ago)]);
  }
};
const DROPPED = [[40, 0.75], [28, 0.74], [16, 0.45], [12, 0.46]];
const alertOn = async ({ tenant = manager.tenant, f = farm, z = zone, category = 'greenness-drop' } = {}) => (await all(
  `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary)
   VALUES ($1, $2, $3, 'medium', $4, 'Center Pivot A lost greenness', 'It fell.') RETURNING id`, [tenant, f, z, category]))[0].id;
// The way the platform closes one, without the API.
const close = (id, reason = 'dealt_with', note = null) => db.query(
  `UPDATE farm.alert SET status = 'resolved', close_reason = $2, close_note = $3, closed_at = now(), updated_at = now() WHERE id = $1`, [id, reason, note]);
const SUBSCRIBER = 'fix-check:alert.updated.v1';
const replay = () => db.query(`UPDATE platform.event_cursor SET last_id = 0, failures = 0, next_try_at = now() WHERE subscriber = $1`, [SUBSCRIBER]);
// Hands every recorded alert event to the feature. An event is handed over only once no
// older transaction is still running anywhere on the database server, and other test runs
// share that server, so this waits for it instead of expecting it at once.
const deliver = async () => {
  for (let i = 0; i < 200; i++) {
    await dispatch();
    const [{ behind }] = await all(
      `SELECT count(*)::int AS behind FROM platform.event e
        WHERE e.type = 'alert.updated.v1' AND e.id > (SELECT last_id FROM platform.event_cursor WHERE subscriber = $1)`, [SUBSCRIBER]);
    if (!behind) return;
    await new Promise((r) => { setTimeout(r, 100); });
  }
  throw new Error('the alert events were never handed over');
};

before(async () => {
  await start();
  [fresh] = await all('SELECT state, built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  const land = async (tenant, name, lon) => {
    const [{ id: f }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [tenant, name]);
    const [{ id: z }] = await all(
      `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, 'field', ST_GeomFromGeoJSON($4)::geography) RETURNING id`,
      [tenant, f, `${name} zone`, JSON.stringify(square(lon, 42))]);
    return [f, z];
  };
  [otherFarm, otherZone] = await land(manager.tenant, 'Second farm', -93.6);
  [rivalFarm, rivalZone] = await land(rival.tenant, 'Rival farm', -93.7);
  await dispatch();   // the subscriber starts from here: it does not replay history
});
after(stop);
beforeEach(async () => {
  await state('on', NEEDED);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [CAP]);
  for (const t of ['farm.fix_check_action', 'farm.alert', 'farm.observation']) await db.query(`DELETE FROM ${t}`);
  await db.query(`UPDATE platform.event_cursor SET failures = 0, next_try_at = now(), last_id = (SELECT COALESCE(max(id), 0) FROM platform.event)`);
});

describe('recording an action', () => {
  test('a manager records one, and everyone in the account sees it', async () => {
    const r = await record();
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.zone_id, r.data.zone_name, r.data.acted_on, r.data.what, r.data.from_alert], [zone, 'Center Pivot A', day(10), 'Fixed the pivot nozzle', false]);
    const page = (await viewer.get(path())).data;
    assert.deepEqual(page.actions.map((a) => a.id), [r.data.id]);
    assert.ok(page.zones.some((z) => z.id === zone && z.name === 'Center Pivot A'));
    assert.deepEqual([page.more, page.caveat, page.limits.what], [false, CAVEAT, MAX_WHAT]);
    assert.match(page.caveat, /does not prove your action worked/);
    const [row] = await stored();
    assert.deepEqual([row.tenant_id, row.farm_id, row.created_by, row.alert_id], [manager.tenant, farm, manager.id, null]);
  });
  test('the answer carries no names of people and nothing it does not need', async () => {
    await record();
    const [a] = await shown();
    assert.deepEqual(Object.keys(a).sort(), ['acted_on', 'check', 'from_alert', 'id', 'what', 'zone_id', 'zone_name']);
    assert.deepEqual(Object.keys(a.check).sort(), ['after', 'back', 'before', 'earlier', 'final', 'held', 'label', 'normal', 'passes', 'state', 'text', 'until']);
    assert.ok(!JSON.stringify(a).includes(manager.id) && !JSON.stringify(a).includes(manager.tenant));
  });
  test('saving the same entry twice keeps one; a different one is another', async () => {
    const first = await record({ what: '  Fixed   the pivot nozzle ' });
    const again = await record();
    assert.deepEqual([first.status, again.status, again.data.id], [201, 200, first.data.id]);
    const both = await Promise.all([record({ what: 'Sprayed' }), record({ what: 'Sprayed' })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 201]);
    assert.equal((await record({ acted_on: day(9) })).status, 201);
    assert.equal((await stored()).length, 3);
  });
  test('the newest action comes first', async () => {
    await record({ acted_on: day(30), what: 'Older' }); await record({ acted_on: day(2), what: 'Newer' }); await record({ acted_on: day(12), what: 'Middle' });
    assert.deepEqual((await shown()).map((a) => a.what), ['Newer', 'Middle', 'Older']);
  });
  test('bad input is refused and nothing is stored', async () => {
    for (const [body, error] of [
      [{ zone_id: 'north' }, 'invalid_zone_id'], [{ zone_id: null }, 'invalid_zone_id'], [{ zone_id: [zone] }, 'invalid_zone_id'], [{ zone_id: { id: zone } }, 'invalid_zone_id'],
      [{ acted_on: 'yesterday' }, 'invalid_acted_on'], [{ acted_on: '2026-02-30' }, 'invalid_acted_on'], [{ acted_on: 20261201 }, 'invalid_acted_on'],
      [{ acted_on: null }, 'invalid_acted_on'], [{ acted_on: `${day(10)}T00:00:00Z` }, 'invalid_acted_on'],
      [{ acted_on: day(-3) }, 'acted_on_in_future'], [{ acted_on: day(800) }, 'acted_on_too_old'],
      [{ what: '' }, 'invalid_what'], [{ what: '   ' }, 'invalid_what'], [{ what: 'x'.repeat(MAX_WHAT + 1) }, 'invalid_what'], [{ what: 7 }, 'invalid_what'], [{ what: null }, 'invalid_what'],
    ]) {
      const r = await record(body);
      assert.deepEqual([r.status, r.json?.error], [400, error], JSON.stringify(body));
    }
    for (const body of [[], 'text', null]) assert.equal((await manager.post(path(), body)).status, 400, JSON.stringify(body));
    assert.equal((await manager.post(path())).status, 400, 'no body at all');
    assert.equal((await stored()).length, 0);
    assert.equal((await record({ what: 'x'.repeat(MAX_WHAT), acted_on: day(0) })).status, 201, 'the limits themselves are allowed');
    assert.equal((await record({ what: 'Unblocked\u0000 the\nline', acted_on: day(3) })).data.what, 'Unblocked the line', 'characters the database refuses are taken out');
  });
  test('a tenant id in the body is ignored', async () => {
    const r = await record({ tenant_id: rival.tenant, farm_id: rivalFarm });
    assert.equal(r.status, 201);
    assert.deepEqual((await stored()).map((a) => [a.tenant_id, a.farm_id]), [[manager.tenant, farm]]);
  });
  test('a zone must belong to this farm', async () => {
    for (const z of [otherZone, rivalZone, randomUUID()]) assert.equal((await record({ zone_id: z })).status, 404, z);
    assert.equal((await stored()).length, 0);
    assert.equal((await record({ zone_id: otherZone }, manager, otherFarm)).status, 201);
    assert.deepEqual([(await shown(viewer, farm)).length, (await shown(viewer, otherFarm)).length], [0, 1]);
  });
  test('removing takes it off the list, twice is harmless, and the same entry can be recorded again', async () => {
    const { data: a } = await record();
    assert.equal((await manager.del(`${path()}/${a.id}`)).status, 200);
    assert.deepEqual((await manager.del(`${path()}/${a.id}`)).data, { id: a.id, removed: true });
    assert.equal((await shown()).length, 0);
    assert.equal((await manager.del(`${path()}/${randomUUID()}`)).status, 404);
    assert.equal((await manager.del(`${path(otherFarm)}/${a.id}`)).status, 404, 'under the wrong farm');
    const back = await record();
    assert.deepEqual([back.status, back.data.id !== a.id], [201, true]);
    assert.equal((await stored('removed_at IS NOT NULL')).length, 1);
  });
});

describe('who may do what', () => {
  test('another customer gets 404 on every route, and sees only their own', async () => {
    const { data: a } = await record();
    assert.equal((await rival.get(path())).status, 404);
    assert.equal((await rival.post(path(), { zone_id: zone, acted_on: day(10), what: 'Theirs' })).status, 404);
    assert.equal((await rival.post(path(), { zone_id: rivalZone, acted_on: day(10), what: 'Theirs' })).status, 404);
    assert.equal((await rival.del(`${path()}/${a.id}`)).status, 404);
    assert.equal((await rival.del(`${path(rivalFarm)}/${a.id}`)).status, 404, 'our action under their farm');
    assert.equal((await stored('removed_at IS NULL')).length, 1);

    const theirs = await rival.post(path(rivalFarm), { zone_id: rivalZone, acted_on: day(5), what: 'Reseeded' });
    assert.equal(theirs.status, 201, theirs.text);
    assert.deepEqual((await shown(rival, rivalFarm)).map((x) => x.what), ['Reseeded']);
    assert.deepEqual((await shown()).map((x) => x.what), ['Fixed the pivot nozzle']);
    assert.equal((await manager.get(path(rivalFarm))).status, 404);
    assert.equal((await manager.del(`${path()}/${theirs.data.id}`)).status, 404);
  });
  test('the database itself keeps customers apart', async () => {
    await record(); await rival.post(path(rivalFarm), { zone_id: rivalZone, acted_on: day(5), what: 'Reseeded' });
    const seen = await withTenantConn({ tenant: { id: rival.tenant } }, (c) => c.query('SELECT tenant_id FROM farm.fix_check_action'));
    assert.deepEqual(seen.rows.map((r) => r.tenant_id), [rival.tenant]);
    await assert.rejects(withTenantConn({ tenant: { id: rival.tenant } }, (c) => c.query(
      `INSERT INTO farm.fix_check_action (tenant_id, farm_id, zone_id, acted_on, what) VALUES ($1, $2, $3, current_date, 'x')`, [manager.tenant, farm, zone])), /row-level security/);
    const { rowCount } = await withTenantConn({ tenant: { id: rival.tenant } }, (c) => c.query('UPDATE farm.fix_check_action SET removed_at = now()'));
    assert.equal(rowCount, 1);
    assert.equal((await stored(`removed_at IS NULL AND tenant_id = '${manager.tenant}'`)).length, 1);
  });
  test('a viewer can read and cannot change anything', async () => {
    const { data: a } = await record();
    assert.equal((await viewer.get(path())).status, 200);
    assert.equal((await record({ what: 'Viewer' }, viewer)).status, 403);
    assert.equal((await viewer.del(`${path()}/${a.id}`)).status, 403);
    assert.deepEqual((await stored('removed_at IS NULL')).map((x) => x.what), ['Fixed the pivot nozzle']);
    assert.equal((await record({ what: 'Owner' }, owner)).status, 201);
  });
  test('nobody gets in without signing in, and ids that are not ids are not found', async () => {
    assert.equal((await harness.raw('GET', path())).status, 401);
    assert.equal((await harness.raw('POST', path(), { pass: await harness.passToken(), body: { zone_id: zone, acted_on: day(10), what: 'Nobody' } })).status, 401);
    assert.equal((await stored()).length, 0);
    assert.equal((await manager.get('/farm/farms/not-an-id/fix-check')).status, 404);
    assert.equal((await manager.del(`${path()}/not-an-id`)).status, 404);
  });
});

describe('switched off, paused, or not in the plan', () => {
  test('off: every route is refused, and closing an alert records nothing', async () => {
    const { data: a } = await record();
    for (const s of ['planned', 'retired']) {
      await state(s);
      assert.deepEqual([(await viewer.get(path())).status, (await record({ what: 'Off' })).status, (await manager.del(`${path()}/${a.id}`)).status], [403, 403, 403], s);
    }
    await state('planned');
    await close(await alertOn());
    await deliver();
    await state('on');
    await deliver();   // what was missed while off is not made up later
    assert.deepEqual((await stored()).map((x) => [x.what, x.removed_at]), [['Fixed the pivot nozzle', null]]);
  });
  test('paused: what is there stays readable, nothing new is recorded or removed', async () => {
    const { data: a } = await record();
    await state('paused');
    assert.deepEqual((await shown()).map((x) => x.id), [a.id]);
    assert.deepEqual([(await record({ what: 'Paused' })).status, (await manager.del(`${path()}/${a.id}`)).status], [403, 403]);
    await close(await alertOn()); await deliver();
    await state('on'); await deliver();
    assert.deepEqual((await stored()).map((x) => [x.what, x.removed_at]), [['Fixed the pivot nozzle', null]]);
  });
  test('what it depends on: crop health off refuses it, crop health paused leaves it readable', async () => {
    await record();
    await state('planned', ['crop-health']);
    assert.deepEqual([(await viewer.get(path())).status, (await record({ what: 'x' })).status], [403, 403]);
    await state('paused', ['crop-health']);
    assert.deepEqual([(await viewer.get(path())).status, (await record({ what: 'x' })).status], [200, 403]);
  });
  test('not in the plan: asked to upgrade, and closing an alert records nothing', async () => {
    await db.query('DELETE FROM platform.plan_capability WHERE capability_id = $1 AND plan_version_id = platform.plan_for($2)', [CAP, manager.tenant]);
    const r = await viewer.get(path());
    assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']);
    assert.equal((await record()).status, 402);
    await close(await alertOn()); await deliver();
    assert.equal((await stored()).length, 0);
  });
  test('the migration builds it and does not switch it on', async () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /cannot tell what caused a change/);
    const sql = readFileSync(new URL('../../api/v1/db/sql/410_feat_fix-check.sql', import.meta.url), 'utf8');
    assert.ok(!/state\s*=/.test(sql) && !/plan_capability|depends_on|credits/.test(sql));
    await db.query(sql); await db.query(sql);   // safe to run again, and it leaves the switch alone
    assert.deepEqual(await all('SELECT state, built FROM platform.capability WHERE id = $1', [CAP]), [{ state: 'on', built: true }]);    const more = readFileSync(new URL('../../api/v1/db/sql/411_feat_fix-check__more.sql', import.meta.url), 'utf8');
    assert.ok(!/state\s*=/.test(more) && !/plan_capability|depends_on|credits|UPDATE/.test(more));
    await db.query(more); await db.query(more);
    assert.deepEqual(await all('SELECT gate FROM platform.capability_check WHERE capability_id = $1 ORDER BY gate', [CAP]), [{ gate: 'tests' }]);
    assert.deepEqual(await all('SELECT state FROM platform.capability WHERE id = $1', [CAP]), [{ state: 'on' }]);
  });
});

describe('the verdict', () => {
  test('missing data stays missing: no readings, no numbers', async () => {
    await record();
    const [{ check }] = await shown();
    assert.deepEqual([check.state, check.before, check.normal, check.after, check.passes, check.held], ['no_baseline', null, null, [], 0, false]);
    assert.equal(check.label, 'Nothing to compare with');
    assert.doesNotMatch(check.text, /\d\.\d\d/);
  });
  test('no clear pass, then too early, then a verdict, from the stored readings', async () => {
    await record();
    const look = async () => (await shown())[0].check;
    await readings(...DROPPED);
    let c = await look();
    assert.deepEqual([c.state, c.before.value, c.passes, c.after], ['no_clear_pass', 0.46, 0, []]);
    await readings(...DROPPED, [6, 0.72]);
    c = await look();
    assert.deepEqual([c.state, c.label, c.passes, c.after.map((r) => r.value)], ['too_early', 'Too early to say', 1, [0.72]]);
    await readings(...DROPPED, [6, 0.72], [2, 0.74]);
    c = await look();
    assert.deepEqual([c.state, c.label, c.before.value, c.normal.value, c.after.map((r) => r.value), c.passes, c.final, c.until],
      ['came_back', 'Came back', 0.46, 0.75, [0.72, 0.74], 2, false, day(10 - 42)]);
    assert.equal(c.before.date, at(12).toISOString());
    assert.match(c.text, /Greenness fell from 0\.75 .* to 0\.46 .*before you acted\. After, it was 0\.72 .* and 0\.74 .*back near where it was\. This does not prove your action caused it\./);
    await readings(...DROPPED, [6, 0.5], [2, 0.48]);
    assert.equal((await look()).state, 'still_low');
  });
  test('a sharp drop on the newest pass is held back, the way crop health holds it', async () => {
    await record();
    await readings(...DROPPED, [8, 0.72], [6, 0.74], [2, 0.4]);
    const [{ check }] = await shown();
    assert.deepEqual([check.state, check.passes, check.held, check.after.map((r) => r.value)], ['came_back', 2, true, [0.72, 0.74]]);
    const crop = (await viewer.get(`/farm/farms/${farm}/crop-health`)).data.zones.find((z) => z.zone_id === zone);
    assert.equal(crop.readings.at(-1).status, 'unconfirmed');
  });
  test('each action is judged on its own zone and its own dates', async () => {
    await readings(...DROPPED, [6, 0.72], [2, 0.74]);
    await record({ acted_on: day(10), what: 'Ten days ago' }); await record({ acted_on: day(1), what: 'Yesterday' });
    await record({ zone_id: otherZone, what: 'Other farm' }, manager, otherFarm);
    const byWhat = Object.fromEntries((await shown()).map((a) => [a.what, a.check.state]));
    assert.deepEqual(byWhat, { 'Ten days ago': 'came_back', Yesterday: 'no_clear_pass' });
    assert.equal((await shown(viewer, otherFarm))[0].check.state, 'no_baseline');
  });
  test('reading it twice changes nothing', async () => {
    await readings(...DROPPED, [6, 0.72], [2, 0.74]); await record();
    const a = await viewer.get(path()); const b = await viewer.get(path());
    assert.deepEqual(a.data, b.data);
    assert.equal((await stored()).length, 1);
  });
});

describe('closing an alert as dealt with', () => {
  const tz = async () => (await all('SELECT timezone FROM farm.farm_profile WHERE id = $1', [farm]))[0].timezone;

  test('records an action on that zone, dated the day it was closed, in the note\'s words', async () => {
    const id = await alertOn();
    const r = await manager.post(`/farm/alerts/${id}/resolve`, { reason: 'dealt_with', note: 'Replaced the  pump ' });
    assert.equal(r.status, 200, r.text);
    await deliver();
    const [a] = await shown();
    const [{ closed_at }] = await all('SELECT closed_at FROM farm.alert WHERE id = $1', [id]);
    assert.deepEqual([a.zone_id, a.what, a.from_alert, a.acted_on], [zone, 'Replaced the pump', true, dayIn(await tz(), closed_at)]);
    const [row] = await stored();
    assert.deepEqual([row.alert_id, row.created_by, row.tenant_id, row.farm_id], [id, manager.id, manager.tenant, farm]);
  });
  test('with no note it says which alert', async () => {
    await close(await alertOn()); await deliver();
    assert.deepEqual((await shown()).map((a) => [a.what, a.from_alert]), [['Dealt with: Center Pivot A lost greenness', true]]);
  });
  test('the same event arriving again changes nothing, also after the action was removed', async () => {
    await close(await alertOn(), 'dealt_with', 'Once'); await deliver();
    await replay(); await deliver(); await replay(); await deliver();
    const [a, ...more] = await shown();
    assert.deepEqual([a.what, more.length], ['Once', 0]);
    await manager.del(`${path()}/${a.id}`);
    await replay(); await deliver();
    assert.equal((await shown()).length, 0);
    assert.equal((await stored()).length, 1);
  });
  test('other reasons, alerts with no zone, and alerts still open record nothing', async () => {
    for (const reason of ['harvest', 'false_alarm', 'other', 'recovered', 'passed']) { const id = await alertOn(); await close(id, reason); }
    const noZone = await alertOn({ z: null, category: 'frost' }); await close(noZone);
    const open = await alertOn(); await db.query(`UPDATE farm.alert SET status = 'ack' WHERE id = $1`, [open]);
    await deliver();
    assert.equal((await stored()).length, 0);
  });
  test('an alert reopened before its event is handled records nothing', async () => {
    const id = await alertOn(); await close(id);
    await db.query(`UPDATE farm.alert SET status = 'open', close_reason = NULL WHERE id = $1`, [id]);
    await deliver();
    assert.equal((await stored()).length, 0);
  });
  test('each customer gets only their own', async () => {
    await close(await alertOn({ tenant: rival.tenant, f: rivalFarm, z: rivalZone }), 'dealt_with', 'Theirs');
    await close(await alertOn(), 'dealt_with', 'Ours');
    await deliver();
    assert.deepEqual((await shown()).map((a) => a.what), ['Ours']);
    assert.deepEqual((await shown(rival, rivalFarm)).map((a) => a.what), ['Theirs']);
    assert.deepEqual((await stored()).map((a) => [a.what, a.tenant_id]).sort(), [['Ours', manager.tenant], ['Theirs', rival.tenant]]);
  });
  test('the verdict for it works like any other', async () => {
    await readings(...DROPPED);
    await close(await alertOn()); await deliver();
    const [a] = await shown();
    assert.deepEqual([a.check.state, a.check.before.value], ['no_clear_pass', 0.46]);
  });
  test('a closing note longer than we keep is cut on a word, not replaced by the title', async () => {
    const note = `Replaced the pump. ${'Then checked every nozzle on the east span. '.repeat(8)}`.slice(0, 400);
    const r = await manager.post(`/farm/alerts/${await alertOn()}/resolve`, { reason: 'dealt_with', note });
    assert.equal(r.status, 200, r.text);
    await deliver();
    const [a] = await shown();
    assert.ok(a.what.startsWith('Replaced the pump. Then checked every nozzle') && a.what.endsWith('…') && a.what.length <= MAX_WHAT, a.what);
  });
  test('its words say the alert was closed, not that you acted, and how to put the real day', async () => {
    // The zone dropped, the pump was fixed two weeks ago, it came back, and today the alert is closed.
    await readings([45, 0.75], [33, 0.74], [21, 0.45], [17, 0.46], [9, 0.72], [4, 0.74]);
    await manager.post(`/farm/alerts/${await alertOn()}/resolve`, { reason: 'dealt_with', note: 'Replaced the pump two weeks ago' });
    await deliver();
    const [auto] = await shown();
    assert.equal(auto.from_alert, true);
    assert.match(auto.check.text, /before the alert was closed\./);
    assert.doesNotMatch(auto.check.text, /you acted/);
    assert.match(auto.check.text, /dated the day the alert was closed, which may be later than the work\. If the work was done earlier, an owner or manager can remove it and record the day it was done\./);
    const real = await record({ acted_on: day(14), what: 'Replaced the pump' });
    assert.deepEqual([real.status, real.data.check.state], [201, 'came_back']);
    assert.doesNotMatch(real.data.check.text, /alert/);
  });
  test('text that shows as nothing is refused', async () => {
    for (const what of ['\u200b\u200b', '\u202e', '\u00ad \u2060']) assert.equal((await record({ what })).status, 400, JSON.stringify(what));
    assert.equal((await stored()).length, 0);
  });
});
