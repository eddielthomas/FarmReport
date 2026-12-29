// Early stress through the API: nothing until checked heat exists, the offer to look, the
// required review, consent, origins, other customers, switches, bad input. Made-up readings only.
//   node scripts/dev/test.mjs --features early-stress,thermal-iq,field-watch,science-estimates tests/integration/early-stress.test.mjs
process.env.FARM_RF2 = '1';   // the RF2 family is off without it; the API process inherits this

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID, randomBytes } from 'node:crypto';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const CAP = 'early-stress';
const NEEDED = ['scan.optical', 'crop-health', 'field-watch', 'thermal-iq', CAP];
const LABEL = 'Needs checking before use: not yet validated against field reports';
const DAY = 86_400_000;
const noon = (ago) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate(), 12) - ago * DAY);
const ymd = (ago) => noon(ago).toISOString().slice(0, 10);

let owner; let manager; let viewer; let rival; let farm; let zone; let peerA; let peerB; let rivalFarm; let fresh; let kind;
const path = (f = farm) => `/farm/farms/${f}/early-stress`;
const state = (s, ids = [CAP]) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const consent = () => db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v1')`, [manager.tenant, farm]);
const demo = (on) => (on
  ? db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'pro_160') ON CONFLICT DO NOTHING`, [manager.tenant])
  : db.query('DELETE FROM platform.demo_account WHERE tenant_id = $1', [manager.tenant]));
const green = (z, ago, value) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
   VALUES ($1, $2, $3, $4, 'ndvi', $5, 'index', 'satellite', $6)`, [manager.tenant, farm, z, `ndvi:${z}:${ago}`, value, noon(ago)]);
// One heat figure, straight into the table the way a checked import would leave it.
const heat = (z, ago, value, { uncertainty = 0.5, maturity = 'QUALIFIED', origin = 'observed' } = {}) => db.query(
  `INSERT INTO farm.science_estimate (tenant_id, farm_id, zone_id, kind, value, uncertainty, null_reason, local_day, maturity, contract_version, source_digest, origin)
   VALUES ($1, $2, $3, 'thermal_contrast_k', $4, $5, NULL, $6, $7, '1.0.0', $8, $9)`,
  [manager.tenant, farm, z, value, uncertainty, ymd(ago), maturity, randomBytes(32).toString('hex'), origin]);
// Greenness every 5 days from 44 days ago, the same for the peers; the zone falls from `fallAgo` on.
async function season({ fallAgo = null, peers = true } = {}) {
  for (const ago of [44, 39, 34, 29, 24, 19, 14, 9, 5, 2]) {
    await green(zone, ago, fallAgo !== null && ago <= fallAgo ? 0.45 : 0.7);
    if (peers) { await green(peerA, ago, 0.7); await green(peerB, ago, 0.72); }
  }
}
const view = async (who = viewer, f = farm) => { const r = await who.get(path(f)); assert.equal(r.status, 200, r.text); return r.data; };
const zoneOf = (p, z = zone) => p.zones.find((x) => x.zone_id === z);

