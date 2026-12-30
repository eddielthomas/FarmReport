// The season growth curve through the API: what is in it, the crop-tab panel, who may see
// and make it, and that it reaches people on a schedule and by link.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');
const { yearsBefore } = await import('../../api/v1/farm/features/report-growth/curve.mjs');
const MIGRATION = readFileSync(new URL('../../api/v1/db/sql/515_feat_report-growth.sql', import.meta.url), 'utf8');

const CAP = 'report.growth';
const NEEDS = ['reports', 'scan.optical', 'crop-health', CAP, 'scan.land', 'land-profile'];
const DAY = 86_400_000;
let owner; let manager; let viewer; let admin; let rival; let farm; let pass; let shipped;
const zone = {};   // name → id. 'Center Pivot A' comes with the demo farm.
const state = (s, ids = [CAP]) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const NOW = Date.now() - 2 * DAY;   // this season's newest pass: two days ago, at a fixed moment
const YEAR = new Date(NOW).getUTCFullYear();
// One season k years back: three passes near the same date, reading `v` on the date itself.
const earlier = (k, v) => { const t = yearsBefore(NOW, k); return [[t - 20 * DAY, v - 0.1], [t - 5 * DAY, v], [t + 5 * DAY, v]]; };

// readings({ zone: [[ms, value], …] }) replaces every reading there is.
const readings = async (by) => {
  await db.query('DELETE FROM farm.observation');
  for (const [name, points] of Object.entries(by)) for (const [ms, v] of points) {
    await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
      VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [owner.tenant, farm, zone[name], `${name}:${ms}`, v, new Date(ms).toISOString()]);
  }
};
// Crop history for one zone, kept as the land profile keeps it for the zone's current outline.
const cropsFor = (name, years) => db.query(
  `INSERT INTO farm.land_profile (outline_id, tenant_id, farm_id, shape, crops)
   SELECT z.id, z.tenant_id, z.farm_id, md5(ST_AsBinary(ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(z.geom::geometry, 0.00001)), 3)))), $2::jsonb
     FROM farm.zone z WHERE z.id = $1
   ON CONFLICT (outline_id) DO UPDATE SET shape = EXCLUDED.shape, crops = EXCLUDED.crops`,
  [zone[name], JSON.stringify({ data: { years: years.map(([year, crop]) => ({ year, cover: [{ name: crop, share: 0.9 }] })) } })]);

const week = () => ({ start: new Date(Date.now() - 7 * DAY).toISOString(), end: new Date().toISOString() });
const make = (body = {}, who = owner) => who.post('/farm/reports/generate', { farm_id: farm, type: 'growth', period: week(), ...body });
const panel = (who = owner, id = farm) => who.get(`/farm/farms/${id}/report-growth`);
const stored = async () => (await all('SELECT count(*)::int AS n FROM farm.report'))[0].n;
const held = async () => (await all(`SELECT status, used FROM billing.credit_hold WHERE capability_id = $1 ORDER BY created_at DESC LIMIT 1`, [CAP]))[0] ?? null;

// Center Pivot A: two earlier seasons (0.6 and 0.7 on this date) and this one at 0.85.
// Young: only this season. Bare: never read.
const THREE = () => ({
  'Center Pivot A': [...earlier(2, 0.6), ...earlier(1, 0.7), [NOW - 10 * DAY, 0.8], [NOW, 0.85]],
  Young: [[NOW - 9 * DAY, 0.5], [NOW, 0.55]],
  Bare: [],
});

