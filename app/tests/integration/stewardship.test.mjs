// Green cover between crops: what is shown, who may see and change it, and the report.
// Nothing here uses the network: the feature reads stored greenness readings only.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const CAPS = ['stewardship', 'report.verification', 'reports', 'scan.optical'];
const DAY = 86_400_000;
const day = (t) => new Date(t).toISOString().slice(0, 10);
const TODAY = day(Date.now());
const YEAR = Number(TODAY.slice(0, 4));
// A season that is over on whatever day this runs. Its default dates: 10 November to 15 April.
const S = YEAR - 2;
const DEFAULTS = { cash_off: `${S}-11-10`, next_in: `${S + 1}-04-15` };
// The standing crop before, four clear passes between the crops (two of them green), the next crop after.
const SEASON = [[`${S}-10-25`, 0.28], [`${S}-11-20`, 0.22], [`${S}-12-10`, 0.31], [`${S + 1}-03-20`, 0.47], [`${S + 1}-04-05`, 0.61], [`${S + 1}-05-30`, 0.8]];

let owner; let manager; let viewer; let staff; let rival; let farm; let zone;
const state = (s, ids = CAPS) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const readings = async (points, zoneId = zone) => {
  for (const [d, v] of points) {
    await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
      VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [owner.tenant, farm, zoneId, `s-${zoneId}-${d}`, v, `${d}T17:00:00Z`]);
  }
};
const path = (season = S) => `/farm/farms/${farm}/stewardship${season ? `?season=${season}` : ''}`;
const show = async (season = S, who = viewer) => { const r = await who.get(path(season)); assert.equal(r.status, 200, r.text); return r.data; };
const dates = (body, who = manager, zoneId = zone) => who.put(`/farm/farms/${farm}/stewardship/${zoneId}`, { season: S, ...body });
const report = (body = {}, who = manager) => who.post('/farm/reports/generate', {
  farm_id: farm, type: 'verification', period: { start: `${S}-11-10T00:00:00Z`, end: `${S + 1}-04-15T00:00:00Z` }, input: { season: S }, ...body });
const saved = () => all(`SELECT zone_id, season, cash_off::text AS cash_off, next_in::text AS next_in FROM farm.stewardship_window ORDER BY season`);

