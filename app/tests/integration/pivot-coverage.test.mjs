// Pivot coverage through the API: nothing until checked figures exist, the checks, the
// required review, studio pivots, consent, origins, other customers, switches, bad input.
// Every pass and every number here is made up (tests/fixtures/pivot-coverage-passes.mjs).
//   node scripts/dev/test.mjs --features pivot-coverage,thermal-iq,twin-store tests/integration/pivot-coverage.test.mjs
process.env.FARM_RF2 = '1';   // the RF2 family is off without it; the API process inherits this

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';
import { CENTER, RADIUS, TOWERS, makePass, weekly, passDocument } from '../fixtures/pivot-coverage-passes.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const CAP = 'pivot-coverage';
const NEEDED = ['thermal-iq', CAP];
const LABEL = 'Needs checking before use: not yet validated against field reports';
const ymd = (ago) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
const LAST = ymd(3);
const DAYS = weekly(LAST, 5);
const ring4 = (d) => (d >= 170 && d < 215 ? 3 : 0);
const BODY = { name: 'North pivot', center: { lng: CENTER[0], lat: CENTER[1] }, radius_m: RADIUS, towers_m: TOWERS, track_buffer_m: 5 };

let owner; let manager; let viewer; let admin; let rival; let farm; let zone; let rivalFarm; let fresh;
const base = (f = farm) => `/farm/farms/${f}/pivot-coverage`;
const state = (s, ids = [CAP]) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const consent = () => db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v1')`, [manager.tenant, farm]);
const demo = (on) => (on
  ? db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'pro_160') ON CONFLICT DO NOTHING`, [manager.tenant])
  : db.query('DELETE FROM platform.demo_account WHERE tenant_id = $1', [manager.tenant]));
// A pass straight into the tables, the way a checked import would leave it (the API refuses
// QUALIFIED documents until the contract is agreed).
async function putPass(pass, { origin = 'observed', maturity = 'QUALIFIED', f = farm, tenant = manager.tenant } = {}) {
  const [{ id }] = await all(
    `INSERT INTO farm.pivot_thermal_pass (tenant_id, farm_id, pass_day, pixel_m, pivot_bearing_deg, maturity, origin, contract_version, source_digest, pixel_count)
     VALUES ($1, $2, $3, $4, $5, $6, $7, '1.0.0', $8, $9) RETURNING id`,
    [tenant, f, pass.day, pass.pixel_m, pass.bearing_deg, maturity, origin, randomBytes(32).toString('hex'), pass.pixels.length]);
  const col = (fn) => pass.pixels.map(fn);
  await db.query(
    `INSERT INTO farm.pivot_thermal_pixel (pass_id, tenant_id, farm_id, n, lng, lat, residual_k, uncertainty_k, mask, null_reason)
     SELECT $1, $2, $3, t.n, t.lng, t.lat, t.r, t.u, t.m, NULL FROM unnest($4::int[], $5::float8[], $6::float8[], $7::float8[], $8::float8[], $9::text[]) t(n, lng, lat, r, u, m)`,
    [id, tenant, f, col((_x, i) => i), col((x) => x.lng), col((x) => x.lat), col((x) => x.residual_k), col((x) => x.uncertainty_k), col((x) => x.mask)]);
  return id;
}
const warmPasses = (opts = {}) => Promise.all(DAYS.map((day) => putPass(makePass({ day, warm: ring4 }), opts)));
const addPivot = async (body = BODY, who = manager) => { const r = await who.post(`${base()}/pivots`, body); assert.equal(r.status, 201, r.text); return r.data; };
const view = async (who = viewer, f = farm) => { const r = await who.get(base(f)); assert.equal(r.status, 200, r.text); return r.data; };

before(async () => {
  await start();
  [fresh] = await all('SELECT state, built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
  [owner, manager, viewer, admin, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  [{ id: rivalFarm }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [rival.tenant, 'Rival farm']);
});
after(stop);
beforeEach(async () => {
  await state('on', NEEDED);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [NEEDED]);
  for (const t of ['farm.pivot_coverage_review', 'farm.pivot_thermal_pass', 'farm.pivot_layout', 'farm.twin', 'farm.farm_consent']) await db.query(`DELETE FROM ${t}`);
  await demo(false);
  await consent();
});

describe('nothing is shown until checked figures exist', () => {
  test('no passes at all: the pivot says so, with no parts and no checks', async () => {
    await addPivot();
    const p = await view();
    assert.deepEqual([p.label, p.validated, p.certainty, p.consent], [LABEL, false, 'thin', true]);
    const [pv] = p.pivots;
    assert.deepEqual([pv.name, pv.source, pv.result.state, pv.result.reason, pv.parts.length, pv.checks.length], ['North pivot', 'entered', 'unavailable', 'no_data', 0, 0]);
    assert.match(pv.result.note, /not an all-clear/);
  });
  test('passes that are not checked yet are kept for staff and never shown', async () => {
    await addPivot();
    const doc = passDocument(makePass({ day: LAST, warm: ring4 }));
    const r = await admin.post(`${base()}/passes`, { document: doc, origin: 'observed' });
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.maturity, r.data.pixel_count, r.data.already], ['RESEARCH_PREVIEW', doc.pixels.length, false]);
    for (const day of DAYS.slice(0, 4)) await putPass(makePass({ day, warm: ring4 }), { maturity: 'DEVELOPMENT_UNVALIDATED' });
    const [pv] = (await view()).pivots;
    assert.deepEqual([pv.result.reason, pv.parts.length, pv.checks.length], ['not_qualified', 0, 0]);
    const list = await admin.get(`${base()}/passes`);
    assert.deepEqual([list.status, list.data.passes.length, list.data.contract], [200, 5, 'pivot_thermal_residuals']);
  });
  test('a document that calls itself QUALIFIED is refused, and nothing is stored', async () => {
    const doc = passDocument(makePass({ day: LAST }), { maturity: 'QUALIFIED', development_only: false });
    const r = await admin.post(`${base()}/passes`, { document: doc, origin: 'observed' });
    assert.deepEqual([r.status, r.json.error], [400, 'qualified_needs_agreement']);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.pivot_thermal_pass'))[0].n, 0);
  });
});

describe('checks and the required review', () => {
  test('a ring warm all the way round in 5 checked passes: one check, its evidence, waiting for review', async () => {
    await addPivot();
    await warmPasses();
    const [pv] = (await view()).pivots;
    assert.deepEqual([pv.origin, pv.result.state, pv.result.provisional, pv.checks.length], ['observed', 'shown', true, 1]);
    const [ch] = pv.checks;
    assert.deepEqual([ch.key, ch.kind, ch.through, ch.review_state, ch.review], ['ring:4', 'ring', LAST, 'waiting', null]);
    assert.match(ch.check, /nozzles/);
    assert.ok(ch.parts.length >= 6 && ch.parts.every((x) => x.passes.length === 5 && x.warm >= 3));
    assert.equal(pv.parts.length, 8 * 12);
  });
  test('owners and managers review; the server keeps the check as it was on screen; viewers cannot', async () => {
    const { id } = await addPivot();
    await warmPasses();
    const path = `${base()}/pivots/${id}/reviews`;
    const body = { check_key: 'ring:4', through_day: LAST, decision: 'inspect' };
    assert.equal((await viewer.post(path, body)).status, 403);
    const r = await manager.post(path, body);
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.decision, r.data.through_day, r.data.outcome], ['inspect', LAST, null]);
    const [{ shown }] = await all('SELECT shown FROM farm.pivot_coverage_review');
    assert.deepEqual([shown.pivot, shown.label, shown.origin, shown.check.key, shown.check.parts.length > 0], ['North pivot', LABEL, 'observed', 'ring:4', true]);
    assert.ok(!JSON.stringify(shown).includes(manager.id), 'no person in the record of what was claimed');
    const again = await owner.post(path, body);
    assert.deepEqual([again.status, again.data.already, again.data.id], [200, true, r.data.id]);
    const other = await owner.post(path, { ...body, decision: 'set_aside' });
    assert.deepEqual([other.status, other.json.error], [409, 'already_reviewed']);
    const old = await manager.post(path, { ...body, through_day: ymd(10) });
    assert.deepEqual([old.status, old.json.error], [409, 'check_not_current']);
    const ch = (await view()).pivots[0].checks[0];
    assert.deepEqual([ch.review_state, ch.review.decision], ['reviewed', 'inspect']);
    // What was found, after the look.
    const out = `${base()}/reviews/${r.data.id}/outcome`;
    assert.equal((await viewer.put(out, { outcome: 'found' })).status, 403);
    const found = await manager.put(out, { outcome: 'found' });
    assert.deepEqual([found.status, found.data.outcome, found.data.changed], [200, 'found', true]);
    assert.deepEqual([(await manager.put(out, { outcome: 'found' })).data.changed], [false]);
    assert.equal((await manager.put(out, { outcome: 'normal' })).data.outcome, 'normal', 'a correction is kept (and audited)');
    // A newer pass: the old review is shown as earlier, and the check may be reviewed again.
    await putPass(makePass({ day: ymd(1), warm: ring4 }));
    const later = (await view()).pivots[0].checks[0];
    assert.deepEqual([later.through, later.review_state, later.review.decision], [ymd(1), 'reviewed_earlier', 'inspect']);
  });
  test('a check set aside takes no outcome', async () => {
    const { id } = await addPivot();
    await warmPasses();
    const r = await manager.post(`${base()}/pivots/${id}/reviews`, { check_key: 'ring:4', through_day: LAST, decision: 'set_aside' });
    const o = await manager.put(`${base()}/reviews/${r.data.id}/outcome`, { outcome: 'found' });
    assert.deepEqual([o.status, o.json.error], [409, 'not_sent_to_look']);
  });
  test('changing the pivot hides older reviews; removing it keeps them as a record', async () => {
    const { id } = await addPivot();
    await warmPasses();
    await manager.post(`${base()}/pivots/${id}/reviews`, { check_key: 'ring:4', through_day: LAST, decision: 'inspect' });
    const ch = await manager.put(`${base()}/pivots/${id}`, { ...BODY, sector_deg: 45 });
    assert.deepEqual([ch.status, ch.data.changed], [200, true]);
    assert.equal(ch.data.checks[0].review_state, 'waiting');
    const same = await manager.put(`${base()}/pivots/${id}`, { ...BODY, sector_deg: 45 });
    assert.deepEqual([same.status, same.data.changed], [200, false]);
    assert.equal((await manager.del(`${base()}/pivots/${id}`)).status, 200);
    assert.deepEqual(await all('SELECT layout_id, check_key FROM farm.pivot_coverage_review'), [{ layout_id: null, check_key: 'ring:4' }]);
    assert.equal((await view()).pivots.length, 0);
  });
});

describe('studio pivots', () => {
  const twin = (id, geometry, kind = 'pivot', f = farm) => db.query(
    `INSERT INTO farm.twin (tenant_id, id, farm_id, kind, name, geometry) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [manager.tenant, id, f, kind, `Twin ${id}`, JSON.stringify(geometry)]);
  test('the centre and radius come from the studio pivot while it is there', async () => {
    await twin('pivot-north', { type: 'circle', center: CENTER, radiusM: RADIUS });
    const pv = await addPivot({ name: 'From the studio', twin_id: 'pivot-north', towers_m: TOWERS, track_buffer_m: 5 });
    assert.deepEqual([pv.source, pv.twin, pv.radius_m], ['twin', { id: 'pivot-north', name: 'Twin pivot-north', missing: false }, RADIUS]);
    await warmPasses();
    const p = await view();
    assert.deepEqual([p.twins, p.pivots[0].checks[0].key], [[{ id: 'pivot-north', name: 'Twin pivot-north', radius_m: RADIUS }], 'ring:4']);
    await db.query(`DELETE FROM farm.twin WHERE id = 'pivot-north'`);
    const gone = (await view()).pivots[0];
    assert.deepEqual([gone.twin.missing, gone.result.reason, gone.result.missing, gone.checks.length], [true, 'no_reference', 'geometry', 0]);
  });
  test('a twin that is not a pivot, one on another farm, towers past its edge: refused', async () => {
    await twin('barn-1', { type: 'rect', center: CENTER, widthM: 10, heightM: 10, rotation: 0 }, 'barn');
    await twin('small', { type: 'circle', center: CENTER, radiusM: 100 });
    const post = (b) => manager.post(`${base()}/pivots`, { name: 'P', towers_m: [50], ...b });
    assert.deepEqual([(await post({ twin_id: 'barn-1' })).json.error], ['twin_not_a_pivot']);
    assert.deepEqual([(await post({ twin_id: 'nope' })).status, (await post({ twin_id: 'nope' })).json.error], [404, 'twin_not_found']);
    assert.deepEqual([(await post({ twin_id: 'small', towers_m: [50, 150] })).json.error], ['invalid_towers']);
  });
});