before(async () => {
  await start(); pass = await passToken();
  [shipped] = await all('SELECT built, state, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
  [owner, manager, viewer, admin, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: zone['Center Pivot A'] }] = await all(`SELECT id FROM farm.zone WHERE farm_id = $1 AND name = 'Center Pivot A'`, [farm]);
  for (const [i, name] of ['Young', 'Bare'].entries()) {
    [{ id: zone[name] }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom, created_at) VALUES ($1,$2,$3,'field', ST_GeomFromGeoJSON($4)::geography, now() + $5 * interval '1 second') RETURNING id`,
      [owner.tenant, farm, name, JSON.stringify(square(-93.6 + i * 0.01, 42)), i + 1]);
  }
});
after(stop);
beforeEach(async () => {
  // In this test database only: switched on, and in every plan.
  await state('on', NEEDS);
  for (const id of NEEDS) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  for (const t of ['farm.report_schedule', 'farm.report', 'billing.credit_hold', 'farm.land_profile']) await db.query(`DELETE FROM ${t}`);
  await db.query(`DELETE FROM email.outbox WHERE kind = 'farm_report'`);
  await readings(THREE());
  await cropsFor('Center Pivot A', [[YEAR, 'Corn'], [YEAR - 1, 'Corn'], [YEAR - 2, 'Soybeans']]);
});

test('the migration ships it built, with its limits said, and switched off; running it again changes nothing', async () => {
  assert.deepEqual([shipped.built, shipped.state], [true, 'planned']);
  assert.match(shipped.summary, /above, within or below/); assert.match(shipped.limits_text, /own past/); assert.match(shipped.limits_text, /never why/);
  assert.match(shipped.limits_text, /History starts when a field is first watched/);
  const row = async () => (await all(`SELECT c.built, c.summary, c.limits_text, c.depends_on, c.credits, (SELECT count(*)::int FROM platform.capability_check k WHERE k.capability_id = c.id) AS checks
    FROM platform.capability c WHERE c.id = $1`, [CAP]))[0];
  const first = await row(); await db.query(MIGRATION); await db.query(MIGRATION);
  assert.deepEqual(await row(), first);
  assert.equal((await all('SELECT state FROM platform.capability WHERE id = $1', [CAP]))[0].state, 'on', 'it leaves the switch alone');
  // A database that ran the earlier, shorter wording gets the new one; wording edited by hand is left alone.
  const OLD = 'Compares each field only with its own past, which may itself have had good or bad years. Needs at least two earlier seasons with enough clear satellite passes near the same date; until then it says there is not enough history yet. A different crop in an earlier year makes that season a weaker comparison, and such seasons are named when the crop is known. It shows how greenness compares, never why.';
  await db.query('UPDATE platform.capability SET limits_text = $2 WHERE id = $1', [CAP, OLD]); await db.query(MIGRATION);
  assert.equal((await row()).limits_text, first.limits_text);
  await db.query(`UPDATE platform.capability SET limits_text = 'Edited by hand.' WHERE id = $1`, [CAP]); await db.query(MIGRATION);
  assert.equal((await row()).limits_text, 'Edited by hand.');
  await db.query('UPDATE platform.capability SET limits_text = $2 WHERE id = $1', [CAP, first.limits_text]);
});

describe('what is in it', () => {
  test('each zone against its own earlier seasons: the band, where it sits and by how much', async () => {
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([r.data.title, b.version, b.kind, b.farm.name, r.data.farm_id], ['Season growth curve: Demo Corn Farm', 2, 'growth', 'Demo Corn Farm', farm]);
    const [a, young, bare] = b.zones;
    assert.deepEqual(b.zones.map((z) => z.name), ['Center Pivot A', 'Young', 'Bare']);
    assert.deepEqual([a.now.value, a.band, a.position, a.by, a.enough, a.held, a.counted], [0.85, { low: 0.6, high: 0.7 }, 'above', 0.15, true, 2, 2]);
    assert.deepEqual(a.seasons.map((s) => [s.year, s.value, s.passes, s.counted]), [[YEAR - 1, 0.7, 3, true], [YEAR - 2, 0.6, 3, true]]);
    assert.match(a.headline, /^On \w+ \d+ greenness was 0\.85, above the range of this field's 2 earlier seasons on the same date \(\d{4} and \d{4}: 0\.60 to 0\.70\), by 0\.15\.$/);
    assert.ok(a.curve.length > 20 && a.curve.some((p) => p.low === 0.6 && p.high === 0.7)); assert.deepEqual(a.series.map((s) => s.value), [0.8, 0.85]);
    assert.ok(b.highlights.includes('Against their own earlier seasons on the same date: 1 zone above the range.'), b.highlights.join('\n'));
    assert.equal(r.data.summary, b.highlights.join(' '));
    assert.ok(b.method.some((m) => /own past, which may itself have had good or bad years/.test(m)));
    assert.ok(b.sources.some((s) => /Sentinel-2/.test(s) && /Contains modified Copernicus Sentinel data/.test(s)));
    assert.ok(b.sources.some((s) => /Cropland Data Layer/.test(s)));
    // Not enough history, said with how many seasons we hold; missing stays missing.
    assert.deepEqual([young.enough, young.held, young.band, young.position, young.by], [false, 0, null, null, null]);
    assert.match(young.headline, /^Not enough history yet: we hold no earlier season/);
    assert.deepEqual([bare.now, bare.band, bare.position, bare.seasons], [null, null, null, []]);
    assert.ok(b.highlights.includes('Not enough history yet to compare: Young.'));
    assert.ok(b.highlights.includes('No recent clear satellite pass: Bare.'));
  });
  test('an earlier season with a different crop is marked, from the crop map', async () => {
    const a = (await make()).data.sections.zones[0];
    assert.deepEqual(a.crop, { name: 'Corn', from: 'map' });
    assert.deepEqual(a.seasons.map((s) => [s.crop, s.differs]), [['Corn', false], ['Soybeans', true]]);
    assert.ok(a.notes.includes(`In ${YEAR - 2} the crop map shows soybeans, not corn as this year, so that season is a weaker comparison.`), a.notes.join('\n'));
  });
  test("this year not on the crop map yet: the farm's single listed crop is never taken as this zone's crop", async () => {
    // A corn and soybean rotation: the farm lists corn, the map has corn last year and soybeans the year before.
    const [{ crops: was }] = await all('SELECT crops FROM farm.farm_profile WHERE id = $1', [farm]);
    await db.query(`UPDATE farm.farm_profile SET crops = ARRAY['Corn'] WHERE id = $1`, [farm]);
    try {
      await cropsFor('Center Pivot A', [[YEAR - 1, 'Corn'], [YEAR - 2, 'Soybeans']]);
      const a = (await make()).data.sections.zones[0];
      assert.deepEqual([a.crop, a.listed], [null, 'Corn']);
      assert.deepEqual(a.seasons.map((s) => [s.crop, s.differs]), [['Corn', null], ['Soybeans', null]]);
      assert.ok(a.notes.some((x) => /^This year's crop is not on the crop map yet/.test(x)), a.notes.join('\n'));
      assert.ok(a.notes.includes(`Your farm's details list corn. If this zone grows corn this year, ${YEAR - 2} (soybeans) is a weaker comparison.`), a.notes.join('\n'));
      assert.ok(!a.notes.some((x) => /as this year/.test(x)), 'never stated as fact');
    } finally {
      await db.query('UPDATE farm.farm_profile SET crops = $2 WHERE id = $1', [farm, was]);
    }
  });
  test('why a zone has no crop history is said as it is', async () => {
    // Young has a reading and no land profile row at all: that one is "not looked up yet".
    for (const [crops, want] of [
      [{ none: 'no_map' }, /^The crop map does not cover some zones/],
      [{ failed: true }, /^The crop map could not be read for some zones\. It will be tried again/],
    ]) {
      await db.query('UPDATE farm.land_profile SET crops = $2::jsonb WHERE outline_id = $1', [zone['Center Pivot A'], JSON.stringify(crops)]);
      const b = (await make()).data.sections;
      assert.ok(b.missing.some((m) => want.test(m)), b.missing.join('\n'));
      assert.deepEqual(b.zones[0].seasons.map((s) => s.crop), [null, null]);
    }
    await readings({ 'Center Pivot A': THREE()['Center Pivot A'] });   // only the zone the map does not cover
    const b = (await make()).data.sections;
    assert.ok(b.missing.some((m) => /^The crop map could not be read/.test(m)));
    assert.ok(!b.missing.some((m) => /looked up/.test(m)), 'it was looked up: ' + b.missing.join('\n'));
  });
  test('crop history the customer does not have is not used, and that is said', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'land-profile'`);
    const b = (await make()).data.sections;
    assert.deepEqual(b.zones[0].seasons.map((s) => [s.crop, s.differs]), [[null, null], [null, null]]);
    assert.equal(b.zones[0].crop, null, 'the demo farm lists two crops, so this year is unknown');
    assert.ok(b.missing.some((m) => /Crop history is not part of this account/.test(m)));
    assert.ok(!b.sources.some((s) => /Cropland/.test(s)));
  });
  test("other customers' readings are never borrowed", async () => {
    const [{ id: theirFarm }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name, timezone, status) VALUES ($1, 'Their farm', 'America/Chicago', 'active') RETURNING id`, [rival.tenant]);
    const [{ id: theirZone }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1,$2,'Theirs','field', ST_GeomFromGeoJSON($3)::geography) RETURNING id`,
      [rival.tenant, theirFarm, JSON.stringify(square(-93.7, 42))]);
    for (const [ms, v] of [...earlier(1, 0.4), ...earlier(2, 0.4), ...earlier(3, 0.4)]) {
      await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
        VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [rival.tenant, theirFarm, theirZone, `theirs:${ms}`, v, new Date(ms).toISOString()]);
    }
    const b = (await make()).data.sections;
    assert.deepEqual(b.zones.map((z) => z.name), ['Center Pivot A', 'Young', 'Bare']);
    assert.deepEqual([b.zones[1].held, b.zones[1].enough], [0, false]);
    await db.query('DELETE FROM farm.observation WHERE farm_id = $1', [theirFarm]);
    await db.query('DELETE FROM farm.zone WHERE farm_id = $1', [theirFarm]);
    await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [theirFarm]);
  });
  test("another farm of the same customer is never borrowed from either", async () => {
    const [{ id: other }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name, timezone, status) VALUES ($1, 'Second farm', 'America/Chicago', 'active') RETURNING id`, [owner.tenant]);
    const [{ id: otherZone }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1,$2,'Long history','field', ST_GeomFromGeoJSON($3)::geography) RETURNING id`,
      [owner.tenant, other, JSON.stringify(square(-93.8, 42))]);
    try {
      for (const [ms, v] of [...earlier(1, 0.4), ...earlier(2, 0.4), ...earlier(3, 0.4), ...earlier(4, 0.4)]) {
        await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
          VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [owner.tenant, other, otherZone, `long:${ms}`, v, new Date(ms).toISOString()]);
      }
      const b = (await make()).data.sections;
      assert.deepEqual(b.zones.map((z) => z.name), ['Center Pivot A', 'Young', 'Bare']);
      assert.deepEqual([b.zones[1].held, b.zones[1].enough], [0, false], 'Young stays without history');
      assert.deepEqual([b.zones[0].held, b.zones[0].band], [2, { low: 0.6, high: 0.7 }], 'Center Pivot A keeps only its own seasons');
      const p = (await panel()).data;
      assert.deepEqual(p.zones.map((z) => [z.name, z.held]), [['Center Pivot A', 2], ['Young', 0], ['Bare', 0]]);
    } finally {
      await db.query('DELETE FROM farm.observation WHERE farm_id = $1', [other]);
      await db.query('DELETE FROM farm.zone WHERE farm_id = $1', [other]);
      await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [other]);
    }
  });
  test('no ids, people or notes inside, since outsiders may read it', async () => {
    await db.query(`UPDATE farm.zone SET intent = '{"note":"SECRET NOTE"}' WHERE id = $1`, [zone.Young]);
    const text = JSON.stringify((await make()).data.sections);
    for (const no of [farm, ...Object.values(zone), owner.tenant, owner.id, 'SECRET NOTE', '@demo-buyer']) assert.ok(!text.includes(no), no);
  });
  test('it never changes afterwards', async () => {
    const r = (await make()).data; await readings({ 'Center Pivot A': [[NOW, 0.1]] });
    assert.deepEqual((await viewer.get(`/farm/reports/${r.id}`)).data.sections, r.sections);
  });
  test('making it twice says the same thing and changes nothing else', async () => {
    const period = week(); const before = await all('SELECT id, value, acquired_at FROM farm.observation ORDER BY id');
    const [a, b] = [await make({ period }), await make({ period })];
    assert.deepEqual(a.data.sections, b.data.sections); assert.equal(await stored(), 2);
    assert.deepEqual(await all('SELECT id, value, acquired_at FROM farm.observation ORDER BY id'), before);
    assert.equal((await all('SELECT 1 FROM farm.alert')).length, 0);
  });
  test('with no readings at all it is refused, not stored and not charged', async () => {
    await db.query('DELETE FROM farm.observation');
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']); assert.equal(await stored(), 0);
    const h = await held(); assert.ok(h === null || h.used === 0);
  });
  test('crop health the customer does not have is not put in, also when staff make it', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'crop-health'`);
    const r = await make({}, admin);
    assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']); assert.equal(await stored(), 0);
  });
});

