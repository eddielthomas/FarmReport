// The season review through the API: what is in it, the default season, who may make
// it, what it costs, and the season's weather where the season-weather feature stored it.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const harness = await import('./harness.mjs');
const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');
const { start, stop, login, raw, passToken, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const sql = (name) => readFileSync(new URL(`../../api/v1/db/sql/${name}`, import.meta.url), 'utf8');
const MIGRATION = sql('500_feat_report-season.sql');

const NEEDS = ['reports', 'scan.optical', 'crop-health', 'report.season', 'zone-rules', 'change-alerts'];
const WEATHER = ['scan.weather', 'weather-alerts'];
let owner; let manager; let viewer; let admin; let rival; let farm; let pass; let shipped;
const zone = {};   // name → id. 'Center Pivot A' comes with the demo farm.
const state = (s, ids = ['report.season']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const SEASON = { start: '2026-04-01T00:00:00.000Z', end: '2026-10-31T23:59:59.999Z' };
// readings({ 'Center Pivot A': [['2026-05-01', 0.2], …], … }) replaces every reading there is.
const readings = async (by) => {
  await db.query('DELETE FROM farm.observation');
  for (const [name, points] of Object.entries(by)) for (const [d, v] of points) {
    await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
      VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [owner.tenant, farm, zone[name], `${name}:${d}`, v, `${d}T17:00:00Z`]);
  }
};
// The form sends the chosen days twice: as the period, and as input (feature.mjs says why).
const chosen = (p) => (p && typeof p === 'object' ? { start: String(p.start).slice(0, 10), end: String(p.end).slice(0, 10) } : undefined);
const make = (body = {}, who = owner) => {
  const period = 'period' in body ? body.period : SEASON;
  return who.post('/farm/reports/generate', { farm_id: farm, type: 'season', period, input: chosen(period), ...body });
};
const ago = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const held = async () => (await all(`SELECT status, used FROM billing.credit_hold WHERE capability_id = 'report.season' ORDER BY created_at DESC LIMIT 1`))[0] ?? null;
const stored = async () => (await all('SELECT count(*)::int AS n FROM farm.report'))[0].n;
const alert = (o) => db.query(
  `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, status, close_reason, close_note, created_at, closed_at, dedup_key)
   VALUES ($1,$2,$3,'medium',$4,$5,'s',$6,$7,$8,$9,$10,$11)`,
  [owner.tenant, farm, o.zone ?? null, o.category, o.title, o.status ?? 'open', o.reason ?? null, o.note ?? null, o.at, o.closed ?? null, o.title]);

// A corn year in the demo zone, with one sharp drop that came back; a zone with only a
// pass held back as haze; and a zone with nothing.
const YEAR = {
  'Center Pivot A': [['2026-03-20', 0.18], ['2026-04-10', 0.2], ['2026-05-05', 0.22], ['2026-05-30', 0.35], ['2026-06-14', 0.55], ['2026-07-04', 0.82],
    ['2026-07-09', 0.6], ['2026-07-14', 0.62], ['2026-07-24', 0.84], ['2026-08-23', 0.8], ['2026-09-27', 0.5], ['2026-10-17', 0.3],
    ['2026-11-01', 0.28]],   // after the season: it is what confirms the drop on Oct 17
  Hazy: [['2026-06-01', 0.7], ['2026-06-06', 0.3], ['2026-06-11', 0.71]],
  Bare: [],
};

before(async () => {
  await start(); pass = await passToken();
  [shipped] = await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'report.season'`);
  [owner, manager, viewer, admin, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: zone['Center Pivot A'] }] = await all(`SELECT id FROM farm.zone WHERE farm_id = $1 AND name = 'Center Pivot A'`, [farm]);
  for (const [i, name] of ['Hazy', 'Bare'].entries()) {
    [{ id: zone[name] }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom, created_at) VALUES ($1,$2,$3,'field', ST_GeomFromGeoJSON($4)::geography, now() + $5 * interval '1 second') RETURNING id`,
      [owner.tenant, farm, name, JSON.stringify(square(-93.6 + i * 0.01, 42)), i + 1]);
  }
});
after(stop);
beforeEach(async () => {
  // In this test database only: switched on, and in every plan.
  await state('on', NEEDS); await state('planned', WEATHER);
  for (const id of [...NEEDS, ...WEATHER]) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  for (const t of ['farm.report_schedule', 'farm.report', 'billing.credit_hold', 'farm.alert']) await db.query(`DELETE FROM ${t}`);
  await readings(YEAR);
});

