// Canal and grade watch through the API: inventory, records, the order, consent, origins,
// other customers, roles and switches. Every number here is made up.
process.env.FARM_RF2 = '1';   // the RF2 family is off without it; the API process inherits this

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const CAP = 'canal-watch';
const CAPS = [CAP, 'ground-iq', 'farm-consent', 'twin-objects'];
const TABLES = ['farm.canal_section', 'farm.canal_structure', 'farm.canal_survey_point', 'farm.canal_balance', 'farm.canal_survey_plan'];
// Two zones side by side; the line runs through both, about 400 ft in each.
const WEST = square(-93.5, 42.0); const EAST = square(-93.498, 42.0);
const LINE = { type: 'LineString', coordinates: [[-93.4995, 42.001], [-93.4965, 42.001]] };

let owner; let manager; let viewer; let admin; let rival; let farm; let west; let east; let rivalFarm; let fresh;
const url = (rest = '', f = farm) => `/farm/farms/${f}/canal-watch${rest}`;
const state = (s, ids = [CAP]) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const consent = () => db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v1')`, [manager.tenant, farm]);
const inPlan = (ids) => db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [ids]);
const demo = (on) => (on
  ? db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'pro_160') ON CONFLICT DO NOTHING`, [manager.tenant])
  : db.query('DELETE FROM platform.demo_account WHERE tenant_id = $1', [manager.tenant]));
const ground = (zoneId, value, over = {}) => {
  const r = { uncertainty: 1, maturity: 'QUALIFIED', origin: 'observed', digest: 'a'.repeat(64), day: '2026-12-01', ...over };
  return db.query(
    `INSERT INTO farm.science_estimate (tenant_id, farm_id, zone_id, kind, value, uncertainty, local_day, maturity, contract_version, source_digest, origin)
     VALUES ($1, $2, $3, 'los_mm', $4, $5, $9, $6, '2.0.0', $7, $8)`,
    [manager.tenant, farm, zoneId, value, r.uncertainty, r.maturity, r.digest, r.origin, r.day]);
};
const stored = async () => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await all(`SELECT count(*)::int AS n FROM ${t}`))[0].n])));
const page = async (who = viewer) => { const r = await who.get(url()); assert.equal(r.status, 200, r.text); return r.data; };
const sectionIn = (p, name) => p.sections.find((s) => s.name === name);
const addSection = async (body = {}, who = manager) => who.post(url('/sections'), { name: 'Main canal', kind: 'canal', lining: 'earth', path: LINE, ...body });
const survey = (sectionId, body = {}, who = manager) => who.post(url(`/sections/${sectionId}/surveys`), {
  point_label: 'Sta 10+00', measured: 'bed', source: 'survey', elevation_ft: 1000, accuracy_ft: 0.05, datum: 'NAVD 88', surveyed_on: '2026-10-02', ...body });
const balance = (sectionId, body = {}, who = manager) => who.post(url(`/sections/${sectionId}/balances`), {
  from_day: '2026-06-01', to_day: '2026-06-30', inflow_af: 100, outflow_af: 70, taken_out_af: 10, in_accuracy_pct: 5, out_accuracy_pct: 5, taken_out_accuracy_pct: 5, ...body });

before(async () => {
  await start();
  [owner, manager, viewer, admin, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  const zone = async (name, g) => (await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, 'field', ST_GeomFromGeoJSON($4)::geography) RETURNING id`,
    [manager.tenant, farm, name, JSON.stringify(g)]))[0].id;
  west = await zone('West field', WEST); east = await zone('East field', EAST);
  [{ id: rivalFarm }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [rival.tenant, 'Rival farm']);
  [fresh] = await all('SELECT built, state, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
});
after(stop);
beforeEach(async () => {
  await state('on', CAPS);
  await inPlan(CAPS);
  for (const t of [...TABLES].reverse()) await db.query(`DELETE FROM ${t}`);
  for (const t of ['farm.science_estimate', 'farm.science_import', 'farm.farm_consent', 'farm.twin']) await db.query(`DELETE FROM ${t}`);
  await demo(false);
  await consent();
});