describe('the crop-tab panel', () => {
  test('the same comparison as of now, for everyone in the account', async () => {
    const r = await panel(viewer); assert.equal(r.status, 200, r.text);
    const rep = (await make()).data.sections;
    assert.deepEqual(r.data.zones.map((z) => [z.name, z.position, z.by, z.band, z.headline]), rep.zones.map((z) => [z.name, z.position, z.by, z.band, z.headline]));
    assert.deepEqual(r.data.missing, rep.missing);
  });
  test('nothing read: an empty list, not made-up numbers', async () => {
    await db.query('DELETE FROM farm.observation');
    const r = await panel(); assert.equal(r.status, 200, r.text); assert.deepEqual(r.data.zones, []);
  });
  test('without crop health on the account it says why, instead of "no readings yet"', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'crop-health'`);
    const r = await panel(); assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.zones, []);
    assert.deepEqual(r.data.missing, ['Crop health is not available on your account, so there are no greenness readings to compare.']);
  });
  test('with crop health and no readings, nothing is said to be missing', async () => {
    await db.query('DELETE FROM farm.observation');
    assert.deepEqual((await panel()).data.missing, []);
  });
  test('reading it writes nothing', async () => {
    await panel(); assert.equal(await stored(), 0); assert.equal(await held(), null);
  });
});

describe('who may see and make it', () => {
  test('another customer gets 404 for the panel, the farm and the report', async () => {
    const mine = (await make()).data.id;
    assert.equal((await panel(rival)).status, 404);
    assert.equal((await make({}, rival)).status, 404);
    assert.equal((await rival.get(`/farm/reports/${mine}`)).status, 404);
    assert.equal((await rival.post('/farm/reports/schedule', { farm_id: farm, report_type: 'growth', cadence: 'weekly' })).status, 404);
    assert.equal((await rival.post(`/farm/reports/${mine}/share`, {})).status, 404);
    assert.equal(await stored(), 1);
  });
  test('a viewer can read it and cannot make, schedule or share it; a manager can make it', async () => {
    const mine = await make({}, manager); assert.equal(mine.status, 201, mine.text);
    assert.equal((await viewer.get(`/farm/reports/${mine.data.id}`)).status, 200);
    assert.equal((await make({}, viewer)).status, 403);
    assert.equal((await viewer.post('/farm/reports/schedule', { farm_id: farm, report_type: 'growth', cadence: 'weekly' })).status, 403);
    assert.equal((await viewer.post(`/farm/reports/${mine.data.id}/share`, {})).status, 403);
    assert.equal(await stored(), 1); assert.equal((await all('SELECT 1 FROM farm.report_schedule')).length, 0);
  });
  test('switched off: refused, and nothing is stored or charged', async () => {
    await state('planned');
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [403, 'feature_not_available']); assert.equal(await stored(), 0); assert.equal(await held(), null);
    assert.equal((await panel()).status, 403);
    assert.equal((await owner.post('/farm/reports/schedule', { farm_id: farm, report_type: 'growth', cadence: 'weekly' })).status, 403);
    await state('on'); await state('planned', ['crop-health']);
    assert.equal((await make()).status, 403, 'and when what it is built on is off');
  });
  test('paused: no new ones; the panel and the ones already made stay readable', async () => {
    const mine = (await make()).data;
    await state('paused');
    assert.equal((await make()).status, 403); assert.equal(await stored(), 1);
    assert.equal((await panel(viewer)).status, 200);
    assert.deepEqual((await viewer.get(`/farm/reports/${mine.id}`)).data.sections, mine.sections);
  });
  test('not in the plan: refused', async () => {
    await db.query('DELETE FROM platform.plan_capability WHERE capability_id = $1', [CAP]);
    const r = await make(); assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']); assert.equal(await stored(), 0);
    assert.equal((await panel()).status, 402);
  });
  test('bad input is refused', async () => {
    for (const [body, want] of [
      [{ farm_id: undefined }, 400], [{ farm_id: 'not-an-id' }, 400], [{ farm_id: 7 }, 400],
      [{ farm_id: '00000000-0000-4000-8000-000000000000' }, 404],
      [{ type: 'Growth' }, 400], [{ type: 'growth ' }, 400],
      [{ period: { start: new Date().toISOString(), end: new Date(Date.now() - 5 * DAY).toISOString() } }, 400],
    ]) { const r = await make(body); assert.equal(r.status, want, `${JSON.stringify(body)} ${r.text}`); }
    assert.equal(await stored(), 0);
    assert.ok([400, 404].includes((await panel(owner, 'not-an-id')).status));
    assert.equal((await panel(owner, '00000000-0000-4000-8000-000000000000')).status, 404);
  });
});

describe('on a schedule and by link', () => {
  test('every week it is made and emailed once', async () => {
    const r = await owner.post('/farm/reports/schedule', { farm_id: farm, report_type: 'growth', cadence: 'weekly', recipients: ['owner@demo-buyer.demo'] });
    assert.equal(r.status, 201, r.text);
    assert.equal(await runDueSchedules(), 1); assert.equal(await runDueSchedules(), 0);
    const [rep] = await all('SELECT * FROM farm.report'); assert.equal(rep.sections.kind, 'growth');
    const sent = await all(`SELECT recipient_email, payload FROM email.outbox WHERE kind = 'farm_report'`);
    assert.deepEqual(sent.map((e) => e.recipient_email), ['owner@demo-buyer.demo']);
    assert.match(sent[0].payload.vars.title, /^Season growth curve: /);
  });
  test('someone with a link reads the same report without an account', async () => {
    const mine = (await make()).data;
    const s = await owner.post(`/farm/reports/${mine.id}/share`, {}); assert.equal(s.status, 201, s.text);
    const open = await raw('POST', '/shared/report', { pass, body: { token: s.data.token } });
    assert.equal(open.status, 200, open.text); assert.deepEqual(open.data.sections, mine.sections);
  });
});