test('the migration ships it built, with its limits said, and switched off; running it again changes nothing', async () => {
  assert.deepEqual([shipped.built, shipped.state], [true, 'planned']);
  assert.match(shipped.summary, /each zone/); assert.match(shipped.limits_text, /not a yield estimate/);
  const row = async () => (await all(`SELECT c.built, c.summary, c.limits_text, c.depends_on, c.credits, (SELECT count(*)::int FROM platform.capability_check k WHERE k.capability_id = c.id) AS checks
    FROM platform.capability c WHERE c.id = 'report.season'`))[0];
  const first = await row(); await db.query(MIGRATION); await db.query(MIGRATION);
  assert.deepEqual(await row(), first);
  assert.equal((await all(`SELECT state FROM platform.capability WHERE id = 'report.season'`))[0].state, 'on', 'it leaves the switch alone');
});

describe('what is in it', () => {
  test('each zone: peak, rise and fall, sharp drops, passes and the longest gap', async () => {
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([r.data.title, b.version, b.kind, b.farm.name, r.data.farm_id], ['Season review 2026: Demo Corn Farm', 2, 'season', 'Demo Corn Farm', farm]);
    assert.deepEqual([b.season.start, b.season.end, b.season.default, b.season.ended], ['2026-04-01', '2026-10-31', true, true]);
    assert.match(b.season.basis, /corn and soybeans/);
    const [a, hazy, bare] = b.zones;
    assert.deepEqual([a.name, a.passes, a.held, a.peak], ['Center Pivot A', 11, 0, { date: '2026-07-24', value: 0.84 }]);
    assert.deepEqual([a.rose, a.fell], [{ date: '2026-06-14', after: '2026-05-30' }, { date: '2026-09-27', after: '2026-08-23' }]);
    assert.deepEqual(a.drops.map((d) => [d.date, d.from.value, d.lowest, d.back, d.days, d.open, d.after_peak]),
      [['2026-07-09', 0.82, 0.6, '2026-07-24', 15, false, false], ['2026-09-27', 0.8, 0.3, null, 20, true, true]]);
    assert.deepEqual(a.gap, { days: 35, from: '2026-08-23', to: '2026-09-27' });
    assert.equal(a.series.length, 11, 'the March pass is before the season and not drawn');
    assert.deepEqual([hazy.passes, hazy.held, hazy.series.map((s) => s.status)], [2, 1, ['ok', 'rejected', 'ok']]);
    assert.deepEqual([bare.passes, bare.peak, bare.rose, bare.fell, bare.gap.days], [0, null, null, null, 213]);
    assert.ok(b.highlights.includes('1 sharp drop confirmed by a second clear pass, in Center Pivot A. Greenness came back after each.'), b.highlights.join('\n'));
    assert.ok(b.highlights.includes('No clear pass that counts this season: Bare.'));
    assert.ok(b.missing.includes('Bare: no clear satellite pass that counts between Apr 1 and Oct 31.'));
    assert.ok(b.method.some((m) => /not a yield estimate/.test(m)));
    assert.equal(r.data.summary, b.highlights.join(' '));
  });
  test('alerts in the season and how each was closed; only the kinds this account has', async () => {
    await alert({ zone: zone['Center Pivot A'], category: 'greenness-drop', title: 'Greenness fell', status: 'resolved', reason: 'recovered', at: '2026-07-15T00:00:00Z', closed: '2026-07-25T00:00:00Z', note: 'SECRET NOTE' });
    await alert({ zone: zone.Hazy, category: 'below-minimum', title: 'Below the minimum', status: 'ack', at: '2026-08-01T00:00:00Z' });
    await alert({ category: 'greenness-drop', title: 'Last year', status: 'resolved', reason: 'harvest', at: '2025-09-01T00:00:00Z', closed: '2025-09-02T00:00:00Z' });
    await alert({ category: 'frost', title: 'Frost', status: 'resolved', reason: 'passed', at: '2026-05-01T00:00:00Z', closed: '2026-05-02T00:00:00Z' });
    const b = (await make()).data.sections;
    assert.deepEqual(b.alerts.kinds, ['crop']);
    assert.deepEqual(b.alerts.list.map((x) => [x.title, x.zone, x.outcome]), [
      ['Greenness fell', 'Center Pivot A', 'Closed by itself: greenness came back'], ['Below the minimum', 'Hazy', 'Still open: seen, not closed']]);
    assert.ok(b.highlights.includes('2 alerts raised this season; 1 still open.'));
    assert.ok(!JSON.stringify(b).includes('SECRET NOTE'));
  });
  test('more alerts than are listed: the count and the open ones are over every alert of the season', async () => {
    // 250 in the season: the first 200 closed, the last 50 still open. Only 200 are listed.
    await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title, summary, status, close_reason, created_at, closed_at, dedup_key)
      SELECT $1, $2, 'medium', 'greenness-drop', 'Alert ' || g, 's', CASE WHEN g <= 200 THEN 'resolved' ELSE 'open' END, CASE WHEN g <= 200 THEN 'recovered' END,
             '2026-05-01T00:00:00Z'::timestamptz + g * interval '1 hour', CASE WHEN g <= 200 THEN '2026-06-01T00:00:00Z'::timestamptz END, 'many-' || g
        FROM generate_series(1, 250) g`, [owner.tenant, farm]);
    const b = (await make()).data.sections;
    assert.ok(b.highlights.includes('250 alerts raised this season; 50 still open.'), b.highlights.join('\n'));
    assert.deepEqual([b.alerts.list.length, b.alerts.more], [200, 50]);
  });
  test('weather is said to be missing when the season-weather feature has nothing stored', async () => {
    const b = (await make()).data.sections;
    assert.deepEqual(b.weather, { included: false, why: 'season weather is not part of this account' });
    await state('on', WEATHER);
    const c = (await make()).data.sections;
    assert.deepEqual(c.weather, { included: false, why: 'there is no stored weather for this farm over these dates' });
    assert.ok(c.missing.includes('Weather: not included, because there is no stored weather for this farm over these dates.'));
    assert.deepEqual(c.alerts.kinds, ['crop', 'weather']);
  });
  test('dates the person chose are reviewed and not called the default', async () => {
    const r = await make({ period: { start: '2026-06-01T00:00:00.000Z', end: '2026-08-31T23:59:59.999Z' } });
    const b = r.data.sections;
    assert.deepEqual([b.season.default, b.season.basis, b.season.days], [false, null, 92]);
    assert.equal(b.zones[0].passes, 6);
  });
  test('no ids, people or notes inside, since outsiders may read it', async () => {
    await db.query(`UPDATE farm.zone SET intent = '{"note":"SECRET NOTE"}' WHERE id = $1`, [zone.Hazy]);
    const text = JSON.stringify((await make()).data.sections);
    for (const no of [farm, ...Object.values(zone), owner.tenant, owner.id, 'SECRET NOTE', '@demo-buyer']) assert.ok(!text.includes(no), no);
  });
  test('it never changes afterwards; making it twice says the same and changes nothing else', async () => {
    const before = await all('SELECT id, value, acquired_at FROM farm.observation ORDER BY id');
    const [a, b] = [(await make()).data, (await make()).data];
    assert.deepEqual(a.sections, b.sections); assert.equal(await stored(), 2);
    assert.deepEqual(await all('SELECT id, value, acquired_at FROM farm.observation ORDER BY id'), before);
    assert.equal((await all('SELECT 1 FROM farm.alert')).length, 0);
    await readings({ 'Center Pivot A': [['2026-07-01', 0.1]] });
    assert.deepEqual((await viewer.get(`/farm/reports/${a.id}`)).data.sections, a.sections);
  });
});

describe('the default season', () => {
  const url = (q = '') => `/farm/farms/${farm}/report-season/season${q}`;
  test('the latest season that has ended for the farm\'s crops, and the years we hold', async () => {
    const r = await owner.get(url()); assert.equal(r.status, 200, r.text);
    const year = Number(r.data.today.slice(0, 4)); const y = r.data.today >= `${year}-10-31` ? year : year - 1;
    assert.deepEqual([r.data.year, r.data.start, r.data.end], [y, `${y}-04-01`, `${y}-10-31`]);
    assert.match(r.data.basis, /corn and soybeans on US farms/); assert.deepEqual(r.data.years, [2026]); assert.equal(r.data.first_year, 2016);
    const old = await manager.get(url('?year=2024'));
    assert.deepEqual([old.status, old.data.start, old.data.end], [200, '2024-04-01', '2024-10-31']);
  });
  test('a farm whose season starts the year before is not offered a first year it cannot review', async () => {
    const [{ crops }] = await all('SELECT crops FROM farm.farm_profile WHERE id = $1', [farm]);
    await db.query(`UPDATE farm.farm_profile SET crops = '{winter wheat}' WHERE id = $1`, [farm]);
    try {
      assert.equal((await owner.get(url())).data.first_year, 2017);
      assert.equal((await owner.get(url('?year=2016'))).status, 400);
      const y = await owner.get(url('?year=2017')); assert.deepEqual([y.status, y.data.start], [200, '2016-10-01']);
    } finally { await db.query('UPDATE farm.farm_profile SET crops = $2 WHERE id = $1', [farm, crops]); }
  });
  test('bad years are refused; viewers, other customers and switched-off accounts are not answered', async () => {
    for (const q of ['?year=1999', '?year=26', '?year=abcd', '?year=', '?year=2026.5', `?year=${new Date().getUTCFullYear() + 2}`]) assert.equal((await owner.get(url(q))).status, 400, q);
    assert.equal((await viewer.get(url())).status, 403);
    assert.equal((await rival.get(url())).status, 404);
    assert.equal((await owner.get(`/farm/farms/00000000-0000-4000-8000-000000000000/report-season/season`)).status, 404);
    await state('paused'); assert.equal((await owner.get(url())).status, 200, 'paused keeps reading');
    await state('planned'); assert.equal((await owner.get(url())).status, 403);
  });
});

describe('nothing to say, and paying', () => {
  test('with no readings in the season it is refused, not stored and not charged', async () => {
    await db.query(`UPDATE platform.capability SET credits = 290, unit = 'each' WHERE id = 'report.season'`);
    await readings({ 'Center Pivot A': [['2025-07-01', 0.8]], Hazy: [['2026-03-01', 0.7], ['2026-06-06', 0.3]] });   // only a drop nothing has confirmed
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']); assert.equal(await stored(), 0); assert.deepEqual(await held(), { status: 'settled', used: 0 });
    await readings(YEAR);
    const one = await make(); assert.equal(one.status, 201, one.text); assert.deepEqual(await held(), { status: 'settled', used: 290 });
  });
  test('a season that cannot be reviewed makes nothing and costs nothing', async () => {
    for (const period of [{ start: '2026-04-01T00:00:00Z', end: '2026-04-10T00:00:00Z' }, { start: '2015-04-01T00:00:00Z', end: '2015-10-31T00:00:00Z' }]) {
      const r = await make({ period }); assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report'], JSON.stringify(period));
    }
    assert.equal(await stored(), 0);
  });
  test('dates nobody chose: no period, days that do not match, or a schedule, make nothing and cost nothing', async () => {
    await db.query(`UPDATE platform.capability SET credits = 290, unit = 'each' WHERE id = 'report.season'`);
    // Clear passes in the last 30 days, which the platform reviews when no period is given.
    await readings({ ...YEAR, 'Center Pivot A': [...YEAR['Center Pivot A'], [ago(20), 0.7], [ago(10), 0.72]] });
    const last30 = { start: `${ago(30)}T00:00:00.000Z`, end: `${ago(0)}T23:59:59.999Z` };
    for (const body of [{ period: undefined }, { period: last30, input: undefined }, { period: last30, input: { start: ago(31), end: ago(0) } }, { input: { start: '2026-04-02', end: '2026-10-31' } }]) {
      const r = await make(body); assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report'], JSON.stringify(body));
    }
    assert.equal(await stored(), 0); assert.deepEqual(await held(), { status: 'settled', used: 0 });
    // The platform still takes a schedule for it; each run is skipped, and not charged.
    const s = await owner.post('/farm/reports/schedule', { farm_id: farm, report_type: 'season', cadence: 'monthly' }); assert.equal(s.status, 201, s.text);
    assert.equal(await runDueSchedules(), 0);
    assert.equal((await all('SELECT last_skip_reason FROM farm.report_schedule'))[0].last_skip_reason, 'nothing_to_report');
    assert.equal(await stored(), 0); assert.deepEqual(await held(), { status: 'settled', used: 0 });
    // The same 30 days, chosen: made and charged.
    const one = await make({ period: last30 }); assert.equal(one.status, 201, one.text); assert.deepEqual(await held(), { status: 'settled', used: 290 });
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
    assert.equal((await rival.post(`/farm/reports/${mine}/share`, {})).status, 404);
    assert.equal(await stored(), 1);
  });
  test('a viewer can read it and cannot make it; a manager can', async () => {
    const mine = await make({}, manager); assert.equal(mine.status, 201, mine.text);
    assert.equal((await viewer.get(`/farm/reports/${mine.data.id}`)).status, 200);
    assert.equal((await make({}, viewer)).status, 403);
    assert.equal(await stored(), 1);
  });
  test('switched off: refused, and nothing is stored or charged', async () => {
    await state('planned');
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [403, 'feature_not_available']); assert.equal(await stored(), 0); assert.equal(await held(), null);
    await state('on'); await state('planned', ['crop-health']);
    assert.equal((await make()).status, 403, 'and when what it is built on is off');
  });
  test('paused: no new ones, and the ones already made stay readable', async () => {
    const mine = (await make()).data;
    await state('paused');
    assert.equal((await make()).status, 403); assert.equal(await stored(), 1);
    assert.deepEqual((await viewer.get(`/farm/reports/${mine.id}`)).data.sections, mine.sections);
  });
  test('not in the plan: refused', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'report.season'`);
    const r = await make(); assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']); assert.equal(await stored(), 0);
  });
  test('bad input is refused', async () => {
    for (const [body, want] of [
      [{ farm_id: undefined }, 400], [{ farm_id: 'not-an-id' }, 400], [{ farm_id: 7 }, 400],
      [{ farm_id: '00000000-0000-4000-8000-000000000000' }, 404], [{ type: 'Season' }, 400],
      [{ period: { start: '2026-10-31T00:00:00Z', end: '2026-04-01T00:00:00Z' } }, 400], [{ period: { start: '2024-01-01T00:00:00Z', end: '2026-10-31T00:00:00Z' } }, 400],
    ]) { const r = await make(body); assert.equal(r.status, want, `${JSON.stringify(body)} ${r.text}`); }
    assert.equal(await stored(), 0);
  });
  test('someone with a link reads the same report without an account', async () => {
    const mine = (await make()).data;
    const s = await owner.post(`/farm/reports/${mine.id}/share`, {}); assert.equal(s.status, 201, s.text);
    const open = await raw('POST', '/shared/report', { pass, body: { token: s.data.token } });
    assert.equal(open.status, 200, open.text); assert.deepEqual(open.data.sections, mine.sections);
  });
});

