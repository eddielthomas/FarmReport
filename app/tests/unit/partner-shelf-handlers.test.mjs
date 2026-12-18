// The partner shelf's handlers, run against a stand-in for the kit: what they answer,
// what they read to decide, and what they write down. No database is needed.
// The same behaviour is checked against the real database, with the real SQL, in
// tests/integration/partner-shelf.test.mjs. This file proves nothing about the SQL.
import test, { beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { handlers } from '../../api/v1/farm/features/partner-shelf/handlers.mjs';
import { LIMITS } from '../../api/v1/farm/features/partner-shelf/rules.mjs';
import { fakeKit } from '../fixtures/partner-shelf-fake-kit.mjs';

const A = '11111111-1111-4111-8111-111111111111'; const B = '22222222-2222-4222-8222-222222222222';
const as = (tenant, roles = ['farm:view'], sub = `user-${tenant.slice(0, 1)}`) => ({ tenant: { id: tenant }, user: { sub, roles } });
const staff = (over = {}) => ({ ...as(A, ['platform:admin'], 'staff-1'), ...over });
const body = (over = {}) => ({ name: 'Tile drainage', summary: 'Drain tile for wet fields.', url: 'https://example.com/tile?from=shelf', paid: false, rules: { crops: ['corn'] }, ...over });
const WET = [{ soil: { data: { drainage: [{ name: 'Well drained', share: 0.65 }, { name: 'Poorly drained', share: 0.3 }] } } }];

let h; let world;
const call = async (fn, req, params = {}) => { const res = {}; await fn(req, res, params); return res; };
const add = async (over) => { const r = await call(h.add, staff({ body: body(over) })); assert.equal(r.status, 201, r.error); return r.data; };
const shown = async (tenant = A) => (await call(h.shelf, as(tenant))).data.offers;

beforeEach(() => {
  const made = fakeKit(); world = made.world; h = handlers(made.kit);
  world.farms.push(
    { id: 'farm-a', tenantId: A, name: 'Home Farm', crops: ['corn', 'soybean'], lat: 42.03, lon: -93.62, alerts: [], land: [] },
    { id: 'farm-b', tenantId: B, name: 'Rival Wheat Farm', crops: ['wheat'], lat: 38.5, lon: -98.5, alerts: [], land: [] });
});

describe('the customer\'s shelf', () => {
  test('an empty list shows nothing and reads nothing about the customer', async () => {
    assert.deepEqual(await shown(), []);
    assert.deepEqual(world.asked, ['list offers']);
  });
  test('an offer that fits, with why; the link is exactly what staff entered and nothing else is sent', async () => {
    const o = await add({ paid: true }); await add({ name: 'For Nebraska', rules: { states: ['NE'] } });
    assert.deepEqual(await shown(), [{ id: o.id, name: 'Tile drainage', summary: 'Drain tile for wet fields.', url: 'https://example.com/tile?from=shelf', paid: true,
      why: ['Your crop list for Home Farm includes corn.'] }]);
  });
  test('only the facts some offer asks about are read', async () => {
    await add();
    world.asked.length = 0; await shown();
    assert.deepEqual(world.asked, ['list offers', 'list farms'], 'a crop rule needs no soil, no alerts and no access check');
    await add({ name: 'Wet soil', rules: { drainage: ['Poorly drained'] } }); await add({ name: 'Frost cloth', rules: { alerts: ['frost'] } });
    world.asked.length = 0; await shown();
    assert.deepEqual(world.asked, ['list offers', 'list farms', 'may read land-profile on farm-a', 'may read weather-alerts on farm-a', 'read live alerts: frost', 'read soil']);
  });
  test('each kind of rule, from the stored facts', async () => {
    await add({ name: 'State', rules: { states: ['IA'] } }); await add({ name: 'Alert', rules: { alerts: ['frost', 'greenness-drop'] } }); await add({ name: 'Soil', rules: { drainage: ['Poorly drained'] } });
    assert.deepEqual((await shown()).map((o) => [o.name, o.why]), [['State', ['Home Farm is in Iowa.']]]);
    world.farms[0].alerts = ['heat', 'frost']; world.farms[0].land = WET;
    assert.deepEqual((await shown()).map((o) => [o.name, o.why]), [['State', ['Home Farm is in Iowa.']], ['Alert', ['Home Farm has a live frost warning.']],
      ['Soil', ['The USDA soil survey maps about 30% of a field on Home Farm as poorly drained.']]]);
  });
  test('facts from a feature the customer cannot read are not read and not used', async () => {
    await add({ name: 'Alert', rules: { alerts: ['frost'] } }); await add({ name: 'Soil', rules: { drainage: ['Poorly drained'] } });
    world.farms[0].alerts = ['frost']; world.farms[0].land = WET;
    assert.equal((await shown()).length, 2);
    world.access = { 'weather-alerts': 'not_released', 'land-profile': 'not_in_plan' };
    world.asked.length = 0;
    assert.deepEqual(await shown(), []);
    assert.deepEqual(world.asked, ['list offers', 'list farms', 'may read land-profile on farm-a', 'may read weather-alerts on farm-a', 'read live alerts: frost']);
  });
  test('access is asked farm by farm: a feature tried on one farm says nothing about another', async () => {
    await add({ name: 'Alert', rules: { alerts: ['frost'] } }); await add({ name: 'Soil', rules: { drainage: ['Poorly drained'] } });
    world.farms.push({ id: 'farm-a2', tenantId: A, name: 'Second Farm', crops: [], lat: null, lon: null, alerts: ['frost'], land: WET });
    world.access = { 'weather-alerts': 'not_released', 'land-profile': 'not_released', 'weather-alerts@farm-a': 'ok' };
    assert.deepEqual(await shown(), [], 'frost and wet soil are on the second farm, where neither feature is open');
    world.farms[0].alerts = ['frost'];
    assert.deepEqual((await shown()).map((o) => [o.name, o.why]), [['Alert', ['Home Farm has a live frost warning.']]]);
  });
  test('what we do not know never fits', async () => {
    await add({ name: 'State', rules: { states: ['IA'] } }); await add({ name: 'Soil', rules: { drainage: ['Poorly drained'] } });
    Object.assign(world.farms[0], { lat: null, lon: null });
    for (const land of [[], [{ soil: null }], [{ soil: { failed: true } }], [{ soil: { none: 'no_map' } }], [{ soil: { data: { drainage: [] } } }]]) {
      world.farms[0].land = land; assert.deepEqual(await shown(), [], JSON.stringify(land));
    }
    world.farms.length = 0; assert.deepEqual(await shown(), [], 'a customer with no farms');
  });
  test('no more than a few, and a customer with many farms is looked at only so far', async () => {
    for (let i = 0; i < 5; i++) await add({ name: `Offer ${i}` });
    assert.deepEqual((await shown()).map((o) => o.name), ['Offer 0', 'Offer 1', 'Offer 2']);
    world.farms.length = 0;
    for (let i = 0; i <= LIMITS.farms; i++) world.farms.push({ id: `f${i}`, tenantId: A, name: `Farm ${i}`, crops: i === LIMITS.farms ? ['corn'] : ['rye'] });
    assert.deepEqual(await shown(), [], 'the one farm that fits is past the limit');
  });
});

describe('one customer never learns about another', () => {
  test('each sees only what fits their own farms, with reasons about their own farms', async () => {
    const corn = await add(); const wheat = await add({ name: 'Wheat seed', rules: { crops: ['wheat'], states: ['KS'] } });
    assert.deepEqual((await shown(A)).map((o) => o.id), [corn.id]);
    const theirs = await shown(B);
    assert.deepEqual(theirs.map((o) => [o.id, o.why]), [[wheat.id, ['Your crop list for Rival Wheat Farm includes wheat.', 'Rival Wheat Farm is in Kansas.']]]);
    assert.ok(!JSON.stringify(theirs).includes('Home Farm'));
  });
  test('an offer that fits but is not among the few shown cannot be counted: 404', async () => {
    const made = [];
    for (let i = 0; i <= LIMITS.shown; i++) made.push(await add({ name: `Offer ${i}` }));
    assert.deepEqual((await shown()).map((o) => o.id), made.slice(0, LIMITS.shown).map((o) => o.id));
    assert.equal((await call(h.click, as(A), { offerId: made[LIMITS.shown].id })).status, 404);
    assert.equal((await call(h.click, as(A), { offerId: made[0].id })).status, 200);
    assert.deepEqual([...world.clicks.entries()], [[made[0].id, 1]]);
  });
  test('an offer that does not fit you cannot be counted: 404', async () => {
    const corn = await add();
    assert.equal((await call(h.click, as(B), { offerId: corn.id })).status, 404);
    assert.equal((await call(h.click, as(A), { offerId: '00000000-0000-4000-8000-000000000000' })).status, 404);
    assert.equal(world.clicks.size, 0);
  });
});

describe('opening a link', () => {
  test('adds one to the count, and writes nothing else down', async () => {
    const o = await add();
    const audits = world.audits.length;
    assert.deepEqual((await call(h.click, as(A), { offerId: o.id })).data, { counted: true });
    assert.deepEqual((await call(h.click, as(A, ['farm:view'], 'someone-else'), { offerId: o.id })).data, { counted: true });
    assert.equal(world.clicks.get(o.id), 2);
    assert.equal(world.audits.length, audits, 'no record of who opened it');
    assert.deepEqual((await call(h.listAll, staff())).data.offers.map((x) => x.clicks), [2]);
  });
  test('staff looking around are not counted', async () => {
    const o = await add();
    assert.deepEqual((await call(h.click, staff(), { offerId: o.id })).data, { counted: false });
    assert.equal(world.clicks.size, 0);
  });
});

describe('staff keep the list', () => {
  test('the page is told the switch itself, whatever staff may use themselves', async () => {
    for (const state of ['planned', 'testing', 'on', 'paused']) { world.state = state; assert.equal((await call(h.listAll, staff())).data.state, state); }
    world.state = null; assert.equal((await call(h.listAll, staff())).data.state, null, 'no catalogue row: unknown, not guessed');
  });
  test('a new link starts its count again; other changes keep it', async () => {
    const o = await add();
    await call(h.click, as(A), { offerId: o.id }); await call(h.click, as(A), { offerId: o.id });
    const words = await call(h.change, staff({ body: body({ summary: 'New words.' }) }), { offerId: o.id });
    assert.deepEqual([words.data.link_changed, world.clicks.get(o.id)], [false, 2]);
    const moved = await call(h.change, staff({ body: body({ name: 'Other company', url: 'https://other.example.org/' }) }), { offerId: o.id });
    assert.deepEqual([moved.status, moved.data.link_changed, world.clicks.get(o.id) ?? 0], [200, true, 0]);
    assert.deepEqual((await call(h.listAll, staff())).data.offers.map((x) => x.clicks), [0]);
  });
  test('add, change and remove; each is recorded', async () => {
    const made = await add({ paid: true, rules: { crops: ['Corn', 'soybeans'], states: ['ia'] } });
    assert.deepEqual([made.rules, made.paid, made.clicks, made.shown_to], [{ crops: ['corn', 'soybeans'], states: ['IA'] }, true, 0, 'Farms that list corn or soybeans as a crop, and are in Iowa.']);
    const list = (await call(h.listAll, staff())).data;
    assert.deepEqual([list.offers.length, list.offers[0].shown_to, list.choices.states.length, list.limits.shown, list.state], [1, made.shown_to, 56, 3, 'on']);
    const changed = await call(h.change, staff({ body: body({ name: 'Tile, installed', rules: { alerts: ['rain'] } }) }), { offerId: made.id });
    assert.deepEqual([changed.status, changed.data.name, changed.data.paid, changed.data.shown_to], [200, 'Tile, installed', false, 'Farms that have a live heavy rain warning.']);
    assert.equal((await call(h.remove, staff(), { offerId: made.id })).status, 200);
    assert.equal((await call(h.remove, staff(), { offerId: made.id })).status, 404, 'removing it again finds nothing');
    assert.equal((await call(h.change, staff({ body: body() }), { offerId: made.id })).status, 404);
    assert.deepEqual(world.audits.map((a) => [a.action, a.resourceId, a.by]),
      [['farm.partner_offer.add', made.id, 'staff-1'], ['farm.partner_offer.change', made.id, 'staff-1'], ['farm.partner_offer.remove', made.id, 'staff-1']]);
  });
  test('the same offer twice is one offer; the same change twice changes nothing', async () => {
    const made = await add();
    const again = await call(h.add, staff({ body: body({ name: 'TILE DRAINAGE' }) }));
    assert.deepEqual([again.status, again.error, world.offers.length], [409, 'name_taken', 1]);
    const first = await call(h.change, staff({ body: body({ summary: 'New words.' }) }), { offerId: made.id });
    const second = await call(h.change, staff({ body: body({ summary: 'New words.' }) }), { offerId: made.id });
    assert.deepEqual(second.data, first.data);
    const other = await add({ name: 'Another' });
    assert.equal((await call(h.change, staff({ body: body() }), { offerId: other.id })).status, 409);
  });
  test('what we do not understand is refused and nothing is stored', async () => {
    const bad = [[body({ url: 'http://example.com' }), 'invalid_link'], [body({ url: 'javascript:alert(1)' }), 'invalid_link'], [body({ paid: undefined }), 'paid_not_said'],
      [body({ rules: {} }), 'rules_required'], [body({ rules: { alerts: ['tornado'] } }), 'invalid_alerts'], [body({ tenant_id: B }), 'unknown_field'], [null, 'invalid_body'], ['text', 'invalid_body']];
    for (const [b, want] of bad) { const r = await call(h.add, staff({ body: b })); assert.deepEqual([r.status, r.error], [400, want], JSON.stringify(b)); }
    await assert.rejects(call(h.add, staff({ broken: true })), /invalid_json/, 'a body that is not JSON is left to the platform, which answers 400');
    const made = await add();
    const r = await call(h.change, staff({ body: body({ url: 'ftp://example.com' }) }), { offerId: made.id }); assert.deepEqual([r.status, r.error], [400, 'invalid_link']);
    assert.deepEqual(world.offers.map((o) => o.url), ['https://example.com/tile?from=shelf']);
    assert.deepEqual(world.audits.map((a) => a.action), ['farm.partner_offer.add'], 'a refused change is not recorded as a change');
  });
  test('the list has a size limit', async () => {
    for (let i = 0; i < LIMITS.offers; i++) world.offers.push({ id: `o${i}`, name: `n${i}`, rules: { crops: ['rye'] } });
    const r = await call(h.add, staff({ body: body() })); assert.deepEqual([r.status, r.error], [400, 'too_many_offers']);
  });
});
