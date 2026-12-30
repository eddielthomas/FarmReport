// The field passport through the API: what is in it, its seal, who may make it, what it
// costs, and that it stays the same afterwards and by link.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { fingerprint, sealHolds } = await import('../../api/v1/farm/features/report-passport/rules.mjs');
const MIGRATION = readFileSync(new URL('../../api/v1/db/sql/510_feat_report-passport.sql', import.meta.url), 'utf8');
// Loaded only by this test, to show that actions are read once the fix-check table exists.
const FIX_CHECK = readFileSync(new URL('../../api/v1/db/sql/410_feat_fix-check.sql', import.meta.url), 'utf8');

const NEEDS = ['reports', 'scan.optical', 'crop-health', 'change-alerts', 'zone-rules', 'scan.land', 'land-profile', 'fix-check', 'stewardship', 'report.verification', 'report.passport'];
let owner; let manager; let viewer; let admin; let rival; let farm; let zone; let other; let pass; let shipped;
const state = (s, ids = ['report.passport']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const make = (body = {}, who = owner) => who.post('/farm/reports/generate', { farm_id: farm, type: 'passport', input: { zone_id: zone }, ...body });
const held = async () => (await all(`SELECT status, used FROM billing.credit_hold WHERE capability_id = 'report.passport' ORDER BY created_at DESC LIMIT 1`))[0] ?? null;
const stored = async () => (await all(`SELECT count(*)::int AS n FROM farm.report WHERE sections->>'kind' = 'passport'`))[0].n;
const reading = (zoneId, at, v) => db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
  VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [owner.tenant, farm, zoneId, `${zoneId}:${at}`, v, at]);
const verification = (season, made, fields) => db.query(`INSERT INTO farm.report (tenant_id, farm_id, type, title, period_start, period_end, status, sections, created_at)
  VALUES ($1,$2,'on-demand','Green cover',$3,$3,'final',$4::jsonb,$3)`, [owner.tenant, farm, made, JSON.stringify({ version: 2, kind: 'verification', season, fields })]);
const coverField = (name, verdict, says = `It says ${verdict}.`) => ({ name, verdict, says, clear: 5, green: 3, cash_off: '2025-10-15', next_in: '2026-04-20', is_default: false, looked: true });
const nowYear = new Date().getUTCFullYear();
const SHAPE = `md5(ST_AsBinary(ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(z.geom::geometry, 0.00001)), 3))))`;

