// The partner shelf: staff keep the list, a customer sees only what fits their own
// farms and why, and opening a link leaves a count and nothing else.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];

// The shelf, and the features whose facts its rules can use (with what those depend on).
const CAPS = ['partner-shelf', 'land-profile', 'scan.land', 'weather-alerts', 'scan.weather', 'change-alerts', 'zone-rules', 'crop-health', 'scan.optical'];
const MIGRATIONS = ['450_feat_partner-shelf.sql', '451_feat_partner-shelf__more.sql'].map((f) => new URL(`../../api/v1/db/sql/${f}`, import.meta.url));
const OFFERS = '/farm/partner-shelf/offers';
const SHELF = '/farm/partner-shelf';

let admin; let owner; let manager; let viewer; let rival; let farm; let atStart;
const state = (s, ids = ['partner-shelf']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const body = (over = {}) => ({ name: 'Tile drainage', summary: 'Drain tile for wet fields.', url: 'https://example.com/tile?from=shelf', paid: false, rules: { crops: ['corn'] }, ...over });
const add = async (over) => { const r = await admin.post(OFFERS, body(over)); assert.equal(r.status, 201, r.text); return r.data; };
const shown = async (who = owner) => { const r = await who.get(SHELF); assert.equal(r.status, 200, r.text); return r.data.offers; };
const click = (who, id) => who.post(`${OFFERS}/${id}/click`);
const clicks = async (id) => (await one('SELECT COALESCE(sum(clicks), 0)::int AS n FROM platform.partner_offer_click WHERE offer_id = $1', [id])).n;
const stored = async () => (await one('SELECT count(*)::int AS n FROM platform.partner_offer')).n;
// A soil profile for the demo farm's one zone, filed the way farm/land/land.mjs files it.
const giveSoil = (soil) => db.query(
  `INSERT INTO farm.land_profile (outline_id, tenant_id, farm_id, shape, soil, next_try_at)
   SELECT z.id, z.tenant_id, z.farm_id, md5(ST_AsBinary(ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(z.geom::geometry, 0.00001)), 3)))), $2::jsonb, now() + interval '1 day'
     FROM farm.zone z WHERE z.farm_id = $1
   ON CONFLICT (outline_id) DO UPDATE SET soil = EXCLUDED.soil, shape = EXCLUDED.shape`, [farm, JSON.stringify(soil)]);
const WET = { data: { soils: [], others: 0, mapped: 0.95, drainage: [{ name: 'Well drained', share: 0.65 }, { name: 'Poorly drained', share: 0.3 }] } };
const giveAlert = (category, status = 'open') => db.query(
  `INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title, status) VALUES ($1, $2, 'high', $3, 'A test alert', $4)`, [owner.tenant, farm, category, status]);

before(async () => {
  await start();
  atStart = {
    offers: await stored(),
    capability: await one(`SELECT state, built, limits_text <> '' AS has_limits FROM platform.capability WHERE id = 'partner-shelf'`),
    evidence: await all(`SELECT gate FROM platform.capability_check WHERE capability_id = 'partner-shelf'`),
  };
  [admin, owner, manager, viewer, rival] = await Promise.all([login('admin', 'demo-buyer'), login('owner', 'demo-buyer'), login('manager', 'demo-buyer'),
    login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  await db.query(`INSERT INTO farm.farm_profile (tenant_id, name, crops, boundaries) VALUES ($1, 'Rival Wheat Farm', '{wheat}', ST_Multi(ST_GeomFromGeoJSON($2))::geography)`,
    [rival.tenant, JSON.stringify(square(-98.5, 38.5))]);   // Kansas
});
after(stop);
beforeEach(async () => {
  await state('on', CAPS);
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING`, [CAPS]);
  await db.query('DELETE FROM platform.partner_offer');
  await db.query('DELETE FROM farm.alert'); await db.query('DELETE FROM farm.land_profile');
  await db.query(`DELETE FROM farm.farm_profile WHERE name = 'No Outline Farm'`);
});

describe('the list', () => {
  test('starts empty, built and switched off', () => {
    assert.equal(atStart.offers, 0, 'no company is shipped with the product');
    assert.deepEqual(atStart.capability, { state: 'planned', built: true, has_limits: true });
    assert.deepEqual(atStart.evidence, [{ gate: 'tests' }]);
  });
  test('an empty list shows a customer nothing', async () => assert.deepEqual(await shown(), []));
  test('running the migration again changes nothing, and it never switches the shelf on', async () => {
    const o = await add(); await click(owner, o.id);
    const sql = MIGRATIONS.map((m) => readFileSync(m, 'utf8'));
    for (const x of sql) assert.doesNotMatch(x, /\bstate\s*=/i);
    await state('planned');
    const before = await one(`SELECT row_to_json(c) AS c FROM platform.capability c WHERE id = 'partner-shelf'`);
    for (const x of [...sql, ...sql]) await db.query(x);
    assert.deepEqual(await one(`SELECT row_to_json(c) AS c FROM platform.capability c WHERE id = 'partner-shelf'`), before);
    assert.deepEqual([await stored(), await clicks(o.id)], [1, 1], 'what staff entered is still there');
    assert.equal((await all(`SELECT 1 FROM platform.capability_check WHERE capability_id = 'partner-shelf'`)).length, 1);
  });
  test('the tables are the operator\'s, in schema platform: schema farm holds none of them', async () => {
    const where = await all(`SELECT table_schema || '.' || table_name AS t FROM information_schema.tables WHERE table_name LIKE 'partner_offer%' ORDER BY 1`);
    assert.deepEqual(where.map((r) => r.t), ['platform.partner_offer', 'platform.partner_offer_click']);
  });
  test('a database that made them in schema farm has them moved, with what staff entered and the counts', async () => {
    const o = await add(); await click(owner, o.id);
    await db.query('ALTER TABLE platform.partner_offer_click SET SCHEMA farm'); await db.query('ALTER TABLE platform.partner_offer SET SCHEMA farm');
    await db.query('GRANT SELECT ON farm.partner_offer TO farm_app');   // as the schema's default rights would have given it
    try {
      const more = readFileSync(MIGRATIONS[1], 'utf8');
      await db.query(more); await db.query(more);
    } finally {
      for (const t of ['partner_offer', 'partner_offer_click']) if ((await one(`SELECT to_regclass('farm.${t}') AS r`)).r) await db.query(`ALTER TABLE farm.${t} SET SCHEMA platform`);
    }
    assert.deepEqual([await stored(), await clicks(o.id)], [1, 1]);
    assert.equal((await one(`SELECT to_regclass('farm.partner_offer') AS r`)).r, null);
    assert.equal((await one(`SELECT has_table_privilege('farm_app', 'platform.partner_offer', 'SELECT') AS p`)).p, false);
    assert.equal((await shown()).length, 1);
  });
  test('customer requests cannot read or change the list or the counts in the database', async () => {
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const o = await add();
    for (const sql of ['SELECT 1 FROM platform.partner_offer', `UPDATE platform.partner_offer SET paid = false`, `DELETE FROM platform.partner_offer`,
      'SELECT 1 FROM platform.partner_offer_click', `INSERT INTO platform.partner_offer_click (offer_id, day, clicks) VALUES ('${o.id}', current_date, 99)`]) {
      await assert.rejects(withTenantConn({ tenant: { id: owner.tenant } }, (c) => c.query(sql)), /permission denied/, sql);
    }
  });
});

describe('staff', () => {
  test('add, change and remove an offer', async () => {
    const made = await add({ paid: true, rules: { crops: ['Corn', 'soybeans'], states: ['ia', 'NE'] } });
    assert.deepEqual([made.name, made.paid, made.rules, made.clicks], ['Tile drainage', true, { crops: ['corn', 'soybeans'], states: ['IA', 'NE'] }, 0]);
    assert.equal(made.shown_to, 'Farms that list corn or soybeans as a crop, and are in Iowa or Nebraska.');
    const list = (await admin.get(OFFERS)).data;
    assert.deepEqual(list.offers.map((o) => [o.id, o.clicks, o.clicks_30d]), [[made.id, 0, 0]]);
    assert.deepEqual([list.choices.alerts.length, list.choices.drainage.length, list.choices.states.length], [6, 7, 56]);

    const changed = await admin.put(`${OFFERS}/${made.id}`, body({ name: 'Tile drainage, installed', paid: false, rules: { alerts: ['rain'] } }));
    assert.equal(changed.status, 200, changed.text);
    assert.deepEqual([changed.data.name, changed.data.paid, changed.data.rules], ['Tile drainage, installed', false, { alerts: ['rain'] }]);
    assert.equal((await admin.get(OFFERS)).data.offers[0].shown_to, 'Farms that have a live heavy rain warning.');

    assert.equal((await admin.del(`${OFFERS}/${made.id}`)).status, 200);
    assert.deepEqual((await admin.get(OFFERS)).data.offers, []);
    assert.equal((await admin.del(`${OFFERS}/${made.id}`)).status, 404, 'removing it again finds nothing');
    assert.equal((await admin.put(`${OFFERS}/${made.id}`, body())).status, 404);
  });
  test('the same offer twice is one offer, and the same change twice changes nothing', async () => {
    const made = await add();
    const again = await admin.post(OFFERS, body({ name: 'TILE DRAINAGE' }));
    assert.deepEqual([again.status, again.json.error, await stored()], [409, 'name_taken', 1]);
    const first = await admin.put(`${OFFERS}/${made.id}`, body({ summary: 'New words.' }));
    const second = await admin.put(`${OFFERS}/${made.id}`, body({ summary: 'New words.' }));
    assert.equal(second.status, 200); assert.deepEqual(second.data, first.data, 'not even the time of the last change moves');
    const other = await add({ name: 'Another' });
    assert.equal((await admin.put(`${OFFERS}/${other.id}`, body())).status, 409, 'nor can a change take another offer\'s name');
  });
  test('nobody but staff: owners, managers, viewers and other customers are refused, and nothing changes', async () => {
    const made = await add();
    for (const who of [owner, manager, viewer, rival]) {
      const got = [await who.get(OFFERS), await who.post(OFFERS, body({ name: 'Mine' })), await who.put(`${OFFERS}/${made.id}`, body({ paid: true })), await who.del(`${OFFERS}/${made.id}`)];
      assert.deepEqual(got.map((r) => r.status), [403, 403, 403, 403]);
    }
    assert.deepEqual(await all('SELECT name, paid FROM platform.partner_offer'), [{ name: 'Tile drainage', paid: false }]);
  });
  test('what we do not understand is refused, and nothing is stored', async () => {
    const bad = [
      [body({ url: 'http://example.com/tile' }), 'invalid_link'], [body({ url: 'javascript:alert(1)' }), 'invalid_link'], [body({ url: 'https://user:pw@example.com/' }), 'invalid_link'],
      [body({ url: 'https://10.0.0.1/' }), 'invalid_link'], [body({ paid: undefined }), 'paid_not_said'], [body({ paid: 'no' }), 'paid_not_said'],
      [body({ rules: {} }), 'rules_required'], [body({ rules: undefined }), 'rules_required'], [body({ rules: { crops: [] } }), 'rules_required'],
      [body({ rules: { alerts: ['tornado'] } }), 'invalid_alerts'], [body({ rules: { states: ['ZZ'] } }), 'invalid_states'], [body({ rules: { drainage: ['Soggy'] } }), 'invalid_drainage'],
      [body({ rules: { weather: ['frost'] } }), 'unknown_rule'], [body({ tenant_id: owner.tenant }), 'unknown_field'], [body({ clicks: 100 }), 'unknown_field'],
      [body({ name: '' }), 'invalid_name'], [body({ name: 'x'.repeat(81) }), 'invalid_name'], [body({ summary: 'one\ntwo' }), 'invalid_summary'], [body({ summary: 'x'.repeat(161) }), 'invalid_summary'],
      [[body()], 'invalid_body'], ['just text', 'invalid_body'],
      [body({ name: 'Safe\u202Eelif.exe' }), 'invalid_name'], [body({ summary: 'x\u200By\u0085z' }), 'invalid_summary'],
    ];
    for (const [b, want] of bad) { const r = await admin.post(OFFERS, b); assert.deepEqual([r.status, r.json?.error], [400, want], JSON.stringify(b).slice(0, 90)); }
    const made = await add({ name: 'Kept' });
    for (const [b, want] of bad.slice(0, 6)) { const r = await admin.put(`${OFFERS}/${made.id}`, b); assert.deepEqual([r.status, r.json?.error], [400, want]); }
    // A body that is not JSON at all, and ids that are not ids.
    const broken = await fetch(`http://127.0.0.1:${harness.PORT}/api/v1${OFFERS}`, { method: 'POST', body: '{"name":',
      headers: { authorization: `Bearer ${admin.token}`, 'x-tenant-id': admin.tenant, 'x-access-pass': admin.pass, 'content-type': 'application/json' } });
    assert.equal(broken.status, 400);
    assert.equal((await admin.put(`${OFFERS}/not-an-id`, body())).status, 404); assert.equal((await admin.del(`${OFFERS}/not-an-id`)).status, 404);
    assert.deepEqual(await all('SELECT name, url FROM platform.partner_offer'), [{ name: 'Kept', url: 'https://example.com/tile?from=shelf' }]);
  });
  test('the list can be filled before the shelf is switched on', async () => {
    await state('planned');
    const made = await add();
    assert.equal((await admin.get(OFFERS)).data.offers.length, 1);
    assert.equal((await admin.del(`${OFFERS}/${made.id}`)).status, 200);
  });
});