before(async () => {
  await start();
  // What the migration leaves: built, with honest wording, and not switched on.
  const shipped = await all(`SELECT id, state, built, limits_text <> '' AS worded FROM platform.capability WHERE id IN ('stewardship','report.verification') ORDER BY id`);
  assert.deepEqual(shipped, [{ id: 'report.verification', state: 'planned', built: true, worded: true }, { id: 'stewardship', state: 'planned', built: true, worded: true }]);
  for (const id of CAPS) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  [owner, manager, viewer, staff, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
});
after(stop);
beforeEach(async () => {
  await state('on');
  for (const t of ['farm.stewardship_window', 'farm.report', 'farm.observation']) await db.query(`DELETE FROM ${t}`);
});

describe('what it shows', () => {
  test('a zone with no readings: missing stays missing, and the dates are marked as defaults', async () => {
    const d = await show();
    assert.deepEqual([d.season, d.today, d.green_line, d.zones.length], [S, TODAY, 0.4, 1]);
    const [z] = d.zones;
    assert.deepEqual([z.zone_id, z.cash_off, z.next_in, z.is_default, z.phase], [zone, DEFAULTS.cash_off, DEFAULTS.next_in, true, 'over']);
    assert.deepEqual([z.verdict, z.clear, z.green, z.passes], ['not_enough', 0, 0, []]);
    assert.deepEqual(z.looked, { start: `${S}-11-11`, end: `${S + 1}-04-14`, whole: true });
    assert.match(z.says, /^Not enough clear passes to say\. There was no clear pass/);
    assert.ok(d.seasons.includes(YEAR) && d.seasons.includes(YEAR - 1) && d.seasons.length <= 5, d.seasons.join());
  });
  test('green cover: the clear passes between the two crops, and how many were green', async () => {
    await readings(SEASON);
    const [z] = (await show()).zones;
    assert.deepEqual([z.verdict, z.green, z.clear, z.says], ['green_cover', 2, 4, 'Green cover seen on 2 of 4 clear passes.']);
    assert.deepEqual(z.passes.map((p) => [p.date, p.value, p.counted, p.green]),
      [[`${S}-11-20`, 0.22, true, false], [`${S}-12-10`, 0.31, true, false], [`${S + 1}-03-20`, 0.47, true, true], [`${S + 1}-04-05`, 0.61, true, true]]);
    // Another season has nothing of this.
    assert.deepEqual((await show(S + 1)).zones[0].passes.map((p) => p.date), []);
  });
  test('the customer\'s own dates replace the defaults, for that zone and season only', async () => {
    await readings(SEASON);
    const r = await dates({ cash_off: `${S}-10-01`, next_in: `${S + 1}-03-25` });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data, { zone_id: zone, season: S, cash_off: `${S}-10-01`, next_in: `${S + 1}-03-25`, is_default: false });
    const [z] = (await show()).zones;
    assert.deepEqual([z.cash_off, z.next_in, z.is_default, z.green, z.clear], [`${S}-10-01`, `${S + 1}-03-25`, false, 1, 4]);
    assert.deepEqual(z.passes.map((p) => p.date), [`${S}-10-25`, `${S}-11-20`, `${S}-12-10`, `${S + 1}-03-20`]);
    const [other] = (await show(S - 1)).zones;
    assert.deepEqual([other.cash_off, other.is_default], [`${S - 1}-11-10`, true]);
  });
  test('"none seen" needs enough passes with no long stretch unwatched', async () => {
    await dates({ cash_off: `${S}-11-01`, next_in: `${S}-12-20` });
    await readings([[`${S}-11-10`, 0.2], [`${S}-11-25`, 0.21], [`${S}-12-10`, 0.19]]);
    let [z] = (await show()).zones;
    assert.deepEqual([z.verdict, z.clear, z.says], ['no_green_cover', 3, 'No green cover seen on 3 clear passes. The highest greenness was 0.21, under the 0.40 line. Thin or young growth can stay under it.']);
    await db.query('DELETE FROM farm.observation WHERE external_id = $1', [`s-${zone}-${S}-11-25`]);
    [z] = (await show()).zones;
    assert.deepEqual([z.verdict, z.clear], ['not_enough', 2]);
    await dates({ cash_off: `${S}-11-01`, next_in: `${S + 1}-03-20` });   // the same passes, then four months unseen
    await readings([[`${S}-11-25`, 0.21]]);
    [z] = (await show()).zones;
    assert.deepEqual([z.verdict, z.clear, z.gap.from], ['not_enough', 3, `${S}-12-10`]);
    assert.match(z.says, /no clear pass for \d+ days/);
  });
  test('a sharp drop between the crops that the next pass does not back up is listed and not counted', async () => {
    await readings([[`${S}-11-15`, 0.5], [`${S}-11-20`, 0.2], [`${S}-11-25`, 0.52], [`${S + 1}-04-10`, 0.3]]);   // 0.2 bounced straight back; 0.3 has nothing after it
    const [z] = (await show()).zones;
    assert.deepEqual(z.passes.map((p) => [p.counted, p.held]), [[true, null], [false, 'rejected'], [true, null], [false, 'unconfirmed']]);
    assert.deepEqual([z.verdict, z.green, z.clear], ['green_cover', 2, 2]);
  });
  test('the fall when the cash crop comes off is expected, so the bare passes after it are counted', async () => {
    // Crop health alone would hold these back: each is far below the standing crop, and they are too far apart to confirm each other.
    await readings([[`${S}-10-25`, 0.82], [`${S}-11-20`, 0.2], [`${S}-12-30`, 0.21], [`${S + 1}-02-08`, 0.2], [`${S + 1}-03-20`, 0.22]]);
    const [z] = (await show()).zones;
    assert.deepEqual([z.verdict, z.clear, z.green, z.passes.every((p) => p.counted)], ['no_green_cover', 4, 0, true]);
  });
  test('a season still open looks no further than today and says it is open', async () => {
    const off = day(Date.now() - 40 * DAY); const season = Number(off.slice(0, 4));
    const r = await manager.put(`/farm/farms/${farm}/stewardship/${zone}`, { season, cash_off: off, next_in: day(Date.now() + 60 * DAY) });
    assert.equal(r.status, 200, r.text);
    await readings([[day(Date.now() - 30 * DAY), 0.5], [day(Date.now() - 10 * DAY), 0.55]]);
    const d = await show(null);   // no season asked for: the one that has begun
    assert.equal(d.season, season);
    const [z] = d.zones;
    assert.deepEqual([z.phase, z.looked.end, z.looked.whole, z.verdict, z.green], ['open', TODAY, false, 'green_cover', 2]);
  });
  test('each zone has its own dates and its own answer', async () => {
    const [{ id: back }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1,$2,'Back forty','irrigation-zone', ST_GeomFromGeoJSON($3)::geography) RETURNING id`,
      [owner.tenant, farm, JSON.stringify(square(-93.61, 42.03))]);
    try {
      await readings(SEASON); await dates({ cash_off: `${S}-10-01`, next_in: `${S + 1}-03-25` });
      const zones = (await show()).zones;
      assert.deepEqual(zones.map((z) => [z.zone_id, z.is_default, z.verdict, z.clear]), [[zone, false, 'green_cover', 4], [back, true, 'not_enough', 0]]);
    } finally { await db.query('DELETE FROM farm.zone WHERE id = $1', [back]); }
  });
});

describe('who may use it', () => {
  test('another customer gets 404 on every route, and never sees a row', async () => {
    await dates(DEFAULTS); await readings(SEASON);
    assert.equal((await rival.get(path())).status, 404);
    assert.equal((await dates(DEFAULTS, rival)).status, 404);
    assert.equal((await report({}, rival)).status, 404);
    assert.equal((await all('SELECT 1 FROM farm.report')).length, 0);
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const theirs = await withTenantConn({ tenant: { id: rival.tenant } }, (c) => c.query('SELECT 1 FROM farm.stewardship_window'));
    const ours = await withTenantConn({ tenant: { id: owner.tenant } }, (c) => c.query('SELECT 1 FROM farm.stewardship_window'));
    assert.deepEqual([theirs.rows.length, ours.rows.length], [0, 1]);
  });
  test('a zone that is not on this farm is not found', async () => {
    assert.equal((await dates(DEFAULTS, manager, '00000000-0000-4000-8000-000000000000')).status, 404);
    assert.equal((await manager.put(`/farm/farms/00000000-0000-4000-8000-000000000000/stewardship/${zone}`, { season: S, ...DEFAULTS })).status, 404);
    assert.equal((await manager.put(`/farm/farms/${farm}/stewardship/not-an-id`, { season: S, ...DEFAULTS })).status, 404);
    assert.deepEqual(await saved(), []);
  });
  test('a viewer reads everything and changes nothing', async () => {
    await readings(SEASON);
    assert.equal((await viewer.get(path())).status, 200);
    assert.equal((await dates(DEFAULTS, viewer)).status, 403);
    assert.equal((await report({}, viewer)).status, 403);
    assert.deepEqual([await saved(), await all('SELECT 1 FROM farm.report')], [[], []]);
    assert.equal((await dates(DEFAULTS, owner)).status, 200);
  });
  test('switched off: refused. Paused: what is there stays readable, nothing new is saved or made', async () => {
    await readings(SEASON);
    await state('planned', ['stewardship']);
    assert.deepEqual([(await viewer.get(path())).status, (await dates(DEFAULTS)).status, (await report()).status], [403, 403, 403]);
    await state('paused', ['stewardship']);
    assert.deepEqual([(await viewer.get(path())).status, (await dates(DEFAULTS)).status, (await report()).status], [200, 403, 403]);
    await state('on'); await state('planned', ['report.verification']);
    assert.deepEqual([(await viewer.get(path())).status, (await report()).status], [200, 403]);
    assert.deepEqual([await saved(), await all('SELECT 1 FROM farm.report')], [[], []]);
  });
});

describe('what is refused', () => {
  test('dates and seasons that make no sense', async () => {
    const bad = [
      [{ season: YEAR + 1, cash_off: `${YEAR + 1}-10-01`, next_in: `${YEAR + 2}-04-01` }, 'invalid_season'],
      [{ season: 2015, cash_off: '2015-10-01', next_in: '2016-04-01' }, 'invalid_season'],
      [{ season: String(S), ...DEFAULTS }, 'invalid_season'],
      [{ season: null, ...DEFAULTS }, 'invalid_season'],
      [{ cash_off: `${S + 1}-01-05`, next_in: `${S + 1}-04-15` }, 'invalid_cash_off'],
      [{ cash_off: `${S}-02-30`, next_in: `${S}-06-01` }, 'invalid_cash_off'],
      [{ cash_off: 'last fall', next_in: DEFAULTS.next_in }, 'invalid_cash_off'],
      [{ cash_off: `${S}-10-01` }, 'invalid_next_in'],
      [{ cash_off: `${S}-10-01`, next_in: `${S}-10-01` }, 'invalid_next_in'],
      [{ cash_off: `${S}-10-01`, next_in: `${S}-09-01` }, 'invalid_next_in'],
      [{ cash_off: `${S}-10-01`, next_in: `${S + 1}-10-03` }, 'invalid_next_in'],
      [{ cash_off: `${S}-10-01`, next_in: { $gt: '' } }, 'invalid_next_in'],
    ];
    for (const [body, why] of bad) {
      const r = await dates(body);
      assert.deepEqual([r.status, r.json.error], [400, why], JSON.stringify(body));
    }
    for (const body of [[1, 2], 'text', 7]) assert.equal((await manager.put(`/farm/farms/${farm}/stewardship/${zone}`, body)).status, 400, JSON.stringify(body));
    for (const season of ['abc', '1999', String(YEAR + 1), '20260', '2024%27%20OR%201=1']) {
      const r = await viewer.get(`/farm/farms/${farm}/stewardship?season=${season}`);
      assert.deepEqual([r.status, r.json.error], [400, 'invalid_season'], season);
    }
    assert.deepEqual(await saved(), []);
  });
});

describe('doing it twice', () => {
  test('saving the same dates again keeps one row, and reading changes nothing', async () => {
    await readings(SEASON);
    const body = { cash_off: `${S}-10-01`, next_in: `${S + 1}-03-25` };
    await dates(body); const first = await show();
    await dates(body); await dates(body, owner);
    assert.deepEqual(await saved(), [{ zone_id: zone, season: S, ...body }]);
    assert.deepEqual(await show(), first);
    await dates({ cash_off: `${S}-10-02`, next_in: `${S + 1}-03-25` });
    assert.deepEqual((await saved()).map((w) => w.cash_off), [`${S}-10-02`], 'changed in place');
  });
  test('the migration can run again, and leaves the switch alone', async () => {
    const sql = await readFile(new URL('../../api/v1/db/sql/420_feat_stewardship.sql', import.meta.url), 'utf8');
    await dates(DEFAULTS); await db.query(sql); await db.query(sql);
    assert.equal((await saved()).length, 1);
    assert.deepEqual((await all(`SELECT DISTINCT state FROM platform.capability WHERE id IN ('stewardship','report.verification')`)), [{ state: 'on' }]);
    assert.doesNotMatch(sql, /\bstate\s*=/i);
  });
});

describe('the report', () => {
  const last = async () => (await all(`SELECT status, used FROM billing.credit_hold WHERE capability_id = 'report.verification' ORDER BY created_at DESC LIMIT 1`))[0];
  test('the evidence for each field, worded as evidence, with nothing an outsider should not see', async () => {
    const [{ id: back }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1,$2,'Back forty','irrigation-zone', ST_GeomFromGeoJSON($3)::geography) RETURNING id`,
      [owner.tenant, farm, JSON.stringify(square(-93.61, 42.03))]);
    try {
      await readings(SEASON); await dates({ cash_off: `${S}-11-10`, next_in: `${S + 1}-04-15` });
      const r = await report(); assert.equal(r.status, 201, r.text);
      const b = r.data.sections;
      assert.deepEqual([b.version, b.kind, b.season, b.green_line, b.fields.length, r.data.title], [2, 'verification', S, 0.4, 2, 'Green cover evidence: Demo Corn Farm']);
      const [a, c] = b.fields;
      assert.deepEqual([a.is_default, a.verdict, a.green, a.clear, a.says, a.passes.length], [false, 'green_cover', 2, 4, 'Green cover seen on 2 of 4 clear passes.', 4]);
      assert.deepEqual([c.name, c.is_default, c.verdict, c.clear, c.passes], ['Back forty', true, 'not_enough', 0, []]);
      assert.deepEqual(b.highlights, ['Green cover seen on 1 of 2 fields.', 'Not enough clear passes to say on 1 of 2 fields.', '1 of 2 fields uses our default dates, because none were given.']);
      assert.ok(b.missing.some((m) => /^Back forty: no clear satellite pass/.test(m)) && b.missing.some((m) => /^Tillage/.test(m)), b.missing.join(' | '));
      assert.ok(b.sources.some((s) => /Copernicus Sentinel/.test(s)) && b.sources.some((s) => /Hively/.test(s)) && b.sources.some((s) => /Default dates/.test(s)) && b.sources.some((s) => /given by the account holder/.test(s)));
      assert.ok(b.cannot_tell.some((s) => /Which plant/.test(s)) && b.cannot_tell.some((s) => /tillage/.test(s)));
      const text = JSON.stringify(b);
      for (const no of [farm, zone, back, owner.tenant, manager.id, '@demo-buyer', 'zone_id']) assert.ok(!text.includes(no), no);
      assert.match(b.about, /not a certificate/);
      assert.doesNotMatch(text, /certified|is verified|was verified|complian|proof|proves|guarantee/i);
      // It is a report like any other: listed, and readable through a shared link.
      assert.equal((await viewer.get(`/farm/reports?farm_id=${farm}`)).data[0].kind, 'verification');
      const s = await owner.post(`/farm/reports/${r.data.id}/share`, {});
      const open = await raw('POST', '/shared/report', { pass: await passToken(), body: { token: s.data.token } });
      assert.equal(open.status, 200, open.text); assert.equal(open.data.sections.fields.length, 2);
    } finally { await db.query('DELETE FROM farm.zone WHERE id = $1', [back]); }
  });
  test('it looks only at days inside its own period, and says which', async () => {
    await readings(SEASON);
    const r = await report({ period: { start: `${S + 1}-03-01T00:00:00Z`, end: `${S + 1}-04-15T00:00:00Z` }, input: undefined });
    assert.equal(r.status, 201, r.text);
    const [f] = r.data.sections.fields;
    assert.deepEqual([r.data.sections.season, f.looked, f.passes.map((p) => p.date)], [S, { start: `${S + 1}-03-01`, end: `${S + 1}-04-14`, whole: false }, [`${S + 1}-03-20`, `${S + 1}-04-05`]]);
    // A period that holds none of the days between the crops has nothing to report.
    assert.equal((await report({ period: { start: `${S + 1}-06-01T00:00:00Z`, end: `${S + 1}-07-01T00:00:00Z` } })).status, 422);
  });
  test('nothing to report is refused and costs nothing; a report made costs its catalogue price, once', async () => {
    const none = await report();
    assert.deepEqual([none.status, none.json.error], [422, 'nothing_to_report']); assert.deepEqual(await last(), { status: 'settled', used: 0 });
    for (const input of [{ season: 'x' }, { season: YEAR + 1 }, { season: 1999 }]) assert.equal((await report({ input })).status, 422, JSON.stringify(input));
    await readings(SEASON);
    const [{ price }] = await all(`SELECT platform.credits_for('report.verification', $1) AS price`, [owner.tenant]);
    assert.equal((await report()).status, 201); assert.deepEqual(await last(), { status: 'settled', used: price });
    assert.equal((await all('SELECT 1 FROM farm.report')).length, 1);
  });
  test('staff cannot make it for a customer whose plan lacks the feature', async () => {
    await readings(SEASON);
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'stewardship'`);
    try {
      const r = await report({}, staff);
      assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']);
    } finally {
      await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'stewardship' FROM platform.plan_version ON CONFLICT DO NOTHING`);
    }
    assert.equal((await report({}, staff)).status, 201);
  });
  test('input it does not understand makes nothing and costs nothing', async () => {
    await readings(SEASON);
    for (const input of ['x', [S], { season: String(S) }, { a: 1 }, { season: S, extra: 1 }, 7]) {
      const r = await report({ input });
      assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report'], JSON.stringify(input));
    }
    assert.deepEqual(await all('SELECT 1 FROM farm.report'), []);
    assert.equal((await report({ input: null })).status, 201, 'no input: the latest season begun');
  });
  test('one high pass among bare ones, and a thin stand all winter, are told honestly', async () => {
    await readings([[`${S}-11-20`, 0.2], [`${S}-12-20`, 0.21], [`${S + 1}-01-10`, 0.62], [`${S + 1}-01-30`, 0.2], [`${S + 1}-03-10`, 0.2], [`${S + 1}-04-10`, 0.2]]);
    let [z] = (await show()).zones;
    assert.deepEqual([z.verdict, z.green, z.clear, z.passes.every((p) => p.counted)], ['green_cover', 1, 6, true]);
    assert.equal(z.says, 'Green cover seen on 1 of 6 clear passes only. The other 5 passes showed none.');
    await db.query('DELETE FROM farm.observation');
    await readings([[`${S}-11-20`, 0.33], [`${S}-12-20`, 0.35], [`${S + 1}-01-25`, 0.34], [`${S + 1}-03-01`, 0.37], [`${S + 1}-04-05`, 0.39]]);
    [z] = (await show()).zones;
    assert.equal(z.verdict, 'no_green_cover'); assert.match(z.says, /highest greenness was 0\.39, under the 0\.40 line/);
    const r = await report(); assert.equal(r.status, 201, r.text);
    assert.ok(r.data.sections.cannot_tell.some((c) => /does not mean nothing was sown/.test(c)));
  });
  test('it never changes afterwards', async () => {
    await readings(SEASON);
    const r = (await report()).data;
    await db.query('DELETE FROM farm.observation'); await dates({ cash_off: `${S}-09-01`, next_in: `${S}-09-20` });
    assert.deepEqual((await viewer.get(`/farm/reports/${r.id}`)).data.sections, r.sections);
  });
});
