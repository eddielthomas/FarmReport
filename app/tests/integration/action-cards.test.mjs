// Action cards through the API: a card per live alert, ticks, notes, and what is at stake.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const NEEDS = ['action-cards', 'change-alerts', 'zone-rules', 'crop-health', 'scan.optical', 'weather-alerts', 'scan.weather'];
const TABLES = ['farm.action_card_step', 'farm.action_card_note', 'farm.action_card_value'];
let owner; let manager; let viewer; let admin; let rival; let farm; let zone; let acres; let rivalFarm; let fresh; let n = 0;

const state = (s, ids = ['action-cards']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const inPlans = (id) => db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
const raise = async (category, { zoneId = null, status = 'open', tenant = manager.tenant, farmId = farm } = {}) => (await all(
  `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, status, dedup_key)
   VALUES ($1, $2, $3, 'medium', $4, $5, 'A test alert.', $6, $7) RETURNING id`,
  [tenant, farmId, zoneId, category, `Test ${category}`, status, `test:${category}:${n++}`]))[0].id;
const base = () => `/farm/farms/${farm}/action-cards`;
const cards = async (who = viewer) => { const r = await who.get(base()); assert.equal(r.status, 200, r.text); return r.data.cards; };
const cardOf = async (alertId, who) => (await cards(who)).find((c) => c.alert_id === alertId);
const tick = (alertId, step, done = true, who = manager, farmId = farm) => who.put(`/farm/farms/${farmId}/action-cards/${alertId}/steps/${step}`, { done });
const write = (alertId, text, who = manager, farmId = farm) => who.post(`/farm/farms/${farmId}/action-cards/${alertId}/notes`, { text });
const value = (body, who = manager, farmId = farm) => who.put(`/farm/farms/${farmId}/action-cards/value`, body);
const stored = async () => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await all(`SELECT count(*)::int AS n FROM ${t}`))[0].n])));
const NOTHING = Object.fromEntries(TABLES.map((t) => [t, 0]));