describe('what a customer sees', () => {
  test('the offers that fit, each with why; a paid placement says so; the link is exactly what staff entered', async () => {
    const paid = await add({ paid: true });
    await add({ name: 'For Nebraska', rules: { states: ['NE'] } });
    const got = await shown();
    assert.deepEqual(got, [{ id: paid.id, name: 'Tile drainage', summary: 'Drain tile for wet fields.', url: 'https://example.com/tile?from=shelf', paid: true,
      why: ['Your crop list for Demo Corn Farm includes corn.'] }]);
    assert.deepEqual(await shown(viewer), got, 'a viewer sees the same');
  });
  test('the state the farm is in', async () => {
    await add({ rules: { states: ['IA'] } });
    assert.deepEqual((await shown())[0].why, ['Demo Corn Farm is in Iowa.']);
  });
  test('a live alert of a kind, and not once it is closed', async () => {
    await add({ rules: { alerts: ['frost', 'greenness-drop'] } });
    assert.deepEqual(await shown(), []);
    await giveAlert('heat'); assert.deepEqual(await shown(), [], 'another kind of alert is not enough');
    await giveAlert('frost');
    assert.deepEqual((await shown())[0].why, ['Demo Corn Farm has a live frost warning.']);
    await db.query(`UPDATE farm.alert SET status = 'resolved' WHERE category = 'frost'`);
    assert.deepEqual(await shown(), []);
  });
  test('a soil drainage class from the stored soil profile', async () => {
    await add({ rules: { drainage: ['Poorly drained', 'Very poorly drained'] } });
    assert.deepEqual(await shown(), [], 'no soil profile yet: unknown, so not shown');
    await giveSoil(WET);
    const kit = await import('../../api/v1/farm/kit.mjs');
    const land = await kit.withTenantConn({ tenant: { id: owner.tenant } }, (c) => kit.landOf(c, farm, owner.tenant));
    assert.ok(land[0]?.soil?.data, 'the soil stand-in must be filed the way the platform reads it');
    assert.deepEqual((await shown())[0].why, ['The USDA soil survey maps about 30% of a field on Demo Corn Farm as poorly drained.']);
  });
  test('every rule of an offer must be met; offers keep the order staff added them, paid or not', async () => {
    const free = await add({ name: 'Free and loose' });
    const close = await add({ name: 'Paid and close', paid: true, rules: { crops: ['corn'], states: ['IA'] } });
    await add({ name: 'Half', rules: { crops: ['corn'], states: ['NE'] } });
    const got = await shown();
    assert.deepEqual(got.map((o) => o.id), [free.id, close.id]);
    assert.deepEqual(got[1].why, ['Your crop list for Demo Corn Farm includes corn.', 'Demo Corn Farm is in Iowa.']);
  });
  test('a crop with a plural name reads right', async () => {
    await db.query(`UPDATE farm.farm_profile SET crops = '{grapes,almonds}' WHERE id = $1`, [farm]);
    try {
      await add({ rules: { crops: ['grapes'] } });
      assert.deepEqual((await shown())[0].why, ['Your crop list for Demo Corn Farm includes grapes.']);
    } finally { await db.query(`UPDATE farm.farm_profile SET crops = '{corn}' WHERE id = $1`, [farm]); }
  });
  test('no more than three at a time', async () => {
    for (let i = 0; i < 5; i++) await add({ name: `Offer ${i}` });
    assert.deepEqual((await shown()).map((o) => o.name), ['Offer 0', 'Offer 1', 'Offer 2']);
  });
  test('missing data stays missing: an unknown fact never fits', async () => {
    await db.query(`INSERT INTO farm.farm_profile (tenant_id, name, crops) VALUES ($1, 'No Outline Farm', '{rye}')`, [owner.tenant]);
    await add({ name: 'Rye anywhere', rules: { crops: ['rye'] } });
    await add({ name: 'Rye in Iowa', rules: { crops: ['rye'], states: ['IA'] } });
    await add({ name: 'Wet soil', rules: { drainage: ['Poorly drained'] } });
    const names = async () => (await shown()).map((o) => o.name);
    assert.deepEqual(await names(), ['Rye anywhere'], 'a farm with no outline is in no state we know of');
    for (const soil of [{ failed: true }, { none: 'no_map' }, { data: { soils: [], drainage: [], mapped: 0 } }, { data: { drainage: [{ name: 'Poorly drained', share: 0.24 }] } }]) {
      await giveSoil(soil); assert.deepEqual(await names(), ['Rye anywhere'], JSON.stringify(soil));
    }
  });
  test('facts from a feature the customer cannot read are not used', async () => {
    await add({ name: 'Frost cloth', rules: { alerts: ['frost'] } }); await add({ name: 'Wet soil', rules: { drainage: ['Poorly drained'] } });
    await giveAlert('frost'); await giveSoil(WET);
    assert.equal((await shown()).length, 2);
    await state('planned', ['weather-alerts']);
    assert.deepEqual((await shown()).map((o) => o.name), ['Wet soil']);
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'land-profile'`);
    assert.deepEqual(await shown(), []);
  });
});

describe('a feature tried on one farm', () => {
  test('its facts are used for that farm only', async () => {
    const [{ id: other }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name, crops) VALUES ($1, 'No Outline Farm', '{rye}') RETURNING id`, [owner.tenant]);
    await state('testing', ['weather-alerts']);
    await db.query(`INSERT INTO platform.capability_tester (capability_id, tenant_id, farm_id) VALUES ('weather-alerts', $1, $2)`, [owner.tenant, other]);
    try {
      await add({ name: 'Frost cloth', rules: { alerts: ['frost'] } });
      await giveAlert('frost');
      assert.deepEqual(await shown(), [], 'frost on the farm where the feature is not open is not used');
      await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title, status) VALUES ($1, $2, 'high', 'frost', 'A test alert', 'open')`, [owner.tenant, other]);
      assert.deepEqual((await shown())[0].why, ['No Outline Farm has a live frost warning.']);
    } finally { await db.query(`DELETE FROM platform.capability_tester WHERE capability_id = 'weather-alerts'`); }
  });
});

describe('one customer never learns about another', () => {
  test('each sees only what fits their own farms, with reasons about their own farms', async () => {
    const corn = await add(); const wheat = await add({ name: 'Wheat seed', rules: { crops: ['wheat'], states: ['KS'] } });
    const theirs = await shown(rival);
    assert.deepEqual(theirs.map((o) => [o.id, o.why]), [[wheat.id, ['Your crop list for Rival Wheat Farm includes wheat.', 'Rival Wheat Farm is in Kansas.']]]);
    assert.deepEqual((await shown()).map((o) => o.id), [corn.id]);
    assert.ok(!JSON.stringify(theirs).includes('Demo') && !JSON.stringify(await shown()).includes('Rival'));
  });
  test('an offer that fits but is not among the three shown cannot be clicked: 404, and nothing is counted', async () => {
    const made = []; for (let i = 0; i < 4; i++) made.push(await add({ name: `Offer ${i}` }));
    assert.deepEqual((await shown()).map((o) => o.id), made.slice(0, 3).map((o) => o.id));
    assert.equal((await click(owner, made[3].id)).status, 404);
    assert.equal(await clicks(made[3].id), 0);
    assert.equal((await click(owner, made[2].id)).status, 200);
  });
  test('an offer that does not fit you cannot be clicked: 404, and nothing is counted', async () => {
    const corn = await add();
    assert.equal((await click(rival, corn.id)).status, 404);
    assert.equal((await click(owner, '00000000-0000-4000-8000-000000000000')).status, 404);
    assert.equal((await click(owner, 'not-an-id')).status, 404);
    assert.equal(await clicks(corn.id), 0);
  });
});

describe('opening a link', () => {
  test('adds one to a count for staff, and keeps nothing about who opened it', async () => {
    const o = await add();
    assert.deepEqual((await click(owner, o.id)).data, { counted: true });
    assert.deepEqual((await click(viewer, o.id)).data, { counted: true });
    assert.deepEqual((await click(admin, o.id)).data, { counted: false }, 'staff looking around are not customers');
    assert.deepEqual(await all('SELECT offer_id, clicks, day = current_date AS today FROM platform.partner_offer_click'), [{ offer_id: o.id, clicks: 2, today: true }]);
    const [row] = (await admin.get(OFFERS)).data.offers; assert.deepEqual([row.clicks, row.clicks_30d], [2, 2]);
    // There is nowhere a customer, a person or a farm could be written down.
    const columns = await all(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'platform' AND table_name LIKE 'partner_offer%' ORDER BY 1, 2`);
    assert.deepEqual(columns.filter((c) => c.table_name === 'partner_offer_click').map((c) => c.column_name), ['clicks', 'day', 'offer_id']);
    assert.ok(!columns.some((c) => /tenant|user|farm_id|person|email|ip/.test(c.column_name)), JSON.stringify(columns));
    await new Promise((r) => { setTimeout(r, 300); });   // audit rows are written after the answer
    assert.deepEqual(await all(`SELECT action FROM iam.audit_event WHERE action ILIKE '%click%' OR (resource IN ('platform.partner_offer', 'farm.partner_offer') AND actor_id <> $1)`, [admin.id]), []);
    assert.equal((await all(`SELECT 1 FROM iam.audit_event WHERE action = 'farm.partner_offer.add' AND resource_id = $1`, [o.id])).length, 1, 'what staff do is recorded');
  });
  test('a new link starts its count again from zero; a change that keeps the link keeps the count', async () => {
    const o = await add(); await click(owner, o.id);
    const same = await admin.put(`${OFFERS}/${o.id}`, body({ summary: 'New words.' }));
    assert.deepEqual([same.status, same.data.link_changed, await clicks(o.id)], [200, false, 1]);
    const moved = await admin.put(`${OFFERS}/${o.id}`, body({ name: 'Other company', url: 'https://other.example.org/' }));
    assert.deepEqual([moved.status, moved.data.link_changed, await clicks(o.id)], [200, true, 0]);
    const [row] = (await admin.get(OFFERS)).data.offers; assert.deepEqual([row.url, row.clicks], ['https://other.example.org/', 0]);
    const refused = await admin.put(`${OFFERS}/${o.id}`, body({ name: 'Other company', url: 'https://third.example.org/', paid: 'no' }));
    assert.equal(refused.status, 400); await click(owner, o.id); assert.equal(await clicks(o.id), 1, 'a refused change resets nothing');
  });
  test('older days still count in the total, not in the last 30 days; removing an offer removes its count', async () => {
    const o = await add();
    await db.query(`INSERT INTO platform.partner_offer_click (offer_id, day, clicks) VALUES ($1, current_date - 45, 7)`, [o.id]);
    await click(owner, o.id);
    const [row] = (await admin.get(OFFERS)).data.offers; assert.deepEqual([row.clicks, row.clicks_30d], [8, 1]);
    await admin.del(`${OFFERS}/${o.id}`);
    assert.deepEqual(await all('SELECT 1 FROM platform.partner_offer_click'), []);
  });
});