describe('the inventory', () => {
  test('a manager adds a section with a line; it runs through the zones it crosses; the same again is the same section', async () => {
    const r = await addSection();
    assert.equal(r.status, 201, r.text);
    const s = r.data.section;
    assert.deepEqual([s.name, s.kind_words, s.lining_words, s.has_path, s.path_from], ['Main canal', 'Canal', 'Earth', true, 'pasted']);
    assert.ok(s.length_ft > 750 && s.length_ft < 850, `about 815 ft: ${s.length_ft}`);
    const again = await addSection();
    assert.deepEqual([again.status, again.data.section.id], [200, s.id], 'a retry adds nothing');
    assert.equal((await addSection({ kind: 'ditch' })).status, 409, 'the name is taken by a different section');
    assert.equal((await addSection({ name: 'MAIN CANAL', kind: 'ditch' })).status, 409, 'names are compared without case');
    const zones = sectionIn(await page(), 'Main canal').zones;
    assert.deepEqual(zones.map((z) => z.zone_name).sort(), ['East field', 'West field']);
    for (const z of zones) assert.ok(z.length_ft > 350 && z.length_ft < 450, `${z.zone_name}: ${z.length_ft}`);
  });
  test('a section without a line is kept and says ground figures cannot be matched', async () => {
    assert.equal((await addSection({ name: 'Lateral 4', kind: 'lateral', path: undefined })).status, 201);
    const s = sectionIn(await page(), 'Lateral 4');
    assert.deepEqual([s.has_path, s.length_ft, s.zones.length, s.verdict.ground.state], [false, null, 0, 'no_path']);
  });
  test('a change, a line taken away, and nothing to change', async () => {
    const { data: { section: s } } = await addSection();
    const r = await manager.put(url(`/sections/${s.id}`), { name: 'Main canal upper', note: 'Above the check' });
    assert.deepEqual([r.status, r.data.changed, r.data.section.name, r.data.section.has_path], [200, true, 'Main canal upper', true]);
    const same = await manager.put(url(`/sections/${s.id}`), { name: 'Main canal upper', note: 'Above the check' });
    assert.equal(same.data.changed, false, 'the same values change nothing');
    const off = await manager.put(url(`/sections/${s.id}`), { path: null });
    assert.deepEqual([off.data.section.has_path, off.data.section.path_from], [false, null]);
    assert.equal((await manager.put(url(`/sections/${s.id}`), {})).status, 400);
    await addSection({ name: 'Other' });
    assert.equal((await manager.put(url(`/sections/${s.id}`), { name: 'other' })).status, 409);
  });
  test('structures sit on a section; deleting the section keeps them, off any section, and takes its records', async () => {
    const { data: { section: s } } = await addSection();
    const t = await manager.post(url('/structures'), { name: 'Check 2', kind: 'check', section_id: s.id, station_ft: 400 });
    assert.equal(t.status, 201, t.text);
    assert.equal((await manager.post(url('/structures'), { name: 'Check 2', kind: 'check', section_id: s.id, station_ft: 400 })).status, 200, 'a retry adds nothing');
    assert.equal((await manager.post(url('/structures'), { name: 'Check 2', kind: 'drop' })).status, 409);
    assert.equal((await manager.post(url('/structures'), { name: 'Gate', kind: 'headgate', section_id: randomUUID() })).status, 404);
    assert.equal(sectionIn(await page(), 'Main canal').structures[0].kind_words, 'Check');
    await survey(s.id); await balance(s.id);
    const gone = await manager.del(url(`/sections/${s.id}`));
    assert.deepEqual([gone.status, gone.data.surveys, gone.data.balances], [200, 1, 1]);
    const p = await page();
    assert.deepEqual([p.sections.length, p.structures_off_section.map((x) => x.name)], [0, ['Check 2']]);
    assert.deepEqual(await stored(), { 'farm.canal_section': 0, 'farm.canal_structure': 1, 'farm.canal_survey_point': 0, 'farm.canal_balance': 0, 'farm.canal_survey_plan': 0 });
    assert.equal((await manager.del(url(`/sections/${s.id}`))).status, 404, 'twice: already gone');
    assert.equal((await manager.del(url(`/structures/${t.data.structure.id}`))).status, 200);
  });
});