describe('consent and origins', () => {
  test('without the farm\'s agreement nothing is read', async () => {
    await addPivot();
    await warmPasses();
    await db.query('DELETE FROM farm.farm_consent');
    const p = await view();
    assert.equal(p.consent, false);
    assert.deepEqual([p.pivots[0].result.reason, p.pivots[0].checks.length, p.pivots[0].parts.length], ['no_consent', 0, 0]);
  });
  test('a customer never sees simulated passes; a demo account sees them labelled, never mixed with observed', async () => {
    await addPivot();
    await warmPasses({ origin: 'simulated' });
    const customer = (await view()).pivots[0];
    assert.deepEqual([customer.result.reason, customer.origin, customer.checks.length], ['no_data', null, 0]);
    await demo(true);
    const shown = await view();
    assert.deepEqual([shown.demo, shown.pivots[0].origin, shown.pivots[0].checks.length], [true, 'simulated', 1]);
    // An observed pass appears: only observed passes are read, never the two mixed.
    await putPass(makePass({ day: LAST }));
    const mixed = (await view()).pivots[0];
    assert.deepEqual([mixed.origin, mixed.result.reason], ['observed', 'no_data']);
  });
});

describe('who may do what', () => {
  test('another customer gets 404 on every route', async () => {
    const { id } = await addPivot();
    await warmPasses();
    const [{ id: rid }] = await all(
      `INSERT INTO farm.pivot_coverage_review (tenant_id, farm_id, layout_id, layout_version, check_key, through_day, origin, shown, decision)
       SELECT tenant_id, farm_id, id, updated_at, 'ring:4', $2, 'observed', '{}'::jsonb, 'inspect' FROM farm.pivot_layout WHERE id = $1 RETURNING id`, [id, LAST]);
    const calls = [
      rival.get(base()), rival.post(`${base()}/pivots`, BODY), rival.put(`${base()}/pivots/${id}`, BODY), rival.del(`${base()}/pivots/${id}`),
      rival.post(`${base()}/pivots/${id}/reviews`, { check_key: 'ring:4', through_day: LAST, decision: 'inspect' }),
      rival.put(`${base()}/reviews/${rid}/outcome`, { outcome: 'found' }),
    ];
    for (const r of await Promise.all(calls)) assert.equal(r.status, 404, r.text);
    assert.equal((await rival.get(base(rivalFarm))).status, 200, 'their own farm works');
    assert.equal((await owner.get(base(randomUUID()))).status, 404);
    assert.equal((await manager.put(`${base()}/pivots/${randomUUID()}`, BODY)).status, 404);
    assert.equal((await manager.put(`${base()}/reviews/${randomUUID()}/outcome`, { outcome: 'found' })).status, 404);
    assert.equal((await viewer.get('/farm/farms/not-a-farm/pivot-coverage')).status, 404);
  });
  test('a viewer reads and changes nothing; only staff bring in passes', async () => {
    const { id } = await addPivot();
    for (const r of [await viewer.post(`${base()}/pivots`, { ...BODY, name: 'Other' }), await viewer.put(`${base()}/pivots/${id}`, BODY), await viewer.del(`${base()}/pivots/${id}`)]) assert.equal(r.status, 403);
    assert.equal((await owner.post(`${base()}/passes`, { document: passDocument(makePass({ day: LAST })), origin: 'observed' })).status, 403);
    assert.equal((await owner.get(`${base()}/passes`)).status, 403);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.pivot_layout'))[0].n, 1);
  });
});