describe('the switch', () => {
  test('off: customers are refused, nothing is counted, and staff still have the list', async () => {
    const o = await add();
    await state('planned');
    const got = [await owner.get(SHELF), await viewer.get(SHELF), await click(owner, o.id)];
    assert.deepEqual(got.map((r) => [r.status, r.json.reason]), [[403, 'not_released'], [403, 'not_released'], [403, 'not_released']]);
    assert.equal(await clicks(o.id), 0);
    assert.equal((await admin.get(OFFERS)).data.offers.length, 1);
  });
  test('staff are told the switch itself: in testing, customers who are not testers are refused', async () => {
    await add();
    for (const s of ['planned', 'testing', 'paused', 'on']) { await state(s); assert.equal((await admin.get(OFFERS)).data.state, s); }
    await state('testing');
    const r = await owner.get(SHELF); assert.deepEqual([r.status, r.json.reason], [403, 'not_released']);
  });
  test('paused: customers are shown no offers; staff can still read the list and its counts', async () => {
    const o = await add(); await click(owner, o.id);
    await state('paused');
    assert.deepEqual([(await owner.get(SHELF)).status, (await owner.get(SHELF)).json.reason, (await click(owner, o.id)).status], [403, 'paused', 403]);
    const [row] = (await admin.get(OFFERS)).data.offers; assert.deepEqual([row.id, row.clicks], [o.id, 1]);
    await state('on'); assert.equal((await shown()).length, 1, 'and it comes back when switched on again');
  });
  test('not in the customer\'s plan: refused', async () => {
    await add();
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'partner-shelf'`);
    const r = await owner.get(SHELF); assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']);
  });
});