describe('lines from the Studio', () => {
  const twin = (over = {}) => db.query(
    `INSERT INTO farm.twin (tenant_id, id, farm_id, kind, name, geometry) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [manager.tenant, over.id ?? 'ditch-1', over.farm ?? farm, 'row', over.name ?? 'East ditch', JSON.stringify(over.geometry ?? { type: 'polyline', points: LINE.coordinates })]);
  test('a manager sees the farm\'s Studio lines and copies one; the twin is never changed', async () => {
    await twin();
    await twin({ id: 'barn-1', name: 'Barn', geometry: { type: 'rect', center: [-93.5, 42], widthM: 10, heightM: 10, rotation: 0 } });
    const lines = await manager.get(url('/studio-lines'));
    assert.equal(lines.status, 200, lines.text);
    assert.deepEqual([lines.data.available, lines.data.lines.map((l) => l.name)], [true, ['East ditch']]);
    assert.equal(lines.data.lines[0].points, undefined, 'no coordinates are sent back');
    const before = await all('SELECT * FROM farm.twin ORDER BY id');
    const r = await addSection({ name: 'East ditch', kind: 'ditch', path: undefined, from_twin: 'ditch-1' });
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.section.path_from, r.data.section.from_twin_name, r.data.section.has_path], ['studio', 'East ditch', true]);
    assert.deepEqual(await all('SELECT * FROM farm.twin ORDER BY id'), before);
    assert.equal(sectionIn(await page(), 'East ditch').zones.length, 2);
    assert.equal((await addSection({ name: 'Barn line', path: undefined, from_twin: 'barn-1' })).status, 400, 'a building is not a line');
    assert.equal((await addSection({ name: 'Nothing', path: undefined, from_twin: 'nope' })).status, 404);
    assert.equal((await viewer.get(url('/studio-lines'))).status, 403, 'only for people who add sections');
  });
  test('without twins in the plan nothing is offered or copied', async () => {
    await twin();
    await state('planned', ['twin-objects']);
    assert.deepEqual((await manager.get(url('/studio-lines'))).data, { available: false, lines: [] });
    assert.equal((await addSection({ name: 'East ditch', kind: 'ditch', path: undefined, from_twin: 'ditch-1' })).status, 404);
  });
});

describe('records and the order', () => {
  test('without the data agreement: nothing is recorded or used, and the inventory still shows', async () => {
    const { data: { section: s } } = await addSection();
    await db.query('DELETE FROM farm.farm_consent');
    const r = await survey(s.id);
    assert.deepEqual([r.status, r.json.error], [409, 'no_consent']);
    assert.equal((await balance(s.id)).status, 409);
    assert.deepEqual((await stored())['farm.canal_survey_point'], 0);
    const p = await page();
    assert.deepEqual([p.consent, p.ground, sectionIn(p, 'Main canal').verdict.reason, sectionIn(p, 'Main canal').records], [false, 'no_consent', 'no_consent', null]);
    const one = await viewer.get(url(`/sections/${s.id}`));
    assert.deepEqual([one.status, one.data.surveys, one.data.balances], [200, null, null]);
  });
  test('nothing that can be judged: no section is placed, and the page says why', async () => {
    await addSection();
    const p = await page();
    assert.equal(p.label.text, 'Needs checking before use');
    assert.deepEqual([p.validated, p.abstain, p.ranked], [false, true, 0]);
    const s = sectionIn(p, 'Main canal');
    assert.deepEqual([s.verdict.state, s.verdict.ground.state, s.rank], ['abstain', 'none', undefined]);
    assert.match(p.note, /Not enough to suggest an order yet/);
  });
  test('survey elevations that disagree beyond their accuracies put a section on the list', async () => {
    const { data: { section: s } } = await addSection();
    await addSection({ name: 'Quiet ditch', kind: 'ditch' });
    assert.equal((await survey(s.id, { surveyed_on: '2024-03-03' })).status, 201);
    assert.equal((await survey(s.id, { elevation_ft: 1000.4 })).status, 201);
    const twice = await survey(s.id, { elevation_ft: 1000.4 });
    assert.deepEqual([twice.status, twice.data.changed], [200, false], 'the same record again adds nothing');
    assert.equal((await survey(s.id, { elevation_ft: 1001 })).json.error, 'already_recorded', 'a different value for the same record is refused');
    const p = await page();
    const main = sectionIn(p, 'Main canal');
    assert.deepEqual([main.rank, main.verdict.state, main.verdict.families], [1, 'ranked', ['survey']]);
    assert.match(main.verdict.observation, /0\.40 ft apart/);
    assert.match(main.verdict.nextCheck, /^Survey this section/);
    assert.equal(main.verdict.provisional, true);
    assert.equal(sectionIn(p, 'Quiet ditch').verdict.state, 'abstain');
    assert.deepEqual([p.ranked, p.abstain], [1, false]);
  });
  test('one water balance is not enough; two separate periods are; a missing figure stays missing', async () => {
    const { data: { section: s } } = await addSection();
    assert.equal((await balance(s.id)).status, 201);
    assert.equal(sectionIn(await page(), 'Main canal').verdict.state, 'no_signal');
    assert.equal((await balance(s.id, { from_day: '2026-07-01', to_day: '2026-07-31' })).status, 201);
    assert.equal((await balance(s.id, { from_day: '2026-08-01', to_day: '2026-08-31', taken_out_af: null })).status, 201);
    const main = sectionIn(await page(), 'Main canal');
    assert.deepEqual([main.verdict.state, main.verdict.families], ['ranked', ['delivery']]);
    const rec = (await viewer.get(url(`/sections/${s.id}`))).data;
    assert.deepEqual(rec.balances.map((b) => [b.from_day, b.state, b.taken_out_af, b.unexplained_af]),
      [['2026-08-01', 'not_judged', null, null], ['2026-07-01', 'loss_beyond', 10, 20], ['2026-06-01', 'loss_beyond', 10, 20]]);
    assert.equal((await balance(s.id)).status, 200, 'the same period again adds nothing');
    assert.equal((await balance(s.id, { outflow_af: 71 })).status, 409);
  });
  test('checked ground movement counts from two places, never from one; unchecked figures never count', async () => {
    const { data: { section: s } } = await addSection();
    await ground(west, 6);
    let main = sectionIn(await page(), 'Main canal');
    assert.deepEqual([main.verdict.state, main.verdict.ground.state], ['no_signal', 'one_place']);
    assert.deepEqual(main.zones.find((z) => z.zone_name === 'West field').ground, { state: 'checked', los_mm: 6, sigma_mm: 1, los_in: 0.236, sigma_in: 0.039, beyond: true, observedAt: '2026-12-01', origin: 'observed' });
    await ground(east, -4, { maturity: 'RESEARCH_PREVIEW' });
    assert.equal(sectionIn(await page(), 'Main canal').verdict.ground.state, 'one_place', 'a research preview is not checked');
    await ground(east, -4, { digest: 'b'.repeat(64), day: '2026-12-15' });   // the newer of the two
    main = sectionIn(await page(), 'Main canal');
    assert.deepEqual([main.verdict.state, main.verdict.families, main.rank], ['ranked', ['ground'], 1]);
    assert.match(main.verdict.observation, /two places along this section/);
    // Two kinds of record: earlier in the list, not surer.
    await survey(s.id, { surveyed_on: '2024-03-03' }); await survey(s.id, { elevation_ft: 1000.4 });
    main = sectionIn(await page(), 'Main canal');
    assert.deepEqual(main.verdict.families, ['ground', 'survey']);
    assert.match(main.verdict.support, /do not make the reason surer/);
  });
  test('ground movement is used only when the customer\'s plan has ground-iq', async () => {
    await addSection();
    await ground(west, 6); await ground(east, 6);
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'ground-iq'`);
    try {
      const p = await page();
      assert.equal(p.ground, 'not_in_plan');
      const main = sectionIn(p, 'Main canal');
      assert.deepEqual([main.verdict.state, main.verdict.ground.state], ['abstain', 'not_in_plan']);
      assert.ok(main.zones.every((z) => z.ground.state === 'none'), 'no figure is shown');
      const staff = await admin.get(url());
      assert.equal(staff.data.ground, 'not_in_plan', 'staff see what the customer\'s plan gives');
    } finally { await inPlan(['ground-iq']); }
  });
  test('a customer never sees public-reference or simulated records; a demo account sees them, labelled', async () => {
    const { data: { section: s } } = await addSection();
    await survey(s.id, { surveyed_on: '2024-03-03' }); await survey(s.id, { elevation_ft: 1000.4 });
    await db.query(`UPDATE farm.canal_survey_point SET origin = 'simulated'`);
    await ground(west, 6, { origin: 'public_reference' }); await ground(east, 6, { origin: 'public_reference' });
    let p = await page();
    assert.deepEqual([p.demo, sectionIn(p, 'Main canal').verdict.state, sectionIn(p, 'Main canal').records.surveys], [false, 'abstain', 0]);
    assert.ok(!JSON.stringify(p).includes('public_reference'));
    assert.equal((await manager.del(url(`/surveys/${(await all('SELECT id FROM farm.canal_survey_point LIMIT 1'))[0].id}`))).status, 404, 'cannot remove what it cannot see');
    await demo(true);
    p = await page();
    const main = sectionIn(p, 'Main canal');
    assert.deepEqual([p.demo, main.verdict.families], [true, ['ground', 'survey']]);
    assert.ok(main.zones.every((z) => z.ground.origin === 'public_reference'));
    assert.ok((await viewer.get(url(`/sections/${s.id}`))).data.surveys.every((x) => x.origin === 'simulated'));
  });
  test('a planned survey shows, and a survey recorded since is seen; planning twice changes nothing', async () => {
    const { data: { section: s } } = await addSection();
    const set = await manager.put(url(`/sections/${s.id}/survey-plan`), { due_day: '2027-01-15' });
    assert.deepEqual([set.status, set.data.changed], [200, true], set.text);
    assert.equal((await manager.put(url(`/sections/${s.id}/survey-plan`), { due_day: '2027-01-15' })).data.changed, false);
    const today = new Date().toISOString().slice(0, 10);
    await survey(s.id, { surveyed_on: today });
    assert.deepEqual(sectionIn(await page(), 'Main canal').plan, { due_day: '2027-01-15', planned_on: today, surveyed_since: today });
    assert.equal((await manager.put(url(`/sections/${s.id}/survey-plan`), { due_day: '2020-01-01' })).status, 400);
    assert.deepEqual((await manager.del(url(`/sections/${s.id}/survey-plan`))).data, { removed: true });
    assert.deepEqual((await manager.del(url(`/sections/${s.id}/survey-plan`))).data, { removed: false });
    assert.equal(sectionIn(await page(), 'Main canal').plan, null);
  });
  test('removing a record needs no agreement: a farm can always take back what it typed', async () => {
    const { data: { section: s } } = await addSection();
    const a = await survey(s.id); const b = await balance(s.id);
    await db.query('DELETE FROM farm.farm_consent');
    assert.equal((await manager.del(url(`/surveys/${a.data.id}`))).status, 200);
    assert.equal((await manager.del(url(`/balances/${b.data.id}`))).status, 200);
    assert.equal((await manager.del(url(`/balances/${b.data.id}`))).status, 404);
  });
});