describe('switches', () => {
  test('off is refused; thermal-iq off refuses it; paused still reads but changes nothing; looking twice changes nothing', async () => {
    const { id } = await addPivot();
    await warmPasses();
    await state('planned');
    assert.equal((await viewer.get(base())).status, 403);
    await state('on'); await state('planned', ['thermal-iq']);
    assert.equal((await viewer.get(base())).status, 403);
    await state('on', NEEDED); await state('paused');
    const first = await viewer.get(base());
    assert.equal(first.status, 200);
    assert.equal((await manager.post(`${base()}/pivots/${id}/reviews`, { check_key: 'ring:4', through_day: LAST, decision: 'inspect' })).status, 403);
    assert.equal((await manager.post(`${base()}/pivots`, { ...BODY, name: 'B' })).status, 403);
    const second = await viewer.get(base());
    const strip = (d) => JSON.stringify(d.pivots.map(({ result: { ageDays: _a, ...r }, ...p }) => ({ ...p, result: r })));
    assert.equal(strip(second.data), strip(first.data));
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.pivot_coverage_review'))[0].n, 0);
  });
});

describe('bad input', () => {
  test('pivots, reviews and pass documents that are not understood are refused, and nothing is stored', async () => {
    const post = (b) => manager.post(`${base()}/pivots`, b);
    for (const [b, error] of [
      [{ ...BODY, name: '' }, 'invalid_name'], [{ ...BODY, radius_m: 2 }, 'invalid_radius'], [{ ...BODY, towers_m: [] }, 'invalid_towers'],
      [{ ...BODY, sector_deg: 1 }, 'invalid_sector'], [{ ...BODY, extra: 1 }, 'unknown_field'], [{ ...BODY, arc_from_deg: 5 }, 'invalid_arc'],
    ]) { const r = await post(b); assert.deepEqual([r.status, r.json.error], [400, error], JSON.stringify(b)); }
    assert.deepEqual([(await post({ ...BODY, zone_id: randomUUID() })).status], [404]);
    const { id } = await addPivot({ ...BODY, zone_id: zone });
    assert.deepEqual([(await post({ ...BODY, name: 'North pivot', sector_deg: 45 })).status], [409], 'a second pivot by the same name');
    assert.equal((await post({ ...BODY, zone_id: zone })).status, 200, 'the same pivot sent twice is stored once');
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.pivot_layout'))[0].n, 1);
    const rv = (b) => manager.post(`${base()}/pivots/${id}/reviews`, b);
    for (const [b, error] of [
      [{ check_key: 'ring:x', through_day: LAST, decision: 'inspect' }, 'invalid_check_key'],
      [{ check_key: 'ring:4', through_day: '2026-13-01', decision: 'inspect' }, 'invalid_through_day'],
      [{ check_key: 'ring:4', through_day: LAST, decision: 'water' }, 'invalid_decision'],
      [{ check_key: 'ring:4', through_day: LAST, decision: 'inspect', note: 'x' }, 'unknown_field'],
    ]) { const r = await rv(b); assert.deepEqual([r.status, r.json.error], [400, error]); }
    const imp = (b) => admin.post(`${base()}/passes`, b);
    assert.equal((await imp({ document: passDocument(makePass({ day: LAST })), origin: 'invented' })).json.error, 'invalid_origin');
    assert.equal((await imp({ document: { contract: 'x' }, origin: 'observed' })).status, 400);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.pivot_thermal_pass'))[0].n, 0);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.pivot_coverage_review'))[0].n, 0);
  });
  test('the same pass document twice is stored once; with another origin it is refused', async () => {
    const doc = passDocument(makePass({ day: LAST }));
    assert.equal((await admin.post(`${base()}/passes`, { document: doc, origin: 'observed' })).status, 201);
    const again = await admin.post(`${base()}/passes`, { document: doc, origin: 'observed' });
    assert.deepEqual([again.status, again.data.already], [200, true]);
    assert.equal((await admin.post(`${base()}/passes`, { document: doc, origin: 'simulated' })).status, 409);
    assert.deepEqual(await all('SELECT count(*)::int AS n FROM farm.pivot_thermal_pass'), [{ n: 1 }]);
    assert.deepEqual(await all('SELECT count(*)::int AS n FROM farm.pivot_thermal_pixel'), [{ n: doc.pixels.length }]);
  });
});

