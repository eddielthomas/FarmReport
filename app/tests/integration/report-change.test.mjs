// The vegetation change report through the API: what is in it, who may make it, what it
// costs, and that it reaches people on a schedule and by link.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');
const MIGRATION = readFileSync(new URL('../../api/v1/db/sql/460_feat_report-change.sql', import.meta.url), 'utf8');

const NEEDS = ['reports', 'scan.optical', 'crop-health', 'report.change'];
let owner; let manager; let viewer; let admin; let rival; let farm; let pass; let shipped;
const zone = {};   // name → id. 'Center Pivot A' comes with the demo farm.
const state = (s, ids = ['report.change']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const ago = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
// readings({ 'Center Pivot A': [[days ago, value], …], … }) replaces every reading there is.
const readings = async (by) => {
  await db.query('DELETE FROM farm.observation');
  for (const [name, points] of Object.entries(by)) for (const [n, v] of points) {
    await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
      VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [owner.tenant, farm, zone[name], `${name}:${n}`, v, ago(n)]);
  }
};
const week = () => ({ start: ago(7), end: ago(0) });
const make = (body = {}, who = owner) => who.post('/farm/reports/generate', { farm_id: farm, type: 'change', period: week(), ...body });
const held = async () => (await all(`SELECT status, used FROM billing.credit_hold WHERE capability_id = 'report.change' ORDER BY created_at DESC LIMIT 1`))[0] ?? null;
const stored = async () => (await all('SELECT count(*)::int AS n FROM farm.report'))[0].n;

// Five zones: one fell and two passes agree, one rose on a single pass, one is steady,
// one was last seen before the period, one was never read.
const FIVE = {
  'Center Pivot A': [[31, 0.8], [8, 0.78], [4, 0.7], [1, 0.62]],
  Rose: [[8, 0.4], [1, 0.52]],
  Quiet: [[30, 0.6], [9, 0.61], [2, 0.6]],
  Cloudy: [[20, 0.66]],
  Bare: [],
};

before(async () => {
  await start(); pass = await passToken();
  [shipped] = await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'report.change'`);
  [owner, manager, viewer, admin, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: zone['Center Pivot A'] }] = await all(`SELECT id FROM farm.zone WHERE farm_id = $1 AND name = 'Center Pivot A'`, [farm]);
  for (const [i, name] of ['Rose', 'Quiet', 'Cloudy', 'Bare'].entries()) {
    [{ id: zone[name] }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom, created_at) VALUES ($1,$2,$3,'field', ST_GeomFromGeoJSON($4)::geography, now() + $5 * interval '1 second') RETURNING id`,
      [owner.tenant, farm, name, JSON.stringify(square(-93.6 + i * 0.01, 42)), i + 1]);
  }
});
after(stop);
beforeEach(async () => {
  // In this test database only: switched on, and in every plan.
  await state('on', NEEDS);
  for (const id of NEEDS) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  await db.query(`UPDATE platform.capability SET credits = NULL, unit = NULL WHERE id = 'report.change'`);
  for (const t of ['farm.report_schedule', 'farm.report', 'billing.credit_hold']) await db.query(`DELETE FROM ${t}`);
  await db.query(`DELETE FROM email.outbox WHERE kind = 'farm_report'`);
  await readings(FIVE);
});

test('the migration ships it built, with its limits said, and switched off; running it again changes nothing', async () => {
  assert.deepEqual([shipped.built, shipped.state], [true, 'planned']);
  assert.match(shipped.summary, /biggest change first/); assert.match(shipped.limits_text, /never why/);
  const row = async () => (await all(`SELECT c.built, c.summary, c.limits_text, c.depends_on, c.credits, (SELECT count(*)::int FROM platform.capability_check k WHERE k.capability_id = c.id) AS checks
    FROM platform.capability c WHERE c.id = 'report.change'`))[0];
  const first = await row(); await db.query(MIGRATION); await db.query(MIGRATION);
  assert.deepEqual(await row(), first);
  assert.equal((await all(`SELECT state FROM platform.capability WHERE id = 'report.change'`))[0].state, 'on', 'it leaves the switch alone');
});