before(async () => {
  await start(); pass = await passToken();
  [shipped] = await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'report.passport'`);
  [owner, manager, viewer, admin, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: zone }] = await all(`SELECT id FROM farm.zone WHERE farm_id = $1 AND name = 'Center Pivot A'`, [farm]);
  // The demo field was added long ago, so green-cover reports made since then can name it.
  await db.query(`UPDATE farm.zone SET created_at = '2024-03-01T00:00:00Z' WHERE id = $1`, [zone]);
  [{ id: other }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom, created_at) VALUES ($1,$2,'East','field', ST_GeomFromGeoJSON($3)::geography, now() + interval '1 second') RETURNING id`,
    [owner.tenant, farm, JSON.stringify(square(-93.6, 42))]);
});
after(stop);
beforeEach(async () => {
  // In this test database only: switched on, and in every plan.
  await state('on', NEEDS);
  for (const id of NEEDS) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  await db.query(`UPDATE platform.capability SET credits = NULL, unit = NULL WHERE id = 'report.passport'`);
  for (const t of ['farm.report_share', 'farm.report', 'billing.credit_hold', 'farm.observation', 'farm.alert', 'farm.land_profile']) await db.query(`DELETE FROM ${t}`);
  if ((await all(`SELECT to_regclass('farm.fix_check_action') IS NOT NULL AS there`))[0].there) await db.query('DELETE FROM farm.fix_check_action');
  await reading(zone, '2024-06-10T17:00:00Z', 0.55); await reading(zone, '2024-07-15T17:00:00Z', 0.82);
  await reading(zone, '2026-06-20T17:00:00Z', 0.74); await reading(other, '2026-06-20T17:00:00Z', 0.11);
  await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, status, close_reason, created_at, closed_at, dedup_key) VALUES
    ($1,$2,$3,'medium','greenness-drop','Greenness fell in Center Pivot A','Two clear passes agree.','resolved','harvest','2024-09-01','2024-09-25','a'),
    ($1,$2,$4,'medium','greenness-drop','Greenness fell in East',NULL,'open',NULL,'2026-07-01',NULL,'b'),
    ($1,$2,$3,'high','frost','Frost tonight',NULL,'open',NULL,'2026-10-01',NULL,'c')`, [owner.tenant, farm, zone, other]);
  await db.query(`INSERT INTO farm.land_profile (outline_id, tenant_id, farm_id, shape, soil, crops, terrain)
    SELECT z.id, z.tenant_id, z.farm_id, ${SHAPE}, $2::jsonb, $3::jsonb, $4::jsonb FROM farm.zone z WHERE z.id = $1`, [zone,
    JSON.stringify({ data: { soils: [{ name: 'Clarion loam', share: 0.7, drainage: 'Moderately well drained' }], others: 0, mapped: 1, drainage: [] }, at: '2026-06-01T00:00:00Z' }),
    JSON.stringify({ data: { years: [{ year: 2025, cover: [{ name: 'Corn', share: 0.9 }] }, { year: 2024, cover: [{ name: 'Soybeans', share: 0.9 }] }] }, at: '2026-06-01T00:00:00Z' }),
    JSON.stringify({ none: 'no_map', at: '2026-06-01T00:00:00Z' })]);
});

test('the migration ships it built, with its limits said, and switched off; running it again changes nothing', async () => {
  assert.deepEqual([shipped.built, shipped.state], [true, 'planned']);
  assert.match(shipped.summary, /history in one document/); assert.match(shipped.limits_text, /not guessed/);
  const row = async () => (await all(`SELECT c.built, c.summary, c.limits_text, c.depends_on, c.credits, (SELECT count(*)::int FROM platform.capability_check k WHERE k.capability_id = c.id) AS checks
    FROM platform.capability c WHERE c.id = 'report.passport'`))[0];
  const first = await row(); await db.query(MIGRATION); await db.query(MIGRATION);
  assert.deepEqual(await row(), first);
  assert.equal((await all(`SELECT state FROM platform.capability WHERE id = 'report.passport'`))[0].state, 'on', 'it leaves the switch alone');
});

describe('what is in it', () => {
  test('one zone, oldest first: outline, land, seasons, alerts, and what we do not hold', async () => {
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([r.data.title, b.version, b.kind, b.field.name, b.field.farm, r.data.farm_id], ['Field passport: Center Pivot A', 2, 'passport', 'Center Pivot A', 'Demo Corn Farm', farm]);
    assert.ok(b.field.acres > 0); assert.equal(b.field.shape.type, 'Polygon');
    assert.deepEqual(b.seasons.slice(0, 3).map((s) => [s.year, s.greenness?.clear ?? null, s.greenness?.peak ?? null, s.alerts.length]), [[2024, 2, 0.82, 1], [2025, null, null, 0], [2026, 1, 0.74, 0]]);
    assert.equal(b.seasons.at(-1).year, nowYear, 'up to the year it is made');
    assert.deepEqual(b.seasons[0].alerts[0], { title: 'Greenness fell in Center Pivot A', summary: 'Two clear passes agree.', raised: '2024-09-01T00:00:00.000Z', closed: '2024-09-25T00:00:00.000Z', outcome: 'Harvest, mowing or planned work' });
    assert.ok(!JSON.stringify(b).includes('Frost'), 'weather warnings are about the farm, not this field');
    assert.ok(!JSON.stringify(b).includes('East'), 'nothing from another zone');
    assert.deepEqual([b.land.soil.soils[0].name, b.land.crops.years.map((y) => y.year), b.land.slope], ['Clarion loam', [2024, 2025], null]);
    for (const m of ['Greenness in 2025: no clear satellite pass was counted.', 'Slope: the public map does not cover this field.', 'Green-cover evidence: no green-cover report has been made that names this field.', 'Actions taken: none recorded for this field.'])
      assert.ok(b.missing.includes(m), `${m}\n${b.missing.join('\n')}`);
    assert.equal(r.data.summary, b.highlights.join(' '));
  });
  test('the seal: a number, when it was made, and a fingerprint of the sections as stored', async () => {
    const r = await make(); const b = r.data.sections;
    assert.match(b.seal.number, /^FP-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    assert.ok(Math.abs(Date.parse(b.seal.made_at) - Date.now()) < 60_000);
    const back = (await viewer.get(`/farm/reports/${r.data.id}`)).data.sections;
    assert.ok(sealHolds(back), 'what is stored still matches its fingerprint'); assert.equal(fingerprint(back), b.seal.sha256);
    const [{ sections }] = await all('SELECT sections FROM farm.report WHERE id = $1', [r.data.id]);
    assert.ok(sealHolds(sections), 'also read straight from the database');
    await db.query(`UPDATE farm.report SET sections = jsonb_set(sections, '{highlights,0}', '"changed"') WHERE id = $1`, [r.data.id]);
    assert.ok(!sealHolds((await viewer.get(`/farm/reports/${r.data.id}`)).data.sections), 'a changed copy does not');
  });
  test('actions are read once the fix-check table exists: their day, not their words', async () => {
    await db.query(FIX_CHECK); await db.query(FIX_CHECK);
    await db.query(`INSERT INTO farm.fix_check_action (tenant_id, farm_id, zone_id, acted_on, what) VALUES ($1,$2,$3,'2025-05-02','Sprayed for SECRET NOTE'), ($1,$2,$3,'2025-06-02','Gone')`, [owner.tenant, farm, zone]);
    await db.query(`UPDATE farm.fix_check_action SET removed_at = now() WHERE what = 'Gone'`);
    await db.query(`INSERT INTO farm.fix_check_action (tenant_id, farm_id, zone_id, acted_on, what) VALUES ($1,$2,$3,'2026-01-02','East work')`, [owner.tenant, farm, other]);
    const b = (await make()).data.sections;
    assert.deepEqual(b.seasons.find((s) => s.year === 2025).actions, [{ date: '2025-05-02', how: 'hand' }]);
    assert.deepEqual(b.seasons.find((s) => s.year === 2026).actions, []);
    assert.ok(!JSON.stringify(b).includes('SECRET NOTE'));
    assert.ok(b.missing.some((m) => /^Actions taken: only their dates/.test(m)));
  });
  test('green-cover evidence comes from stored green-cover reports that name this field', async () => {
    const rep = (season, made, verdict) => verification(season, made, [coverField('Center Pivot A', verdict), { name: 'East', verdict: 'no_green_cover', looked: true }]);
    await rep(2025, '2026-05-01T00:00:00Z', 'green_cover'); await rep(2025, '2026-02-01T00:00:00Z', 'not_enough');
    const b = (await make()).data.sections;
    assert.deepEqual(b.green_cover.map((c) => [c.season, c.verdict, c.says, c.made]), [[2025, 'green_cover', 'It says green_cover.', '2026-05-01T00:00:00.000Z']]);
    assert.match(b.green_cover[0].caveat, /^It shows that the field was green/);
    assert.ok(b.sources.some((s) => /^Green-cover evidence: Report\.Farm green-cover reports/.test(s)));
  });
  test('green cover not seen is printed with its own caveat, never "the field was green"', async () => {
    await verification(2025, '2026-05-01T00:00:00Z', [coverField('Center Pivot A', 'no_green_cover', 'No green cover seen on 5 clear passes.')]);
    await verification(2024, '2025-05-01T00:00:00Z', [coverField('Center Pivot A', 'not_enough', 'Not enough clear passes to say.')]);
    const c = (await make()).data.sections.green_cover;
    assert.deepEqual(c.map((x) => [x.season, x.verdict, x.caveat]), [
      [2024, 'not_enough', 'Too few clear passes to say either way.'],
      [2025, 'no_green_cover', 'None seen does not mean nothing was sown: thin or young growth can stay under the line.'],
    ]);
    assert.ok(!JSON.stringify(c).includes('the field was green'));
  });
  test('green cover is never matched by a name another field shares, or by a report older than the field', async () => {
    await verification(2025, '2026-05-01T00:00:00Z', [coverField('Center Pivot A', 'green_cover', 'TWIN SAYS green.'), coverField('Center Pivot A', 'no_green_cover', 'MINE SAYS none.')]);
    let b = (await make()).data.sections;
    assert.deepEqual(b.green_cover, [], 'a report naming two fields so is not used');
    assert.ok(b.missing.includes('Green-cover evidence: a green-cover report names two fields this way, so it cannot be matched to this one.'), b.missing.join('\n'));
    await db.query('DELETE FROM farm.report');
    await verification(2025, '2026-05-01T00:00:00Z', [coverField('Center Pivot A', 'green_cover', 'TWIN SAYS green.')]);
    const [{ id: twin }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1,$2,'Center Pivot A','field', ST_GeomFromGeoJSON($3)::geography) RETURNING id`,
      [owner.tenant, farm, JSON.stringify(square(-93.7, 42.1))]);
    try {
      for (const z of [zone, twin]) {
        await reading(z, '2026-06-21T17:00:00Z', 0.7);
        b = (await make({ input: { zone_id: z } })).data.sections;
        assert.deepEqual(b.green_cover, [], 'neither field gets the other\'s evidence');
        assert.ok(b.missing.includes('Green-cover evidence: another field on this farm has the same name, so green-cover reports cannot be matched to this one.'));
        assert.ok(!JSON.stringify(b).includes('TWIN SAYS'));
      }
      // The twin was added just now: once it is the only one with the name, the older report still is not its own.
      await db.query('UPDATE farm.zone SET name = $1 WHERE id = $2', ['Center Pivot A (old)', zone]);
      b = (await make({ input: { zone_id: twin } })).data.sections;
      assert.deepEqual(b.green_cover, []);
      assert.ok(b.missing.includes('Green-cover evidence: reports made before this field was added are not used, since they were about an earlier field with the same name.'), b.missing.join('\n'));
    } finally {
      await db.query('DELETE FROM farm.observation WHERE zone_id = $1', [twin]);
      await db.query('DELETE FROM farm.zone WHERE id = $1', [twin]);
      await db.query('UPDATE farm.zone SET name = $1 WHERE id = $2', ['Center Pivot A', zone]);
    }
  });
  test('a sharp drop on the newest, recent pass is held back, waiting; not counted as the season', async () => {
    await reading(zone, new Date(Date.now() - 3 * 86_400_000).toISOString(), 0.2);
    const s = (await make()).data.sections.seasons.at(-1).greenness;
    assert.deepEqual([s.waiting, s.unconfirmed, s.note], [1, 0, '1 sharp drop held back, waiting for a second clear pass.']);
  });
  test('old drops after harvest are said to be not counted, not waiting', async () => {
    await reading(zone, '2024-10-01T17:00:00Z', 0.3); await reading(zone, '2024-11-15T17:00:00Z', 0.28);
    const s = (await make()).data.sections.seasons.find((x) => x.year === 2024).greenness;
    assert.deepEqual([s.clear, s.peak, s.waiting, s.unconfirmed], [2, 0.82, 0, 2]);
    assert.equal(s.note, '2 sharp drops not counted: no clear pass came soon enough after to confirm them.');
  });
  test('the period asked for cannot date it: a future or back-dated end still gives a passport as of now', async () => {
    for (const period of [{ start: '2099-05-01T00:00:00Z', end: '2099-06-01T00:00:00Z' }, { start: '2024-12-01T00:00:00Z', end: '2025-01-01T00:00:00Z' }, { end: '9999-12-31T00:00:00Z' }]) {
      const r = await make({ period }); assert.equal(r.status, 201, r.text);
      const b = r.data.sections;
      assert.ok(Math.abs(Date.parse(b.as_of) - Date.now()) < 60_000, `${JSON.stringify(period)} gave ${b.as_of}`);
      assert.equal(b.seasons.at(-1).year, nowYear);
      assert.ok(Date.parse(b.field.since) <= Date.parse(b.as_of));
      assert.ok(b.seasons.some((s) => s.year === 2026 && s.greenness?.clear === 1), 'readings after a back-dated end are still in');
    }
  });
  test('no ids, people or notes inside, since outsiders may read it', async () => {
    await db.query(`UPDATE farm.zone SET intent = '{"note":"SECRET NOTE"}' WHERE id = $1`, [zone]);
    const text = JSON.stringify((await make()).data.sections);
    for (const no of [farm, zone, other, owner.tenant, owner.id, 'SECRET NOTE', '@demo-buyer']) assert.ok(!text.includes(no), no);
  });
  test('it never changes afterwards', async () => {
    const r = (await make()).data; await reading(zone, '2026-08-01T17:00:00Z', 0.9);
    assert.deepEqual((await viewer.get(`/farm/reports/${r.id}`)).data.sections, r.sections);
  });
  test('making it twice says the same thing, under a new number, and changes nothing else', async () => {
    const before = await all('SELECT id, value, acquired_at FROM farm.observation ORDER BY id');
    const [a, b] = [(await make()).data.sections, (await make()).data.sections];
    assert.ok(Math.abs(Date.parse(a.as_of) - Date.now()) < 60_000, 'up to the moment it is made');
    assert.equal(a.as_of, a.seal.made_at);
    const strip = (x) => ({ ...x, as_of: undefined, seal: undefined });
    assert.deepEqual(strip(a), strip(b)); assert.notEqual(a.seal.number, b.seal.number);
    assert.equal(await stored(), 2);
    assert.deepEqual(await all('SELECT id, value, acquired_at FROM farm.observation ORDER BY id'), before);
    assert.equal((await all('SELECT 1 FROM farm.alert')).length, 3);
  });
  test('the zones to choose from', async () => {
    const r = await owner.get(`/farm/farms/${farm}/report-passport/zones`);
    assert.equal(r.status, 200, r.text); assert.deepEqual(r.data.map((z) => z.name), ['Center Pivot A', 'East']);
    assert.deepEqual(Object.keys(r.data[0]).sort(), ['acres', 'id', 'name']);
  });
});