describe('who may do what', () => {
  const everyWrite = (s, t, sv, bl) => [
    ['post', url('/sections'), { name: 'X', kind: 'canal' }], ['put', url(`/sections/${s}`), { name: 'Y' }], ['del', url(`/sections/${s}`)],
    ['post', url('/structures'), { name: 'Z', kind: 'check' }], ['del', url(`/structures/${t}`)],
    ['post', url(`/sections/${s}/surveys`), { point_label: 'A', measured: 'bed', source: 'survey', elevation_ft: 1, datum: 'NAVD 88', surveyed_on: '2026-01-01' }],
    ['del', url(`/surveys/${sv}`)],
    ['post', url(`/sections/${s}/balances`), { from_day: '2026-01-01', to_day: '2026-01-31', inflow_af: 1, outflow_af: 1, taken_out_af: 0 }],
    ['del', url(`/balances/${bl}`)], ['put', url(`/sections/${s}/survey-plan`), {}], ['del', url(`/sections/${s}/survey-plan`)],
  ];
  const seed = async () => {
    const { data: { section: s } } = await addSection();
    const { data: { structure: t } } = await manager.post(url('/structures'), { name: 'Check 2', kind: 'check', section_id: s.id });
    const sv = (await survey(s.id)).data.id; const bl = (await balance(s.id)).data.id;
    return [s.id, t.id, sv, bl];
  };
  test('a viewer reads everything and changes nothing; an owner may change', async () => {
    const ids = await seed();
    const before = await stored();
    assert.equal((await viewer.get(url())).status, 200);
    assert.equal((await viewer.get(url(`/sections/${ids[0]}`))).status, 200);
    for (const [m, path, body] of everyWrite(...ids)) assert.equal((await viewer[m](path, body)).status, 403, `${m} ${path}`);
    assert.deepEqual(await stored(), before);
    assert.equal((await owner.post(url('/structures'), { name: 'Turnout 1', kind: 'turnout', section_id: ids[0] })).status, 201);
  });
  test('another customer gets 404 on every route, and their own farm works', async () => {
    const ids = await seed();
    const before = await stored();
    for (const path of [url(), url(`/sections/${ids[0]}`)]) assert.equal((await rival.get(path)).status, 404, path);
    assert.equal((await rival.get(url('/studio-lines'))).status, 404);
    for (const [m, path, body] of everyWrite(...ids)) assert.equal((await rival[m](path, body)).status, 404, `${m} ${path}`);
    // Their own farm, with our section's id: still not found.
    assert.equal((await rival.get(url(`/sections/${ids[0]}`, rivalFarm))).status, 404);
    assert.equal((await rival.del(url(`/surveys/${ids[2]}`, rivalFarm))).status, 404);
    assert.deepEqual(await stored(), before);
    assert.equal((await rival.get(url('', rivalFarm))).status, 200);
    assert.equal((await owner.get(url('', randomUUID()))).status, 404);
    assert.equal((await viewer.get('/farm/farms/not-a-farm/canal-watch')).status, 404);
  });
  test('the tables keep customers apart for the role the API uses', async () => {
    await seed();
    await manager.put(url(`/sections/${(await all('SELECT id FROM farm.canal_section'))[0].id}/survey-plan`), {});
    const c = await harness.db.connect();
    const seen = async (tenant) => {
      await c.query('BEGIN');
      try {
        await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('role', 'farm_app', true)`, [tenant]);
        const out = {};
        for (const t of TABLES) out[t] = (await c.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
        return out;
      } finally { await c.query('ROLLBACK'); }
    };
    try {
      assert.deepEqual(await seen(rival.tenant), Object.fromEntries(TABLES.map((t) => [t, 0])));
      assert.deepEqual(await seen(manager.tenant), Object.fromEntries(TABLES.map((t) => [t, 1])));
    } finally { c.release(); }
  });
});

describe('switches and input', () => {
  test('off is refused and nothing is stored; paused still reads and changes nothing', async () => {
    const { data: { section: s } } = await addSection();
    await state('planned');
    assert.equal((await viewer.get(url())).status, 403);
    assert.equal((await addSection({ name: 'New' })).status, 403);
    await state('on'); await state('planned', ['ground-iq']);
    assert.equal((await viewer.get(url())).status, 403, 'it depends on ground-iq');
    await state('on', ['ground-iq']); await state('paused');
    assert.equal((await viewer.get(url())).status, 200);
    assert.equal((await viewer.get(url(`/sections/${s.id}`))).status, 200);
    assert.equal((await survey(s.id)).status, 403);
    assert.equal((await addSection({ name: 'New' })).status, 403);
    assert.equal((await manager.get(url('/studio-lines'))).status, 403);
    assert.equal((await stored())['farm.canal_section'], 1);
  });
  test('looking twice changes nothing', async () => {
    const { data: { section: s } } = await addSection();
    await survey(s.id); await balance(s.id); await ground(west, 6);
    const first = await page();
    const tables = await Promise.all(TABLES.map((t) => all(`SELECT * FROM ${t} ORDER BY 1`)));
    const second = await page();
    const strip = (p) => JSON.stringify(p, (k, v) => (k === 'ageDays' ? undefined : v));
    assert.equal(strip(second), strip(first));
    assert.deepEqual(await Promise.all(TABLES.map((t) => all(`SELECT * FROM ${t} ORDER BY 1`))), tables);
  });
  test('bad input is refused with a reason', async () => {
    const { data: { section: s } } = await addSection();
    const cases = [
      [addSection({ name: '' }), 'invalid_name'],
      [addSection({ name: 'B', kind: 'river' }), 'invalid_kind'],
      [addSection({ name: 'B', path: { type: 'Point', coordinates: [1, 2] } }), 'invalid_path'],
      [addSection({ name: 'B', path: { type: 'LineString', coordinates: [[-100, 40], [-97, 40]] } }), 'path_too_long'],
      [manager.post(url('/structures'), { name: 'A', kind: 'dam' }), 'invalid_kind'],
      [survey(s.id, { accuracy_ft: 0 }), 'invalid_accuracy'],
      [survey(s.id, { surveyed_on: '2099-01-01' }), 'invalid_date'],
      [survey(s.id, { elevation_ft: 'high' }), 'invalid_elevation'],
      [balance(s.id, { to_day: '2026-05-01' }), 'invalid_period'],
      [balance(s.id, { inflow_af: -5 }), 'invalid_inflow'],
      [balance(s.id, { in_structure_id: randomUUID() }), 'structure_not_found'],
    ];
    for (const [call, error] of cases) { const r = await call; assert.equal(r.json?.error, error, r.text); }
    assert.equal((await survey(randomUUID())).status, 404, 'a section that is not there');
    const huge = await manager.post(url('/structures'), { name: 'A', kind: 'check', note: 'x'.repeat(20_000) });
    assert.equal(huge.status, 413);
    assert.equal((await stored())['farm.canal_survey_point'], 0);
  });
});

test('the migration ships it built, worded honestly, not switched on, and runs twice', async () => {
  const src = readFileSync(new URL('../../api/v1/db/sql/683_feat_canal-watch.sql', import.meta.url), 'utf8');
  assert.ok(!/state\s*=/.test(src), 'never sets state');
  assert.deepEqual([fresh.built, fresh.state], [true, 'planned']);
  assert.match(fresh.summary, /Needs checking before use/);
  assert.match(fresh.limits_text, /never one/);
  assert.doesNotMatch(fresh.summary + fresh.limits_text, /seep|leak/i);
  await db.query(src);
  for (const t of TABLES) {
    const [{ rls, policies }] = await all(
      `SELECT c.relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid AND p.polpermissive) AS policies FROM pg_class c WHERE c.oid = $1::regclass`, [t]);
    assert.deepEqual([rls, policies], [true, 1], t);
  }
});