describe('what is in it', () => {
  test('each zone now, a week before and a month before, the biggest change first', async () => {
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([r.data.title, b.version, b.kind, b.farm.name, r.data.farm_id], ['Vegetation change: Demo Corn Farm', 2, 'change', 'Demo Corn Farm', farm]);
    assert.deepEqual(b.zones.map((z) => [z.name, z.seen]), [['Center Pivot A', true], ['Rose', true], ['Quiet', true], ['Bare', false], ['Cloudy', false]]);
    const [fell, rose, quiet, bare, cloudy] = b.zones;
    assert.deepEqual([fell.latest.value, fell.week.value, fell.week.change, fell.week.backing, fell.month.value, fell.month.change, fell.month.backing], [0.62, 0.78, -0.16, 'two', 0.8, -0.18, 'two']);
    assert.deepEqual([rose.latest.value, rose.week.value, rose.week.change, rose.week.backing, rose.month], [0.52, 0.4, 0.12, 'one', null]);
    assert.deepEqual([quiet.week.change, quiet.week.backing, quiet.month.change, quiet.month.backing], [-0.01, 'steady', 0, 'steady']);
    assert.equal(Math.round((Date.parse(fell.latest.date) - Date.parse(fell.week.date)) / 86_400_000), 7);
    assert.deepEqual(b.zones.map((z) => z.series.length), [4, 2, 3, 0, 1]); assert.ok(fell.acres > 0);
    assert.deepEqual(Object.keys(fell.series[0]).sort(), ['date', 'status', 'value']);
    assert.match(b.highlights[0], /^Center Pivot A: greenness down 0\.16 in about a week, from 0\.78 on \w+ \d+ to 0\.62 on \w+ \d+\. Two clear passes agree\.$/);
    assert.match(b.highlights[1], /^Rose: greenness up 0\.12 in about a week.*One clear pass shows this so far\.$/);
    assert.equal(r.data.summary, b.highlights.join(' '));
    assert.ok(b.sources.some((s) => /Sentinel-2/.test(s) && /not its cause/.test(s) && s.endsWith(`Contains modified Copernicus Sentinel data ${[...new Set([ago(31), ago(1)].map((d) => d.slice(0, 4)))].join(', ')}.`)), b.sources.join()); assert.ok(b.method.some((m) => /cannot say why/.test(m)));
  });
  test('zones with no clear pass in the period are named; what is missing stays missing', async () => {
    const b = (await make()).data.sections; const [, , , bare, cloudy] = b.zones;
    assert.deepEqual([bare.latest, bare.week, bare.month, bare.pending], [null, null, null, null]);
    assert.deepEqual([cloudy.latest.value, cloudy.week, cloudy.month], [0.66, null, null]);
    assert.ok(b.highlights.includes('No clear satellite pass to compare in this period: Bare, Cloudy.'), b.highlights.join('\n'));
    assert.ok(b.missing.some((m) => /^Bare: no clear satellite pass since \w+ \d+, \d{4}\.$/.test(m)), b.missing.join('\n'));
    assert.ok(b.missing.some((m) => /^Cloudy: no clear satellite pass in this period\. The last one was on \w+ \d+\.$/.test(m)));
    assert.ok(b.missing.includes('No clear pass from about a month before, so no change over a month: Rose.'));
    assert.ok(!JSON.stringify(b.zones.slice(3)).includes('"change"'), 'no change is made up for a zone that was not seen');
  });
  test('a sharp drop on the newest pass is held back, and the report says so', async () => {
    await readings({ 'Center Pivot A': [[9, 0.75], [5, 0.74], [1, 0.3]] });
    const b = (await make()).data.sections; const z = b.zones.find((x) => x.name === 'Center Pivot A');
    assert.deepEqual([z.latest.value, z.pending.value, z.week.backing], [0.74, 0.3, 'steady']);
    assert.ok(b.highlights.some((h) => /not counted until a second clear pass agrees: Center Pivot A\./.test(h)));
    assert.ok(!b.highlights.some((h) => /down/.test(h)));
    assert.deepEqual(z.series.map((s) => s.status), ['ok', 'ok', 'unconfirmed'], 'the chart still shows it, hollow');
  });
  test('no ids, people or notes inside, since outsiders may read it', async () => {
    await db.query(`UPDATE farm.zone SET intent = '{"note":"SECRET NOTE"}' WHERE id = $1`, [zone.Rose]);
    const text = JSON.stringify((await make()).data.sections);
    for (const no of [farm, ...Object.values(zone), owner.tenant, owner.id, 'SECRET NOTE', '@demo-buyer']) assert.ok(!text.includes(no), no);
  });
  test('it never changes afterwards', async () => {
    const r = (await make()).data; await readings({ 'Center Pivot A': [[1, 0.9]] });
    assert.deepEqual((await viewer.get(`/farm/reports/${r.id}`)).data.sections, r.sections);
  });
  test('making it twice says the same thing and changes nothing else', async () => {
    const period = week(); const before = await all('SELECT id, value, acquired_at FROM farm.observation ORDER BY id');
    const [a, b] = [await make({ period }), await make({ period })];
    assert.deepEqual(a.data.sections, b.data.sections); assert.equal(await stored(), 2);
    assert.deepEqual(await all('SELECT id, value, acquired_at FROM farm.observation ORDER BY id'), before);
    assert.equal((await all('SELECT 1 FROM farm.alert')).length, 0); assert.equal((await all(`SELECT 1 FROM email.outbox WHERE kind = 'farm_report'`)).length, 0);
  });
});