describe('nothing to say, and paying', () => {
  test('nothing held beyond the outline: refused, not stored and not charged', async () => {
    await db.query(`UPDATE platform.capability SET credits = 40, unit = 'each' WHERE id = 'report.passport'`);
    for (const t of ['farm.observation', 'farm.alert', 'farm.land_profile']) await db.query(`DELETE FROM ${t}`);
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']); assert.equal(await stored(), 0); assert.deepEqual(await held(), { status: 'settled', used: 0 });
    await reading(zone, '2026-06-20T17:00:00Z', 0.74);
    const one = await make(); assert.equal(one.status, 201, one.text); assert.deepEqual(await held(), { status: 'settled', used: 40 });
  });
  test('what the customer does not have is not put in, also when staff make it', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = ANY($1)`, [['change-alerts', 'land-profile']]);
    const b = (await make({}, admin)).data.sections;
    assert.equal(b.land.soil, null); assert.ok(b.seasons.every((s) => !s.alerts.length));
    assert.ok(b.missing.includes('Crop alerts: not part of this account\'s plan, so not included.'));
    assert.ok(b.missing.includes('Soil, slope and crop history: not part of this account\'s plan, so not included.'));
  });
});

describe('who may make it', () => {
  test('another customer gets 404 for the farm, the zone, the zone list and the report', async () => {
    const mine = (await make()).data.id;
    assert.equal((await make({}, rival)).status, 404);
    const [{ id: theirFarm }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name, timezone, status) VALUES ($1, 'Their farm', 'America/Chicago', 'active') RETURNING id`, [rival.tenant]);
    assert.equal((await rival.post('/farm/reports/generate', { farm_id: theirFarm, type: 'passport', input: { zone_id: zone } })).status, 404, 'my zone under their farm');
    assert.equal((await rival.get(`/farm/farms/${farm}/report-passport/zones`)).status, 404);
    assert.equal((await rival.get(`/farm/reports/${mine}`)).status, 404);
    assert.equal((await rival.post(`/farm/reports/${mine}/share`, {})).status, 404);
    assert.equal(await stored(), 1);
  });
  test('a viewer can read it and cannot make or share it; a manager can make it', async () => {
    const mine = await make({}, manager); assert.equal(mine.status, 201, mine.text);
    assert.equal((await viewer.get(`/farm/reports/${mine.data.id}`)).status, 200);
    assert.equal((await make({}, viewer)).status, 403);
    assert.equal((await viewer.get(`/farm/farms/${farm}/report-passport/zones`)).status, 403);
    assert.equal((await viewer.post(`/farm/reports/${mine.data.id}/share`, {})).status, 403);
    assert.equal(await stored(), 1);
  });
  test('switched off: refused, and nothing is read, stored or charged', async () => {
    await state('planned');
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [403, 'feature_not_available']); assert.equal(await stored(), 0); assert.equal(await held(), null);
    assert.equal((await owner.get(`/farm/farms/${farm}/report-passport/zones`)).status, 403);
    await state('on'); await state('planned', ['crop-health']);
    assert.equal((await make()).status, 403, 'and when what it is built on is off');
  });
  test('paused: no new ones, and the ones already made stay readable', async () => {
    const mine = (await make()).data;
    await state('paused');
    assert.equal((await make()).status, 403); assert.equal(await stored(), 1);
    assert.deepEqual((await viewer.get(`/farm/reports/${mine.id}`)).data.sections, mine.sections);
    assert.deepEqual((await viewer.get(`/farm/reports?farm_id=${farm}`)).data.map((x) => x.kind), ['passport']);
  });
  test('not in the plan: refused', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'report.passport'`);
    const r = await make(); assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']); assert.equal(await stored(), 0);
  });
  test('bad input is refused or not found, and nothing is stored', async () => {
    for (const [body, want] of [
      [{ farm_id: undefined }, 400], [{ farm_id: 'not-an-id' }, 400], [{ type: 'Passport' }, 400],
      [{ input: null }, 404], [{ input: {} }, 404], [{ input: { zone_id: 'x' } }, 404], [{ input: { zone_id: 7 } }, 404], [{ input: { zone_id: ['a'] } }, 404],
      [{ input: { zone_id: '00000000-0000-4000-8000-000000000000' } }, 404],
      [{ farm_id: '00000000-0000-4000-8000-000000000000' }, 404],
    ]) { const r = await make(body); assert.equal(r.status, want, `${JSON.stringify(body)} ${r.text}`); }
    assert.equal((await owner.get('/farm/farms/not-a-farm/report-passport/zones')).status, 404);
    assert.equal(await stored(), 0);
  });
});

test('someone with a link reads the same passport without an account, and its seal holds', async () => {
  const mine = (await make()).data;
  const s = await owner.post(`/farm/reports/${mine.id}/share`, {}); assert.equal(s.status, 201, s.text);
  const open = await raw('POST', '/shared/report', { pass, body: { token: s.data.token } });
  assert.equal(open.status, 200, open.text); assert.deepEqual(open.data.sections, mine.sections); assert.ok(sealHolds(open.data.sections));
});