before(async () => {
  await start();
  [fresh] = await all('SELECT state, built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  [{ id: zone, type: kind }] = await all('SELECT id, type FROM farm.zone WHERE farm_id = $1', [farm]);
  const addZone = async (name, lon) => (await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, $4, ST_GeomFromGeoJSON($5)::geography) RETURNING id`,
    [manager.tenant, farm, name, kind, JSON.stringify(square(lon, 42))]))[0].id;
  peerA = await addZone('West pivot', -93.61);
  peerB = await addZone('South pivot', -93.62);
  [{ id: rivalFarm }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [rival.tenant, 'Rival farm']);
});
after(stop);
beforeEach(async () => {
  await state('on', NEEDED);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [NEEDED]);
  for (const t of ['farm.early_stress_review', 'farm.science_estimate', 'farm.observation', 'farm.farm_consent', 'farm.public_reference']) await db.query(`DELETE FROM ${t}`);
  await demo(false);
  await consent();
});

describe('nothing is shown until checked heat exists', () => {
  test('no heat figure: every zone says so, with no episodes and no offer', async () => {
    await season();
    const p = await view();
    assert.deepEqual([p.label, p.validated, p.certainty, p.consent], [LABEL, false, 'thin', true]);
    for (const z of p.zones) assert.deepEqual([z.result.state, z.result.reason, z.episodes.length, z.offer], ['unavailable', 'no_data', 0, null]);
    assert.deepEqual(p.lead_seen.came_before, []);
  });
  test('heat figures that are not checked, or have no uncertainty, are never used', async () => {
    await season();
    await heat(zone, 6, 3.5, { maturity: 'DEVELOPMENT_UNVALIDATED' });
    await heat(zone, 4, 3.5, { uncertainty: null });
    const z = zoneOf(await view());
    assert.deepEqual([z.result.reason, z.episodes.length, z.offer], ['not_qualified', 0, null]);
  });
});

describe('the offer to look', () => {
  test('warm while greenness holds: offered, stage-adjusted against the other zones, waiting for review', async () => {
    await season();
    await heat(zone, 12, 0.4); await heat(zone, 6, 3.2);
    const p = await view();
    const z = zoneOf(p);
    assert.deepEqual([z.origin, z.result.state, z.offer.state, z.offer.start, z.offer.basis, z.offer.review_state], ['observed', 'shown', 'holding', ymd(6), 'peers', 'waiting']);
    assert.match(z.result.inference, /^Worth an inspection/);
    assert.match(z.result.inference, /not a reason to change watering on its own/);
    assert.doesNotMatch(JSON.stringify(p.zones), /predict|forecast|irrigat|will (fall|drop|lose)/i);
  });
  test('heat that came before a fall: the lead time as a range, listed in what was seen so far', async () => {
    await season({ fallAgo: 5 });
    await heat(zone, 14, 3);
    const p = await view();
    const z = zoneOf(p);
    assert.deepEqual([z.offer.state, z.episodes[0].state, z.episodes[0].lead_min_days, z.episodes[0].lead_max_days, z.episodes[0].basis], ['came_before', 'came_before', 5, 9, 'peers']);
    assert.deepEqual(p.lead_seen.came_before.map((x) => [x.zone, x.lead_min_days, x.lead_max_days]), [['Center Pivot A', 5, 9]]);
    assert.match(p.lead_seen.note, /not a forecast/);
  });
  test('greenness that had already fallen: the heat did not come first, and nothing is offered', async () => {
    await season({ fallAgo: 24 });
    await heat(zone, 14, 3);
    const z = zoneOf(await view());
    assert.deepEqual([z.episodes[0].state, z.offer], ['not_first', null]);
  });
  test('a zone with no other zone of its kind is compared with itself, and says it is not stage-adjusted', async () => {
    await db.query('UPDATE farm.zone SET type = $2 WHERE id = $1', [peerA, 'orchard']);
    await db.query('UPDATE farm.zone SET type = $2 WHERE id = $1', [peerB, 'orchard']);
    try {
      await season();
      await heat(zone, 6, 3.2);
      const z = zoneOf(await view());
      assert.equal(z.offer.basis, 'own');
      assert.match(z.offer.basis_words, /NOT adjusted for crop stage/);
    } finally {
      await db.query('UPDATE farm.zone SET type = $2 WHERE id = ANY($1)', [[peerA, peerB], kind]);
    }
  });
});

describe('the required review', () => {
  test('owners and managers review the offer as it is on screen; then record what was found', async () => {
    await season();
    await heat(zone, 6, 3.2);
    const body = { zone_id: zone, episode_start: ymd(6), through_day: ymd(6), state: 'holding', decision: 'inspect' };
    assert.equal((await viewer.post(`${path()}/reviews`, body)).status, 403);
    const r = await manager.post(`${path()}/reviews`, body);
    assert.equal(r.status, 201, r.text);
    const [{ shown, origin }] = await all('SELECT shown, origin FROM farm.early_stress_review');
    assert.deepEqual([shown.zone, shown.label, shown.offer.state, origin], ['Center Pivot A', LABEL, 'holding', 'observed']);
    assert.deepEqual([(await owner.post(`${path()}/reviews`, body)).data.already], [true]);
    assert.deepEqual([(await owner.post(`${path()}/reviews`, { ...body, decision: 'set_aside' })).json.error], ['already_reviewed']);
    const stale = await manager.post(`${path()}/reviews`, { ...body, episode_start: ymd(9), through_day: ymd(9) });
    assert.deepEqual([stale.status, stale.json.error], [409, 'offer_not_current']);
    assert.equal(zoneOf(await view()).offer.review_state, 'reviewed');
    const out = `${path()}/reviews/${r.data.id}/outcome`;
    assert.equal((await viewer.put(out, { outcome: 'normal' })).status, 403);
    assert.deepEqual([(await manager.put(out, { outcome: 'normal' })).data.outcome], ['normal']);
    assert.equal(zoneOf(await view()).offer.review.outcome, 'normal');
    // The greenness falls afterwards: a new claim, so a new review is asked for.
    // Usual on day 4 (after the heat), then low on days 2 and 1, with the peers read on those days too.
    await db.query('DELETE FROM farm.observation WHERE zone_id = $1 AND acquired_at > $2', [zone, noon(6)]);
    for (const z of [zone, peerA, peerB]) await green(z, 4, 0.7);
    await green(peerA, 1, 0.7); await green(peerB, 1, 0.72);
    await green(zone, 2, 0.45); await green(zone, 1, 0.45);
    const later = zoneOf(await view()).offer;
    assert.deepEqual([later.state, later.review_state], ['came_before', 'waiting']);
    const ep = zoneOf(await view()).episodes[0];
    assert.deepEqual([ep.lead_min_days, ep.lead_max_days], [2, 4]);
  });
  test('an offer set aside takes no outcome', async () => {
    await season();
    await heat(zone, 6, 3.2);
    const r = await manager.post(`${path()}/reviews`, { zone_id: zone, episode_start: ymd(6), through_day: ymd(6), state: 'holding', decision: 'set_aside' });
    const o = await manager.put(`${path()}/reviews/${r.data.id}/outcome`, { outcome: 'found' });
    assert.deepEqual([o.status, o.json.error], [409, 'not_sent_to_look']);
  });
});

describe('consent and origins', () => {
  test('without the farm\'s agreement nothing is read', async () => {
    await season();
    await heat(zone, 6, 3.2);
    await db.query('DELETE FROM farm.farm_consent');
    const p = await view();
    assert.deepEqual([p.consent, p.lead_seen], [false, null]);
    for (const z of p.zones) assert.deepEqual([z.result.reason, z.episodes.length, z.offer], ['no_consent', 0, null]);
  });
  test('a customer never sees simulated heat; a demo account sees it labelled', async () => {
    await season();
    await heat(zone, 6, 3.2, { origin: 'simulated' });
    const customer = zoneOf(await view());
    assert.deepEqual([customer.result.reason, customer.origin], ['no_data', null]);
    await demo(true);
    const shown = await view();
    assert.deepEqual([shown.demo, zoneOf(shown).origin, zoneOf(shown).offer.state], [true, 'simulated', 'holding']);
  });
});

describe('who may do what', () => {
  test('another customer gets 404 on every route; a viewer changes nothing', async () => {
    await season();
    await heat(zone, 6, 3.2);
    const r = await manager.post(`${path()}/reviews`, { zone_id: zone, episode_start: ymd(6), through_day: ymd(6), state: 'holding', decision: 'inspect' });
    for (const x of [
      await rival.get(path()), await rival.post(`${path()}/reviews`, { zone_id: zone, episode_start: ymd(6), through_day: ymd(6), state: 'holding', decision: 'inspect' }),
      await rival.put(`${path()}/reviews/${r.data.id}/outcome`, { outcome: 'found' }),
    ]) assert.equal(x.status, 404, x.text);
    assert.equal((await rival.get(path(rivalFarm))).status, 200, 'their own farm works');
    assert.equal((await owner.get(path(randomUUID()))).status, 404);
    assert.equal((await manager.post(`${path()}/reviews`, { zone_id: randomUUID(), episode_start: ymd(6), through_day: ymd(6), state: 'holding', decision: 'inspect' })).status, 404);
    assert.equal((await manager.put(`${path()}/reviews/${randomUUID()}/outcome`, { outcome: 'found' })).status, 404);
    assert.equal((await viewer.put(`${path()}/reviews/${r.data.id}/outcome`, { outcome: 'found' })).status, 403);
    assert.deepEqual(await all('SELECT outcome FROM farm.early_stress_review'), [{ outcome: null }]);
  });
});

describe('switches', () => {
  test('off is refused; field-watch or thermal-iq off refuses it; paused still reads; looking twice changes nothing', async () => {
    await season();
    await heat(zone, 6, 3.2);
    await state('planned');
    assert.equal((await viewer.get(path())).status, 403);
    for (const dep of ['field-watch', 'thermal-iq']) {
      await state('on', NEEDED); await state('planned', [dep]);
      assert.equal((await viewer.get(path())).status, 403, dep);
    }
    await state('on', NEEDED); await state('paused');
    const first = await viewer.get(path());
    assert.equal(first.status, 200);
    assert.equal((await manager.post(`${path()}/reviews`, { zone_id: zone, episode_start: ymd(6), through_day: ymd(6), state: 'holding', decision: 'inspect' })).status, 403);
    const strip = (d) => JSON.stringify(d.zones.map(({ result: { ageDays: _a, ...rest }, ...z }) => ({ ...z, result: rest })));
    assert.equal(strip((await viewer.get(path())).data), strip(first.data));
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.early_stress_review'))[0].n, 0);
  });
});

test('bad input is refused, and nothing is stored', async () => {
  await season();
  await heat(zone, 6, 3.2);
  const ok = { zone_id: zone, episode_start: ymd(6), through_day: ymd(6), state: 'holding', decision: 'inspect' };
  for (const [b, error] of [
    [{ ...ok, zone_id: 'x' }, 'invalid_zone_id'], [{ ...ok, episode_start: '2026-13-01' }, 'invalid_episode_start'],
    [{ ...ok, through_day: 'soon' }, 'invalid_through_day'], [{ ...ok, state: 'predicted' }, 'invalid_state'],
    [{ ...ok, decision: 'irrigate' }, 'invalid_decision'], [{ ...ok, note: 'x' }, 'unknown_field'],
  ]) { const r = await manager.post(`${path()}/reviews`, b); assert.deepEqual([r.status, r.json.error], [400, error], JSON.stringify(b)); }
  assert.equal((await manager.post(`${path()}/reviews`, [1, 2])).status, 400);
  assert.equal((await all('SELECT count(*)::int AS n FROM farm.early_stress_review'))[0].n, 0);
  const r = await manager.post(`${path()}/reviews`, ok);
  assert.deepEqual([(await manager.put(`${path()}/reviews/${r.data.id}/outcome`, { outcome: 'great' })).json.error], ['invalid_outcome']);
});

test('the migration builds it, leaves it planned, is safe to run again, and keeps customers apart', async () => {
  assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
  assert.match(fresh.summary, /Needs checking before use: not yet validated against field reports/);
  assert.match(fresh.limits_text, /never controls irrigation/);
  const sql = readFileSync(new URL('../../api/v1/db/sql/682_feat_early-stress.sql', import.meta.url), 'utf8');
  assert.ok(!/SET state|state\s*=\s*'/.test(sql) && !/plan_capability|depends_on|credits/.test(sql));
  await db.query(sql); await db.query(sql);
  assert.deepEqual(await all('SELECT state, built FROM platform.capability WHERE id = $1', [CAP]), [{ state: 'on', built: true }]);
  await season();
  await heat(zone, 6, 3.2);
  await manager.post(`${path()}/reviews`, { zone_id: zone, episode_start: ymd(6), through_day: ymd(6), state: 'holding', decision: 'inspect' });
  const [{ rls }] = await all(`SELECT relrowsecurity AS rls FROM pg_class WHERE oid = 'farm.early_stress_review'::regclass`);
  assert.equal(rls, true);
  const c = await harness.db.connect();
  const seen = async (tenant) => {
    await c.query('BEGIN');
    try {
      await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('role', 'farm_app', true)`, [tenant]);
      return (await c.query('SELECT count(*)::int AS n FROM farm.early_stress_review')).rows[0].n;
    } finally { await c.query('ROLLBACK'); }
  };
  try {
    assert.equal(await seen(rival.tenant), 0);
    assert.equal(await seen(manager.tenant), 1);
  } finally { c.release(); }
});