describe('nothing to say, and paying', () => {
  test('with no readings at all it is refused, not stored and not charged', async () => {
    await db.query(`UPDATE platform.capability SET credits = 40, unit = 'each' WHERE id = 'report.change'`);
    await db.query('DELETE FROM farm.observation');
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']); assert.equal(await stored(), 0); assert.deepEqual(await held(), { status: 'settled', used: 0 });
    await readings({ Cloudy: [[20, 0.66]] });                       // one old reading is something to say: a zone we could not see
    const one = await make(); assert.equal(one.status, 201, one.text); assert.deepEqual(await held(), { status: 'settled', used: 40 });
    assert.deepEqual(one.data.sections.zones.map((z) => z.seen), [false, false, false, false, false]);
  });
  test('crop health the customer does not have is not put in, also when staff make it', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'crop-health'`);
    const r = await make({}, admin);
    assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']); assert.equal(await stored(), 0);
  });
});

describe('who may make it', () => {
  test('another customer gets 404 for the farm and for the report', async () => {
    const mine = (await make()).data.id;
    assert.equal((await make({}, rival)).status, 404);
    assert.equal((await rival.get(`/farm/reports/${mine}`)).status, 404);
    assert.equal((await rival.post('/farm/reports/schedule', { farm_id: farm, report_type: 'change', cadence: 'weekly' })).status, 404);
    assert.equal((await rival.post(`/farm/reports/${mine}/share`, {})).status, 404);
    assert.equal(await stored(), 1);
  });
  test('a viewer can read it and cannot make, schedule or share it; a manager can make it', async () => {
    const mine = (await make({}, manager)); assert.equal(mine.status, 201, mine.text);
    assert.equal((await viewer.get(`/farm/reports/${mine.data.id}`)).status, 200);
    assert.equal((await make({}, viewer)).status, 403);
    assert.equal((await viewer.post('/farm/reports/schedule', { farm_id: farm, report_type: 'change', cadence: 'weekly' })).status, 403);
    assert.equal((await viewer.post(`/farm/reports/${mine.data.id}/share`, {})).status, 403);
    assert.equal(await stored(), 1); assert.equal((await all('SELECT 1 FROM farm.report_schedule')).length, 0);
  });
  test('switched off: refused, and nothing is read, stored or charged', async () => {
    await state('planned');
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [403, 'feature_not_available']); assert.equal(await stored(), 0); assert.equal(await held(), null);
    assert.equal((await owner.post('/farm/reports/schedule', { farm_id: farm, report_type: 'change', cadence: 'weekly' })).status, 403);
    await state('on'); await state('planned', ['crop-health']);
    assert.equal((await make()).status, 403, 'and when what it is built on is off');
  });
  test('paused: no new ones, and the ones already made stay readable', async () => {
    const mine = (await make()).data;
    await state('paused');
    assert.equal((await make()).status, 403); assert.equal(await stored(), 1);
    assert.deepEqual((await viewer.get(`/farm/reports/${mine.id}`)).data.sections, mine.sections);
    assert.deepEqual((await viewer.get(`/farm/reports?farm_id=${farm}`)).data.map((x) => x.kind), ['change']);
  });
  test('not in the plan: refused', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'report.change'`);
    const r = await make(); assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']); assert.equal(await stored(), 0);
  });
  test('bad input is refused', async () => {
    for (const [body, want] of [
      [{ farm_id: undefined }, 400], [{ farm_id: 'not-an-id' }, 400], [{ farm_id: 7 }, 400],
      [{ farm_id: '00000000-0000-4000-8000-000000000000' }, 404],
      [{ type: 'Change' }, 400], [{ type: 'change ' }, 400],
      [{ period: { start: ago(1), end: ago(5) } }, 400], [{ period: { start: ago(900), end: ago(0) } }, 400],
    ]) { const r = await make(body); assert.equal(r.status, want, `${JSON.stringify(body)} ${r.text}`); }
    assert.equal(await stored(), 0);
  });
});