// Last: it adds the season-weather feature's tables to this test database, as its own
// migration makes them, so the review can read what that feature would have stored.
describe('with the season weather stored', () => {
  test('the season\'s rain and growing degree days, beside the usual', async () => {
    await db.query(sql('435_feat_season-weather.sql'));
    await state('on', WEATHER);
    const [{ lat, lon }] = await all(`SELECT round(ST_Y(ST_Centroid(boundaries::geometry))::numeric, 2)::float8 AS lat, round(ST_X(ST_Centroid(boundaries::geometry))::numeric, 2)::float8 AS lon
      FROM farm.farm_profile WHERE id = $1`, [farm]);
    const n = Math.round((Date.parse('2026-12-01') - Date.parse('2015-01-01')) / 86_400_000);
    // Every day: 25 °C high, 15 °C low; corn: (77 + 59) / 2 - 50 = 18 degree days a day. Rain differs by year:
    // in year Y, 0.1 × (Y − 2015) in a day, so this season and the usual differ.
    const year = Array.from({ length: n }, (_, i) => new Date(Date.parse('2015-01-01') + i * 86_400_000).getUTCFullYear() - 2015);
    const days = { from: '2015-01-01', tmax_c: Array(n).fill(25), tmin_c: Array(n).fill(15), rain_mm: year.map((k) => 2.54 * k) };
    await db.query(`INSERT INTO farm.season_weather (farm_id, tenant_id, source, lat, lon, days, fetched_at) VALUES ($1,$2,'NASA POWER',$3,$4,$5,now())`, [farm, owner.tenant, lat, lon, JSON.stringify(days)]);
    const b = (await make()).data.sections;
    // 214 days: 2026 has 1.1 in a day (235.4 in); 2016–2025 average 0.55 in a day (117.7 in).
    assert.deepEqual(b.weather, { included: true, crop: 'corn', rain_in: 235.4, gdd: 3852, usual_rain_in: 117.7, usual_gdd: 3852, years: 10, days: 214, missing_days: 0 });
    assert.ok(b.highlights.includes('Rain over the season: 235.4 inches, against a usual 117.7. Growing degree days for corn: 3,852, against a usual 3,852.'), b.highlights.join('\n'));
    assert.ok(b.sources.some((s) => /NASA POWER/.test(s)));

    await db.query(`INSERT INTO farm.season_weather_setting (farm_id, tenant_id, season_start, crop) VALUES ($1,$2,'04-01','wheat')`, [farm, owner.tenant]);
    assert.equal((await make()).data.sections.weather.crop, 'wheat', 'the crop chosen on the weather panel');
    await db.query(`UPDATE farm.season_weather SET lat = lat + 1 WHERE farm_id = $1`, [farm]);
    assert.equal((await make()).data.sections.weather.included, false, 'days for another place are not used');
    // Another customer's stored days are never read for this farm.
    assert.equal((await make({}, rival)).status, 404);
  });
});