test('the migration builds it, leaves it planned, is safe to run again, and keeps customers apart', async () => {
  assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
  assert.match(fresh.summary, /Needs checking before use: not yet validated against field reports/);
  assert.match(fresh.limits_text, /provisional/);
  const sql = readFileSync(new URL('../../api/v1/db/sql/681_feat_pivot-coverage.sql', import.meta.url), 'utf8');
  assert.ok(!/SET state|state\s*=\s*'/.test(sql) && !/plan_capability|depends_on|credits/.test(sql));
  await addPivot();
  await db.query(sql); await db.query(sql);
  assert.deepEqual(await all('SELECT state, built FROM platform.capability WHERE id = $1', [CAP]), [{ state: 'on', built: true }]);
  for (const t of ['pivot_layout', 'pivot_thermal_pass', 'pivot_thermal_pixel', 'pivot_coverage_review']) {
    const [{ rls }] = await all(`SELECT relrowsecurity AS rls FROM pg_class WHERE oid = $1::regclass`, [`farm.${t}`]);
    assert.equal(rls, true, t);
  }
  const c = await harness.db.connect();
  const seen = async (tenant) => {
    await c.query('BEGIN');
    try {
      await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('role', 'farm_app', true)`, [tenant]);
      return (await c.query('SELECT count(*)::int AS n FROM farm.pivot_layout')).rows[0].n;
    } finally { await c.query('ROLLBACK'); }
  };
  try {
    assert.equal(await seen(rival.tenant), 0);
    assert.equal(await seen(manager.tenant), 1);
  } finally { c.release(); }
});