describe('on a schedule and by link', () => {
  test('every week it covers seven days and emails what changed, once', async () => {
    const r = await owner.post('/farm/reports/schedule', { farm_id: farm, report_type: 'change', cadence: 'weekly', recipients: ['owner@demo-buyer.demo'] });
    assert.equal(r.status, 201, r.text);
    assert.equal(await runDueSchedules(), 1); assert.equal(await runDueSchedules(), 0);
    const [rep] = await all('SELECT * FROM farm.report'); assert.equal(Math.round((rep.period_end - rep.period_start) / 86_400_000), 7);
    assert.equal(rep.sections.kind, 'change');
    const sent = await all(`SELECT recipient_email, payload FROM email.outbox WHERE kind = 'farm_report'`);
    assert.deepEqual(sent.map((e) => e.recipient_email), ['owner@demo-buyer.demo']);
    assert.match(sent[0].payload.vars.title, /^Vegetation change: /); assert.match(sent[0].payload.vars.points[0], /greenness down 0\.16 in about a week/);
  });
  test('on a schedule, nothing to say means no report, no email, and the reason is kept', async () => {
    await owner.post('/farm/reports/schedule', { farm_id: farm, report_type: 'change', cadence: 'weekly', recipients: ['owner@demo-buyer.demo'] });
    await db.query('DELETE FROM farm.observation');
    assert.equal(await runDueSchedules(), 0); assert.equal(await stored(), 0);
    assert.equal((await owner.get('/farm/reports/schedules')).data[0].last_skip_reason, 'nothing_to_report');
    assert.equal((await all(`SELECT 1 FROM email.outbox WHERE kind = 'farm_report'`)).length, 0);
  });
  test('someone with a link reads the same report without an account', async () => {
    const mine = (await make()).data;
    const s = await owner.post(`/farm/reports/${mine.id}/share`, {}); assert.equal(s.status, 201, s.text);
    const open = await raw('POST', '/shared/report', { pass, body: { token: s.data.token } });
    assert.equal(open.status, 200, open.text); assert.deepEqual(open.data.sections, mine.sections);
  });
});