before(async () => {
  await start();
  [fresh] = await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'action-cards'`);
  await state('on', NEEDS); await inPlans('action-cards');
  [owner, manager, viewer, admin, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [manager.tenant]);
  [{ id: zone, acres }] = await all('SELECT id, (ST_Area(geom) / 4046.8564)::float8 AS acres FROM farm.zone WHERE farm_id = $1 ORDER BY created_at LIMIT 1', [farm]);
  const made = await rival.post('/farm/farms', { name: 'Rival farm', boundaries: square(-93.1, 42.1) });
  assert.equal(made.status, 201, made.text);
  rivalFarm = made.data.id;
});
after(stop);
beforeEach(async () => {
  await state('on', NEEDS); await inPlans('action-cards'); await inPlans('change-alerts'); await inPlans('weather-alerts');
  await db.query('DELETE FROM farm.alert');
  for (const t of TABLES) await db.query(`DELETE FROM ${t}`);
});

describe('a card for each live alert', () => {
  test('the list fits the kind of alert, and closed alerts have no card', async () => {
    const drop = await raise('greenness-drop', { zoneId: zone });
    const frost = await raise('frost');
    await raise('heat', { status: 'resolved' });
    const seen = await raise('wind', { status: 'ack' });
    const got = await cards();
    assert.deepEqual(got.map((c) => c.alert_id).sort(), [drop, frost, seen].sort());
    const by = Object.fromEntries(got.map((c) => [c.alert_id, c]));
    assert.deepEqual([by[drop].list, by[frost].list, by[seen].list], ['greenness-drop', 'frost', 'wind']);
    assert.deepEqual([by[drop].zone_id, by[frost].zone_id], [zone, null]);
    for (const c of got) {
      assert.ok(c.steps.length >= 4 && c.steps.every((s) => s.key && s.text && s.done === null), c.list);
      assert.ok(c.about.length > 0 && c.sources.length > 0 && c.sources.every((s) => /^https:\/\//.test(s.url)), c.list);
      assert.deepEqual(c.notes, []);
    }
  });
  test('a card says nothing of the alert itself: its words come from the alert list, for the same alerts', async () => {
    const drop = await raise('greenness-drop', { zoneId: zone }); const frost = await raise('frost');
    const got = await cards();
    for (const c of got) assert.deepEqual(Object.keys(c).sort(), ['about', 'alert_id', 'figures', 'list', 'no_stake', 'notes', 'sources', 'stake', 'steps', 'zone_id']);
    assert.ok(!JSON.stringify(got).includes('A test alert'));
    const listed = (await viewer.get(`/farm/alerts?farm_id=${farm}`)).data.filter((a) => a.status === 'open' || a.status === 'ack').map((a) => a.id);
    assert.deepEqual(listed.sort(), [drop, frost].sort());
    assert.deepEqual(got.map((c) => c.alert_id).sort(), listed.sort());
  });
  test('no live alerts: no cards, and nothing was stored by looking', async () => {
    await raise('frost', { status: 'resolved' });
    const r = await viewer.get(base());
    assert.deepEqual([r.status, r.data], [200, { cards: [], more: false }]);
    assert.deepEqual(await stored(), NOTHING);
  });
  test('an alert another feature raised gets no card, and nothing can be recorded on it', async () => {
    // The kit cannot say who may read it, so the server does not guess.
    const other = await raise('made-by-some-feature'); const frost = await raise('frost');
    assert.deepEqual((await cards()).map((c) => c.alert_id), [frost]);
    assert.deepEqual([(await tick(other, 'look')).status, (await write(other, 'Hello.')).status], [404, 404]);
    assert.deepEqual(await stored(), NOTHING);
  });
  test('cards for the 200 newest open alerts, and the answer says when there are more', async () => {
    // A zone has one live greenness alert at a time, so 201 copies of the demo zone.
    await db.query(
      `WITH z AS (INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom)
                  SELECT tenant_id, farm_id, 'Many ' || g, type, geom FROM farm.zone, generate_series(1, 201) g WHERE id = $3 RETURNING id, name)
       INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, status, dedup_key, created_at)
       SELECT $1, $2, z.id, 'medium', 'greenness-drop', z.name, 'open', 'test:many:' || substr(z.name, 6), now() - make_interval(mins => substr(z.name, 6)::int) FROM z`,
      [manager.tenant, farm, zone]);
    const [oldest] = await all(`SELECT id FROM farm.alert WHERE dedup_key = 'test:many:201'`);
    let r = await viewer.get(base());
    assert.deepEqual([r.status, r.data.cards.length, r.data.more], [200, 200, true]);
    assert.ok(!r.data.cards.some((c) => c.alert_id === oldest.id), 'the oldest is the one left out');
    await db.query(`UPDATE farm.alert SET status = 'resolved' WHERE id = $1`, [oldest.id]);
    r = await viewer.get(base());
    assert.deepEqual([r.data.cards.length, r.data.more], [200, false]);
    await db.query(`DELETE FROM farm.zone WHERE name LIKE 'Many %'`);
  });
  test('nothing about money until someone enters a figure; never for an alert about the whole farm', async () => {
    const drop = await raise('greenness-drop', { zoneId: zone }); const frost = await raise('frost');
    const a = await cardOf(drop); const b = await cardOf(frost);
    assert.deepEqual([a.stake, a.no_stake, a.figures], [null, 'no_figure', { zone: null, farm: null }]);
    assert.deepEqual([b.stake, b.no_stake], [null, 'whole_farm']);
  });
});

describe('ticking steps', () => {
  test('records who and when; a second tick keeps the first; doing it twice changes nothing', async () => {
    const a = await raise('greenness-drop', { zoneId: zone });
    const r = await tick(a, 'walk');
    assert.deepEqual([r.status, r.data], [200, { step: 'walk', done: true, changed: true }], r.text);
    const first = (await cardOf(a)).steps.find((s) => s.key === 'walk').done;
    assert.equal(first.by, 'manager');
    assert.ok(Math.abs(Date.now() - Date.parse(first.at)) < 60_000);
    assert.deepEqual((await tick(a, 'walk', true, owner)).data, { step: 'walk', done: true, changed: false });
    assert.deepEqual((await tick(a, 'walk')).data.changed, false);
    const c = await cardOf(a);
    assert.deepEqual(c.steps.find((s) => s.key === 'walk').done, first);
    assert.equal(c.steps.filter((s) => s.done).length, 1);
    assert.equal((await all('SELECT done_by FROM farm.action_card_step'))[0].done_by, manager.id);
  });
  test('a tick can be cleared, and clearing twice changes nothing', async () => {
    const a = await raise('frost');
    await tick(a, 'thermometer');
    assert.deepEqual((await tick(a, 'thermometer', false, owner)).data, { step: 'thermometer', done: false, changed: true });
    assert.deepEqual((await tick(a, 'thermometer', false)).data, { step: 'thermometer', done: false, changed: false });
    assert.equal((await cardOf(a)).steps.find((s) => s.key === 'thermometer').done, null);
  });
  test('staff are not named, and someone who has left the account stays unknown', async () => {
    const a = await raise('rain');
    assert.equal((await tick(a, 'drains', true, admin)).status, 200);
    await tick(a, 'move');
    await db.query(`UPDATE farm.action_card_step SET done_by = $1 WHERE step = 'move'`, [randomUUID()]);
    const steps = (await cardOf(a)).steps;
    assert.equal(steps.find((s) => s.key === 'drains').done.by, 'Report.Farm staff');
    const gone = steps.find((s) => s.key === 'move').done;
    assert.equal(gone.by, null); assert.ok(gone.at);
  });
  test('a step of another list, a closed alert, an unknown alert and nonsense are refused', async () => {
    const a = await raise('frost'); const done = await raise('heat', { status: 'resolved' });
    assert.deepEqual([(await tick(a, 'walk')).status, (await tick(a, 'walk')).json.error], [400, 'unknown_step']);
    assert.equal((await tick(a, 'constructor')).status, 400);
    for (const body of [undefined, {}, { done: 'yes' }, { done: 1 }, { done: null }, [true], 'true']) {
      assert.equal((await manager.put(`${base()}/${a}/steps/forecast`, body)).status, 400, JSON.stringify(body));
    }
    assert.deepEqual([(await tick(done, 'people')).status, (await tick(done, 'people')).json.error], [409, 'alert_closed']);
    assert.equal((await tick(randomUUID(), 'forecast')).status, 404);
    assert.equal((await manager.put(`${base()}/not-an-id/steps/forecast`, { done: true })).status, 404);
    assert.equal((await manager.put(`${base()}/${a}/steps/Bad%20Step`, { done: true })).status, 404);
    assert.deepEqual(await stored(), NOTHING);
  });
  test('removing the alert removes what was recorded on it', async () => {
    const a = await raise('frost');
    await tick(a, 'forecast'); await write(a, 'Covers are out.');
    await db.query('DELETE FROM farm.alert WHERE id = $1', [a]);
    assert.deepEqual(await stored(), NOTHING);
  });
});

describe('notes', () => {
  test('are kept in order with who wrote them and when', async () => {
    const a = await raise('greenness-drop', { zoneId: zone });
    const r = await write(a, '  Dry at the north end.\r\nPivot looks fine.  ');
    assert.equal(r.status, 201, r.text); assert.equal(r.data.added, true);
    assert.equal((await write(a, 'Sample sent to the county office.', owner)).status, 201);
    const notes = (await cardOf(a)).notes;
    assert.deepEqual(notes.map((x) => [x.text, x.by]), [['Dry at the north end.\nPivot looks fine.', 'manager'], ['Sample sent to the county office.', 'owner']]);
    assert.ok(notes.every((x) => x.id && Math.abs(Date.now() - Date.parse(x.at)) < 60_000));
  });
  test('staff are shown as staff, and a repeat from the same staff member adds nothing', async () => {
    const a = await raise('frost');
    assert.deepEqual([(await write(a, 'Checked from the office.', admin)).status, (await write(a, 'Checked from the office.', admin)).status], [201, 200]);
    assert.deepEqual((await cardOf(a)).notes.map((x) => x.by), ['Report.Farm staff']);
  });
  test('the same person saying the same thing again adds nothing, even twice at once; another person may', async () => {
    const a = await raise('frost');
    const answers = await Promise.all([write(a, 'Checked.'), write(a, 'Checked.'), write(a, 'Checked.')]);
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 200, 201]);
    assert.equal(new Set(answers.map((r) => r.data.id)).size, 1);
    assert.deepEqual([(await write(a, ' Checked. ')).status, (await write(a, 'Checked.', owner)).status], [200, 201]);
    assert.equal((await cardOf(a)).notes.length, 2);
  });
  test('empty, too long, not text, a closed alert and an unknown alert are refused', async () => {
    const a = await raise('frost'); const done = await raise('heat', { status: 'resolved' });
    for (const [text, error] of [['', 'note_is_empty'], ['   ', 'note_is_empty'], ['x'.repeat(1001), 'note_too_long'], [5, 'note_must_be_text'], [null, 'note_must_be_text'], [['a'], 'note_must_be_text']]) {
      const r = await write(a, text); assert.deepEqual([r.status, r.json.error], [400, error], JSON.stringify(text).slice(0, 30));
    }
    assert.equal((await manager.post(`${base()}/${a}/notes`)).status, 400);
    assert.equal((await manager.post(`${base()}/${a}/notes`, 'just text')).status, 400);
    assert.equal((await write(a, 'x'.repeat(1000))).status, 201);
    assert.equal((await write(done, 'Too late.')).status, 409);
    assert.equal((await write(randomUUID(), 'Nowhere.')).status, 404);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.action_card_note'))[0].n, 1);
  });
  test('a card holds fifty notes and no more', async () => {
    const a = await raise('frost');
    await db.query(
      `INSERT INTO farm.action_card_note (tenant_id, farm_id, alert_id, body, written_by)
       SELECT $1, $2, $3, 'note ' || g, $4 FROM generate_series(1, 50) g`, [manager.tenant, farm, a, manager.id]);
    const r = await write(a, 'One more.');
    assert.deepEqual([r.status, r.json.error], [400, 'too_many_notes']);
    assert.equal((await cardOf(a)).notes.length, 50);
  });
});

describe('what is at stake', () => {
  const shown = (a) => (a < 10 ? Math.round(a * 100) / 100 : Math.round(a * 10) / 10);
  test('the zone\'s acres times the figure the customer typed in, and whose figure it is', async () => {
    const a = await raise('greenness-drop', { zoneId: zone });
    const r = await value({ zone_id: zone, value_per_acre: 412.5 });
    assert.deepEqual([r.status, r.data], [200, { zone_id: zone, value_per_acre: 412.5, changed: true }], r.text);
    const c = await cardOf(a);
    assert.ok(acres > 0);
    assert.deepEqual([c.stake.acres, c.stake.usd_per_acre, c.stake.from, c.stake.entered_by, c.no_stake], [shown(acres), 412.5, 'zone', 'manager', null]);
    assert.equal(c.stake.usd, Math.round(c.stake.acres * 412.5));
    assert.ok(Math.abs(Date.now() - Date.parse(c.stake.entered_at)) < 60_000);
    assert.deepEqual(c.figures, { zone: 412.5, farm: null });
  });
  test('the farm\'s figure is used by a zone with none of its own, and taking a figure away shows nothing again', async () => {
    const a = await raise('below-minimum', { zoneId: zone });
    await value({ zone_id: null, value_per_acre: 900 }, owner);
    let c = await cardOf(a);
    assert.deepEqual([c.stake.from, c.stake.usd, c.stake.entered_by, c.figures], ['farm', Math.round(shown(acres) * 900), 'owner', { zone: null, farm: 900 }]);
    await value({ zone_id: zone, value_per_acre: 100 });
    c = await cardOf(a);
    assert.deepEqual([c.stake.from, c.stake.usd, c.figures], ['zone', Math.round(shown(acres) * 100), { zone: 100, farm: 900 }]);
    assert.deepEqual((await value({ zone_id: zone, value_per_acre: null })).data, { zone_id: zone, value_per_acre: null, changed: true });
    assert.equal((await cardOf(a)).stake.from, 'farm');
    await value({ value_per_acre: null });
    c = await cardOf(a);
    assert.deepEqual([c.stake, c.no_stake, c.figures], [null, 'no_figure', { zone: null, farm: null }]);
    assert.equal((await value({ zone_id: zone, value_per_acre: null })).data.changed, false);
  });
  test('saving the same figure again changes nothing, also not who entered it or when', async () => {
    const a = await raise('greenness-drop', { zoneId: zone });
    await value({ zone_id: zone, value_per_acre: 300 });
    const before = (await cardOf(a)).stake;
    assert.equal((await value({ zone_id: zone, value_per_acre: 300 }, owner)).data.changed, false);
    await Promise.all([value({ zone_id: zone, value_per_acre: 300 }), value({ zone_id: zone, value_per_acre: 300 }), value({ value_per_acre: 50 }), value({ value_per_acre: 50 })]);
    assert.deepEqual((await cardOf(a)).stake, before);
    assert.equal((await stored())['farm.action_card_value'], 2);
  });
  test('an alert about the whole farm never gets a figure, even when the farm has one', async () => {
    const frost = await raise('frost');
    await value({ value_per_acre: 900 });
    const c = await cardOf(frost);
    assert.deepEqual([c.stake, c.no_stake, c.figures.farm], [null, 'whole_farm', 900]);
  });
  test('a greenness alert whose zone was removed is not called a whole-farm alert', async () => {
    // A zone has one live alert at a time, so two copies of the demo zone.
    const doomed = (await all(
      `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) SELECT tenant_id, farm_id, 'Doomed ' || g, type, geom
         FROM farm.zone, generate_series(1, 2) g WHERE id = $1 RETURNING id`, [zone])).map((z) => z.id);
    const drop = await raise('greenness-drop', { zoneId: doomed[0] }); const low = await raise('below-minimum', { zoneId: doomed[1] });
    await value({ zone_id: doomed[0], value_per_acre: 400 }); await value({ value_per_acre: 900 });
    assert.deepEqual([(await cardOf(drop)).stake.from, (await cardOf(low)).stake.from], ['zone', 'farm']);
    await db.query('DELETE FROM farm.zone WHERE id = ANY($1::uuid[])', [doomed]);
    for (const id of [drop, low]) {
      const c = await cardOf(id);
      assert.deepEqual([c.zone_id, c.stake, c.no_stake], [null, null, 'zone_gone']);
    }
    // The card still works, and the removed zone's figure went with it.
    assert.equal((await tick(drop, 'walk')).status, 200);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.action_card_value WHERE zone_id IS NOT NULL'))[0].n, 0);
  });
  test('nonsense is refused and nothing is saved', async () => {
    for (const body of [undefined, {}, [], 'x', { value_per_acre: '400' }, { value_per_acre: 0 }, { value_per_acre: -1 }, { value_per_acre: 1000001 }, { value_per_acre: true },
      { zone_id: 'not-an-id', value_per_acre: 400 }, { zone_id: 7, value_per_acre: 400 }, { zone_id: { $ne: null }, value_per_acre: 400 }, { zone_id: zone }]) {
      assert.equal((await value(body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await value({ zone_id: randomUUID(), value_per_acre: 400 })).status, 404);
    assert.deepEqual(await stored(), NOTHING);
  });
});

describe('who may do what', () => {
  test('a viewer reads the card and cannot change anything', async () => {
    const a = await raise('greenness-drop', { zoneId: zone });
    await tick(a, 'walk'); await write(a, 'Looked at it.'); await value({ zone_id: zone, value_per_acre: 400 });
    const was = await stored();
    const c = await cardOf(a, viewer);
    assert.deepEqual([c.steps.find((s) => s.key === 'walk').done.by, c.notes.length, c.stake.usd_per_acre], ['manager', 1, 400]);
    for (const r of [await tick(a, 'pattern', true, viewer), await tick(a, 'walk', false, viewer), await write(a, 'Me too.', viewer),
      await value({ zone_id: zone, value_per_acre: 1 }, viewer), await value({ zone_id: zone, value_per_acre: null }, viewer)]) assert.equal(r.status, 403, r.text);
    assert.deepEqual(await stored(), was);
    assert.equal((await cardOf(a)).stake.usd_per_acre, 400);
  });
  test('another customer gets 404 on every route, also through a farm of their own', async () => {
    const a = await raise('greenness-drop', { zoneId: zone });
    await tick(a, 'walk'); await value({ zone_id: zone, value_per_acre: 400 });
    const was = await stored();
    for (const r of [await rival.get(base()), await tick(a, 'pattern', true, rival), await tick(a, 'walk', false, rival), await write(a, 'Hello.', rival),
      await value({ zone_id: zone, value_per_acre: 1 }, rival), await value({ value_per_acre: 1 }, rival),
      await tick(a, 'pattern', true, rival, rivalFarm), await write(a, 'Hello.', rival, rivalFarm), await value({ zone_id: zone, value_per_acre: 1 }, rival, rivalFarm)]) {
      assert.equal(r.status, 404, r.text);
    }
    assert.deepEqual(await stored(), was);
    const theirs = await rival.get(`/farm/farms/${rivalFarm}/action-cards`);
    assert.deepEqual([theirs.status, theirs.data], [200, { cards: [], more: false }]);
    assert.equal((await owner.get(`/farm/farms/${rivalFarm}/action-cards`)).status, 404);
  });
  test('an alert on another farm of the same customer is not reachable through this one', async () => {
    const [{ id: other }] = await all(
      `INSERT INTO farm.farm_profile (tenant_id, name, timezone, status) VALUES ($1, 'Second farm', 'America/Chicago', 'active') RETURNING id`, [manager.tenant]);
    const there = await raise('frost', { farmId: other });
    assert.equal((await tick(there, 'forecast')).status, 404);
    assert.equal((await write(there, 'Wrong farm.')).status, 404);
    assert.equal((await tick(there, 'forecast', true, manager, other)).status, 200);
    assert.deepEqual((await cards()).map((c) => c.alert_id), []);
    await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [other]);
  });
  test('switched off: every route is refused and nothing is stored', async () => {
    const a = await raise('greenness-drop', { zoneId: zone });
    await state('planned');
    for (const r of [await viewer.get(base()), await tick(a, 'walk'), await write(a, 'Hello.'), await value({ zone_id: zone, value_per_acre: 400 }), await owner.get(base())]) {
      assert.deepEqual([r.status, r.json.error], [403, 'feature_not_available'], r.text);
    }
    assert.deepEqual(await stored(), NOTHING);
  });
  test('paused: what was recorded stays readable, and nothing can be changed', async () => {
    const a = await raise('greenness-drop', { zoneId: zone });
    await tick(a, 'walk'); await write(a, 'Looked at it.'); await value({ zone_id: zone, value_per_acre: 400 });
    const was = await stored();
    await state('paused');
    const c = await cardOf(a, viewer);
    assert.deepEqual([c.steps.find((s) => s.key === 'walk').done.by, c.notes.length, c.stake.usd_per_acre], ['manager', 1, 400]);
    for (const r of [await tick(a, 'pattern'), await tick(a, 'walk', false), await write(a, 'More.'), await value({ zone_id: zone, value_per_acre: null })]) assert.equal(r.status, 403, r.text);
    assert.deepEqual(await stored(), was);
  });
  test('not in the plan: refused as an upgrade', async () => {
    await raise('frost');
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'action-cards'`);
    const r = await viewer.get(base());
    assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']);
  });
  test('the platform\'s own alerts get a card only for customers who may read them', async () => {
    const drop = await raise('greenness-drop', { zoneId: zone }); const frost = await raise('frost');
    await state('paused', ['weather-alerts']);
    assert.equal((await cards()).length, 2, 'paused alerts are still readable');
    await state('planned', ['weather-alerts']);
    assert.deepEqual((await cards()).map((c) => c.alert_id), [drop]);
    assert.deepEqual([(await tick(frost, 'forecast')).status, (await write(frost, 'Hello.')).status], [404, 404]);
    await state('on', ['weather-alerts']);
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'change-alerts'`);
    assert.deepEqual((await cards()).map((c) => c.alert_id), [frost]);
    assert.equal((await tick(drop, 'walk')).status, 404);
    assert.deepEqual(await stored(), NOTHING);
  });
});

test('the migration ships it built, worded honestly, and not switched on', async () => {
  const src = readFileSync(new URL('../../api/v1/db/sql/405_feat_action-cards.sql', import.meta.url), 'utf8');
  assert.ok(!/state\s*=/.test(src));
  assert.deepEqual([fresh.built, fresh.state], [true, 'planned']);
  assert.match(fresh.summary, /check on the ground/); assert.match(fresh.limits_text, /not a forecast of loss/);
  await db.query(src);   // safe to run twice
  for (const t of TABLES) {
    const [{ rls, policies }] = await all(
      `SELECT c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid AND p.polpermissive) AS policies FROM pg_class c WHERE c.oid = $1::regclass`, [t]);
    assert.deepEqual([rls, policies], [true, 1], t);
  }
});

test('the tables keep customers apart for the role the API uses', async () => {
  const a = await raise('greenness-drop', { zoneId: zone });
  await tick(a, 'walk'); await write(a, 'Looked at it.'); await value({ zone_id: zone, value_per_acre: 400 });
  const c = await harness.db.connect();
  const seen = async (tenant) => {
    await c.query('BEGIN');
    try {
      // What withTenantConn does: the tenant setting, then the role without RLS bypass.
      await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('role', 'farm_app', true)`, [tenant]);
      const [{ r }] = (await c.query('SELECT current_user AS r')).rows;
      assert.equal(r, 'farm_app');
      const out = {};
      for (const t of TABLES) out[t] = (await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
      return out;
    } finally { await c.query('ROLLBACK'); }
  };
  try {
    assert.deepEqual(await seen(rival.tenant), NOTHING);
    assert.deepEqual(await seen(manager.tenant), Object.fromEntries(TABLES.map((t) => [t, 1])));
  } finally { c.release(); }
});
