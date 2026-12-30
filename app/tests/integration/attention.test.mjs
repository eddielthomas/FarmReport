// Attention levels through the API: what counts, who sees it, the rollups and the report.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

// This feature calls no outside service. Nothing else here may reach one either.
Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/' });
const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');

// What the feature builds on, and what those depend on. Switched on here only.
const NEEDED = ['buyer-portfolio', 'report.attention', 'reports', 'change-alerts', 'zone-rules', 'crop-health', 'scan.optical', 'weather-alerts', 'scan.weather'];
const ROUTES = ['/farm/attention', '/farm/attention/suppliers', '/farm/attention/regions'];
let owner; let manager; let viewer; let admin; let rival;
let home; let pivot; let river; let east; let direct; let prairie; let bend; let iowa;

const state = (s, ids) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, [].concat(ids)]);
const ago = (n) => new Date(Date.now() - n * 86_400_000);
const day = (n) => ago(n).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const readings = async (farm, zone, ...points) => {
  for (const [n, v] of points) await db.query(
    `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
     VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [owner.tenant, farm, zone, `${zone}:${n}`, v, ago(n)]);
};
const DROP = { kind: 'greenness-drop', threshold: 0.15, before: { date: ago(20), value: 0.75 }, first: { date: ago(6), value: 0.5 }, second: { date: ago(1), value: 0.52 } };
const cropAlert = (over = {}) => db.query(
  `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, evidence, status, closed_at, close_reason, close_note, created_at)
   VALUES ($1,$2,$3,'medium','greenness-drop','Center Pivot A lost greenness','…',$4::jsonb,$5,$6,$7,'SECRET NOTE',$8)`,
  [owner.tenant, home, pivot, JSON.stringify(over.evidence ?? DROP), over.status ?? 'open', over.closed_at ?? null, over.closed_at ? 'harvest' : null, over.created_at ?? ago(1)]);
const warning = (farm, over = {}) => db.query(
  `INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title, summary, evidence, status)
   VALUES ($1,$2,$3,$4,$5,'…',$6::jsonb,'open')`,
  [owner.tenant, farm, over.severity ?? 'medium', over.category ?? 'frost', over.title ?? 'Frost forecast, tomorrow',
   JSON.stringify({ kind: over.category ?? 'frost', start: ago(-1), end: over.end ?? ago(-2) })]);
// The warning's days as stored dates: no forecast row here, so no time zone, so UTC.
const frost = (head = 'Frost forecast') => { const a = day(-1); const b = day(-2 + 1 / 24); return `${head} for ${a === b ? a : `${a} to ${b}`} (UTC)`; };
const farmsOf = async (who = viewer) => { const r = await who.get('/farm/attention'); assert.equal(r.status, 200, r.text); return r.data; };
const find = (data, id) => data.farms.find((f) => f.id === id);
const make = (who = owner, body = {}) => who.post('/farm/reports/generate', { type: 'attention', ...body });

before(async () => {
  await start();
  await state('on', NEEDED);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [NEEDED]);
  [owner, manager, viewer, admin, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: home, supplier_id: prairie }] = await all('SELECT id, supplier_id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: pivot }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [home]);
  [{ id: iowa }] = await all('SELECT id FROM farm.sourcing_region WHERE tenant_id = $1', [owner.tenant]);
  // A second supplier with no region and one farm; a farm with no supplier and no fields;
  // a supplier with no farms; a region with no suppliers.
  [{ id: bend }] = await all(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'River Bend Growers') RETURNING id`, [owner.tenant]);
  await db.query(`INSERT INTO farm.supplier (tenant_id, sourcing_region_id, name) VALUES ($1, $2, 'Empty Co-op')`, [owner.tenant, iowa]);
  await db.query(`INSERT INTO farm.sourcing_region (tenant_id, name) VALUES ($1, 'Northern Plains')`, [owner.tenant]);
  const farm = async (name, supplier) => (await all(
    `INSERT INTO farm.farm_profile (tenant_id, supplier_id, name, boundaries) VALUES ($1, $2, $3, ST_Multi(ST_MakeEnvelope(-93.5, 41.9, -93.4, 42.0, 4326))::geography) RETURNING id`,
    [owner.tenant, supplier, name]))[0].id;
  river = await farm('River Farm', bend); direct = await farm('Direct Farm', null);
  [{ id: east }] = await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'East Field', 'field', ST_MakeEnvelope(-93.49, 41.91, -93.48, 41.92, 4326)::geography) RETURNING id`, [owner.tenant, river]);
});
after(stop);
beforeEach(async () => {
  await state('on', NEEDED);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [NEEDED]);
  for (const t of ['farm.alert', 'farm.observation', 'farm.report', 'farm.report_schedule', 'email.outbox']) await db.query(`DELETE FROM ${t}`);
  await readings(home, pivot, [20, 0.7], [3, 0.69]);                              // steady
  await readings(river, east, [20, 0.7], [14, 0.66], [8, 0.62], [3, 0.58]);       // a slow slide of 0.12
});

describe('levels from what is stored', () => {
  test('watch, no recent reading and steady, the most pressing first, each with its reasons', async () => {
    const d = await farmsOf();
    assert.deepEqual(d.farms.map((f) => [f.name, f.level]), [['River Farm', 'watch'], ['Direct Farm', 'no_recent_reading'], ['Demo Corn Farm', 'steady']]);
    assert.deepEqual(d.counts, { needs_attention: 0, watch: 1, no_recent_reading: 1, steady: 1 });
    const r = find(d, river);
    assert.deepEqual([r.supplier, r.supplier_id, r.region, r.region_id, r.drop, r.fields], ['River Bend Growers', bend, null, null, 0.12, 1]);
    assert.deepEqual(r.reasons, [`East Field: Greenness fell 0.12, from 0.70 on ${day(20)} to 0.58 on ${day(3)}. No alert is open for it.`]);
    assert.match(find(d, home).reasons[0], /^Center Pivot A: Greenness was 0\.69 on .*0\.01 below its highest in the five weeks before/);
    assert.deepEqual([find(d, home).supplier, find(d, home).region], ['Prairie Grain Cooperative', 'Central Iowa']);
    assert.deepEqual([d.missing, d.limits.stale_days, Math.abs(Date.parse(d.as_of) - Date.now()) < 60_000], [[], 21, true]);
  });
  test('missing stays missing: a farm with nothing measured has no fall, not a fall of zero', async () => {
    const f = find(await farmsOf(), direct);
    assert.deepEqual([f.level, f.drop, f.fields, f.supplier, f.reasons], ['no_recent_reading', null, 0, null, ['No fields are drawn on this farm yet, so nothing is measured.']]);
    await db.query('DELETE FROM farm.observation WHERE zone_id = $1', [pivot]);
    const h = find(await farmsOf(), home);
    assert.deepEqual([h.level, h.drop, h.reasons], ['no_recent_reading', null, ['Center Pivot A: No clear satellite reading in the last 120 days.']]);
    await readings(home, pivot, [3, 0.4]);
    assert.match(find(await farmsOf(), home).reasons[0], /no other clear reading in the five weeks before it/, 'one reading is not called steady');
  });
  test('an open crop alert needs attention; a weather warning is one to watch, or needs attention when serious', async () => {
    await cropAlert(); await warning(direct);
    let d = await farmsOf();
    assert.deepEqual(d.farms.map((f) => [f.name, f.level]), [['Demo Corn Farm', 'needs_attention'], ['River Farm', 'watch'], ['Direct Farm', 'watch']]);
    assert.deepEqual(find(d, home).reasons, [`Center Pivot A: Open alert since ${day(1)}: greenness fell 0.23, from 0.75 to 0.52. Two clear passes agree.`]);
    assert.equal(find(d, home).drop, 0.23);
    assert.deepEqual(find(d, direct).reasons, [`Weather warning: ${frost()}.`], 'dates, not "tomorrow"');
    await db.query(`UPDATE farm.alert SET severity = 'high', title = 'Freeze forecast, tomorrow', status = 'ack' WHERE category = 'frost'`);
    d = await farmsOf();
    assert.deepEqual([find(d, direct).level, find(d, direct).reasons], ['needs_attention', [`Serious weather warning: ${frost('Freeze forecast')}.`]], 'seen is still open');
  });
  test('what is over does not count: a closed alert, and a warning whose time has passed', async () => {
    await cropAlert({ status: 'resolved', closed_at: ago(0.5) }); await warning(direct, { end: ago(1) });
    const d = await farmsOf();
    assert.deepEqual([find(d, home).level, find(d, direct).level], ['steady', 'no_recent_reading']);
    assert.ok(!JSON.stringify(d).includes('SECRET NOTE'));
  });
  test('alerts made by other features are not counted', async () => {
    await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title) VALUES ($1,$2,'high','something-else','Other news')`, [owner.tenant, home]);
    assert.equal(find(await farmsOf(), home).level, 'steady');
  });
});

describe('only what the customer\'s own features provide', () => {
  test('without weather warnings, none are counted, and the page says so', async () => {
    await warning(direct); await state('planned', 'weather-alerts');
    const d = await farmsOf();
    assert.equal(find(d, direct).level, 'no_recent_reading');
    assert.deepEqual(d.missing, ['Weather warnings are not available on this account, so none are counted there.']);
  });
  test('without crop alerts, an alert is not counted, but a big confirmed fall counts by itself', async () => {
    await cropAlert(); await state('planned', 'change-alerts');
    let d = await farmsOf();
    assert.equal(find(d, home).level, 'steady');
    assert.deepEqual(d.missing, ['Crop alerts are not available on this account, so none are counted there. A fall in greenness still counts by its size.']);
    await db.query('DELETE FROM farm.observation WHERE zone_id = $1', [pivot]);
    await readings(home, pivot, [20, 0.8], [8, 0.5], [3, 0.5]);
    d = await farmsOf();
    assert.deepEqual([find(d, home).level, find(d, home).drop], ['needs_attention', 0.3]);
    await state('on', 'change-alerts');
    assert.equal(find(await farmsOf(), home).level, 'needs_attention', 'with alerts on, the open alert speaks');
  });
  test('with crop alerts on, the size of a confirmed fall counts: a big one with no alert yet needs attention', async () => {
    // The reviewer's case: 0.85, then 0.35 and 0.33. A fall of 0.52 is not "watch" like a fall of 0.10.
    await db.query('DELETE FROM farm.observation WHERE zone_id = $1', [pivot]);
    await readings(home, pivot, [20, 0.85], [8, 0.35], [3, 0.33]);
    const f = find(await farmsOf(), home);
    assert.deepEqual([f.level, f.drop], ['needs_attention', 0.52]);
    assert.match(f.reasons[0], /fell 0\.52, from 0\.85 .* to 0\.33 .*\. No alert has been raised for it yet\.$/);
    assert.equal(find(await farmsOf(), river).level, 'watch', 'a smaller fall is still one to watch');
  });
  test('a big fall is one to watch when the customer held back on the field: closed, quiet or switched off', async () => {
    await db.query('DELETE FROM farm.observation WHERE zone_id = $1', [pivot]);
    await readings(home, pivot, [20, 0.85], [8, 0.35], [3, 0.33]);
    await cropAlert({ status: 'resolved', closed_at: ago(2), created_at: ago(6) });
    let f = find(await farmsOf(), home);
    assert.deepEqual([f.level, f.reasons[0].endsWith(`An alert for it was closed on ${day(2)}.`)], ['watch', true], f.reasons[0]);
    await db.query('DELETE FROM farm.alert');
    try {
      await db.query(`INSERT INTO farm.zone_rule (zone_id, tenant_id, farm_id, level, quiet_until) VALUES ($1, $2, $3, 'normal', $4::date)`, [pivot, owner.tenant, home, ago(10).toISOString().slice(0, 10)]);
      f = find(await farmsOf(), home);
      assert.deepEqual([f.level, /This field was set to stay quiet until/.test(f.reasons[0])], ['watch', true], f.reasons[0]);
      await db.query(`UPDATE farm.zone_rule SET level = 'off', quiet_until = NULL WHERE zone_id = $1`, [pivot]);
      f = find(await farmsOf(), home);
      assert.deepEqual([f.level, f.reasons[0].endsWith('Alerts are switched off for this field.')], ['watch', true], f.reasons[0]);
      await db.query(`UPDATE farm.zone_rule SET level = 'normal' WHERE zone_id = $1`, [pivot]);
      assert.equal(find(await farmsOf(), home).level, 'needs_attention');
    } finally {
      await db.query('DELETE FROM farm.zone_rule WHERE zone_id = $1', [pivot]);
    }
  });
  test('without greenness readings, fields show none', async () => {
    await state('planned', 'crop-health');
    const d = await farmsOf();
    assert.deepEqual([find(d, home).level, find(d, home).reasons, find(d, river).level], ['no_recent_reading', ['Greenness readings are not available for this farm.'], 'no_recent_reading']);
    assert.match(d.missing[0], /^Greenness readings are not available on this account/);
  });
  test('staff looking at an account see what its plan gives it, no more', async () => {
    await warning(direct);
    assert.equal(find(await farmsOf(admin), direct).level, 'watch');
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'weather-alerts'`);
    const d = await farmsOf(admin);
    assert.equal(find(d, direct).level, 'no_recent_reading'); assert.match(d.missing[0], /^Weather warnings are not available/);
  });
});

describe('rolled up', () => {
  beforeEach(async () => { await cropAlert(); });
  test('by supplier: farms at each level, suppliers with no farms too, and farms with no supplier', async () => {
    const r = await viewer.get('/farm/attention/suppliers'); assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.suppliers.map((s) => [s.name, s.region, s.farms, s.counts]), [
      ['Prairie Grain Cooperative', 'Central Iowa', 1, { needs_attention: 1, watch: 0, no_recent_reading: 0, steady: 0 }],
      ['River Bend Growers', null, 1, { needs_attention: 0, watch: 1, no_recent_reading: 0, steady: 0 }],
      [null, null, 1, { needs_attention: 0, watch: 0, no_recent_reading: 1, steady: 0 }],
      ['Empty Co-op', 'Central Iowa', 0, { needs_attention: 0, watch: 0, no_recent_reading: 0, steady: 0 }],
    ]);
    assert.deepEqual([r.data.suppliers[0].id, r.data.suppliers[0].region_id, r.data.suppliers[2].id], [prairie, iowa, null]);
  });
  test('by sourcing region: farms and suppliers in each, and farms in none', async () => {
    const r = await viewer.get('/farm/attention/regions'); assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.regions.map((x) => [x.name, x.suppliers, x.farms, x.counts]), [
      ['Central Iowa', 2, 1, { needs_attention: 1, watch: 0, no_recent_reading: 0, steady: 0 }],
      [null, 1, 2, { needs_attention: 0, watch: 1, no_recent_reading: 1, steady: 0 }],
      ['Northern Plains', 0, 0, { needs_attention: 0, watch: 0, no_recent_reading: 0, steady: 0 }],
    ]);
    assert.equal(r.data.regions[0].id, iowa);
  });
  test('a farm that is not active is not counted, and every answer says so', async () => {
    await db.query(`UPDATE farm.farm_profile SET status = 'paused' WHERE id = $1`, [river]);
    try {
      const [a, s, g] = (await Promise.all(ROUTES.map((p) => viewer.get(p)))).map((r) => r.data);
      assert.equal(find(a, river), undefined);
      assert.deepEqual(a.missing, ['1 farm is not active (paused or archived) and not counted.']);
      const bendRow = s.suppliers.find((x) => x.id === bend);
      assert.deepEqual([bendRow.farms, bendRow.inactive, s.suppliers.find((x) => x.id === prairie).inactive], [0, 1, 0]);
      assert.deepEqual(g.regions.find((x) => x.id === null)?.inactive ?? null, 1, 'River Bend has no region');
      assert.deepEqual([s.missing, g.missing], [a.missing, a.missing]);
    } finally {
      await db.query(`UPDATE farm.farm_profile SET status = 'active' WHERE id = $1`, [river]);
    }
  });
  test('asked all at once, the three agree', async () => {
    const [a, s, g] = await Promise.all(ROUTES.map((p) => viewer.get(p)));
    const sum = (rows) => rows.reduce((n, x) => n + x.farms, 0);
    assert.deepEqual([a.data.farms.length, sum(s.data.suppliers), sum(g.data.regions)], [3, 3, 3]);
  });
});

describe('who may see it', () => {
  test('another customer sees only their own account', async () => {
    await cropAlert();
    for (const path of ROUTES) {
      const r = await rival.get(path); assert.equal(r.status, 200, r.text);
      for (const no of [home, river, pivot, prairie, iowa, owner.tenant, 'Demo Corn Farm', 'River Bend', 'Central Iowa', 'Center Pivot']) assert.ok(!r.text.includes(no), `${path} leaked ${no}`);
    }
    const d = (await rival.get('/farm/attention')).data;
    assert.deepEqual([d.farms, d.counts], [[], { needs_attention: 0, watch: 0, no_recent_reading: 0, steady: 0 }]);
    assert.deepEqual([(await rival.get('/farm/attention/suppliers')).data.suppliers, (await rival.get('/farm/attention/regions')).data.regions], [[], []]);
  });
  test('everyone in the account can read it, and nobody without an account', async () => {
    for (const who of [owner, manager, viewer, admin]) for (const path of ROUTES) assert.equal((await who.get(path)).status, 200, path);
    for (const path of ROUTES) assert.equal((await raw('GET', path, { pass: await passToken() })).status, 401, path);
  });
  test('there is nothing here to change, and a viewer cannot make the report', async () => {
    for (const path of ROUTES) for (const verb of ['post', 'put', 'del']) assert.equal((await owner[verb](path, {})).status, 404, `${verb} ${path}`);
    assert.equal((await make(viewer)).status, 403);
    assert.equal((await all('SELECT 1 FROM farm.report')).length, 0);
  });
  test('off or out of the plan: refused. Paused: still readable', async () => {
    await state('planned', 'buyer-portfolio');
    for (const path of ROUTES) { const r = await viewer.get(path); assert.deepEqual([r.status, r.json.error, r.json.data], [403, 'feature_not_available', undefined], path); }
    await state('paused', 'buyer-portfolio');
    for (const path of ROUTES) assert.equal((await viewer.get(path)).status, 200, path);
    await state('on', 'buyer-portfolio');
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'buyer-portfolio'`);
    for (const path of ROUTES) assert.equal((await viewer.get(path)).status, 402, path);
  });
});

test('asking twice gives the same answer, and nothing is written: no scores, no alerts, no mail', async () => {
  await cropAlert(); await warning(direct);
  const rows = () => all(`SELECT (SELECT count(*) FROM farm.risk_score)::int AS scores, (SELECT count(*) FROM farm.yield_at_risk)::int AS yields,
    (SELECT count(*) FROM farm.disruption_alert)::int AS disruptions, (SELECT count(*) FROM farm.alert)::int AS alerts,
    (SELECT count(*) FROM farm.report)::int AS reports, (SELECT count(*) FROM email.outbox)::int AS mail`);
  const [was] = await rows();
  const answers = [];
  for (let i = 0; i < 2; i++) for (const path of ROUTES) { const { as_of, ...rest } = (await viewer.get(path)).data; answers.push(JSON.stringify(rest)); }
  assert.deepEqual(answers.slice(0, 3), answers.slice(3));
  assert.deepEqual(await rows(), [was]);
  assert.deepEqual([was.scores, was.yields, was.disruptions], [0, 0, 0], 'the risk and yield tables stay empty');
});

describe('the report', () => {
  test('every field, the most pressing first, with reasons, in the form the report page shows', async () => {
    await cropAlert(); await warning(direct);
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([r.data.farm_id, r.data.title, b.version, b.kind, b.account, b.farms], [null, 'Fields requiring attention', 2, 'attention', 'Demo Buyer Co', 3]);
    assert.deepEqual(b.fields.map((f) => [f.farm, f.name, f.level, f.greenness]), [['Demo Corn Farm', 'Center Pivot A', 'needs_attention', 0.69], ['River Farm', 'East Field', 'watch', 0.58]]);
    assert.match(b.fields[0].reasons[0], /^Open alert since .* greenness fell 0\.23, from 0\.75 to 0\.52/);
    assert.ok(b.fields.every((f) => typeof f.acres === 'number' && f.acres > 0 && f.read_on));
    assert.deepEqual([b.counts, b.wide], [{ needs_attention: 1, watch: 1, no_recent_reading: 0, steady: 0 }, [{ farm: 'Direct Farm', text: `Weather warning: ${frost()}.` }]]);
    assert.deepEqual(b.missing, ['No fields are drawn on Direct Farm, so nothing is measured there.']);
    assert.equal(b.sources.length, 4); assert.ok(b.method.length >= 4);
    assert.equal(r.data.summary, 'Of 2 fields: 1 needing attention, 1 to watch, 0 with no recent reading, 0 steady. 1 note applies to a whole farm, such as a weather warning.');
    assert.equal((await viewer.get('/farm/reports')).data[0].kind, 'attention');
  });
  test('no ids, people, notes or supplier names inside, and a shared link opens it', async () => {
    await cropAlert();
    const r = await make(manager); assert.equal(r.status, 201, r.text);
    const text = JSON.stringify(r.data.sections);
    for (const no of [home, river, pivot, east, prairie, owner.tenant, manager.id, 'SECRET NOTE', '@demo-buyer', 'Prairie Grain', 'River Bend', 'Central Iowa']) assert.ok(!text.includes(no), no);
    const s = await owner.post(`/farm/reports/${r.data.id}/share`, {}); assert.ok(s.data?.token, s.text);
    const open = await raw('POST', '/shared/report', { pass: await passToken(), body: { token: s.data.token } });
    assert.deepEqual([open.status, open.data.sections.kind, open.data.sections.fields.length], [200, 'attention', 2]);
  });
  test('it is always about the day it is made: a past period is refused, not answered with today\'s farms', async () => {
    await cropAlert();
    // The reviewer's case: a period that ended 300 days ago, before these farms existed.
    for (const end of [300, 5, 1.5]) {
      const r = await make(owner, { period: { start: ago(end + 30).toISOString(), end: ago(end).toISOString() } });
      assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report'], `ended ${end} days ago`);
    }
    assert.equal((await all('SELECT 1 FROM farm.report')).length, 0, 'nothing made');
    assert.equal((await all(`SELECT 1 FROM billing.credit_hold WHERE tenant_id = $1 AND used > 0`, [owner.tenant])).length, 0, 'nothing charged');
    for (const end of [0, 0.5, -30]) {
      const r = await make(owner, { period: { start: ago(Math.max(end, 0) + 30).toISOString(), end: ago(end).toISOString() } }); assert.equal(r.status, 201, r.text);
      assert.ok(Math.abs(Date.parse(r.data.sections.as_of) - Date.now()) < 60_000, `as of now, for a period ending ${end} days ago`);
      assert.equal(r.data.sections.fields[0].level, 'needs_attention', 'today\'s open alert');
    }
  });
  test('bad input is refused', async () => {
    for (const body of [{ period: { start: ago(1).toISOString(), end: ago(5).toISOString() } }, { period: { start: ago(900).toISOString(), end: ago(1).toISOString() } }]) {
      assert.equal((await make(owner, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await owner.post('/farm/reports/schedule', { report_type: 'attention', cadence: 'weekly', farm_id: home })).status, 400, 'it is about the whole account');
    const odd = await make(owner, { input: { level: 'steady', tenant_id: rival.tenant }, farm_id: river });
    assert.deepEqual([odd.status, odd.data.farm_id, odd.data.sections.fields.length], [201, null, 2], 'nothing in the request changes what it covers');
  });
  test('nothing to report makes nothing and costs nothing', async () => {
    const r = await make(rival);
    assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']);
    assert.equal((await all('SELECT 1 FROM farm.report WHERE tenant_id = $1', [rival.tenant])).length, 0);
    assert.equal((await all(`SELECT 1 FROM billing.credit_hold WHERE tenant_id = $1 AND used > 0`, [rival.tenant])).length, 0);
  });
  test('switched off or paused, or without the alerts it depends on: no new report, old ones stay readable', async () => {
    const old = await make(); assert.equal(old.status, 201, old.text);
    for (const [s, id] of [['planned', 'report.attention'], ['paused', 'report.attention'], ['planned', 'change-alerts']]) {
      await state(s, id);
      assert.equal((await make()).status, 403, `${id} ${s}`);
      await state('on', id);
    }
    await state('paused', 'report.attention');
    assert.equal((await viewer.get(`/farm/reports/${old.data.id}`)).data.sections.kind, 'attention');
    assert.equal((await all('SELECT 1 FROM farm.report')).length, 1);
  });
  test('a schedule makes it for the whole account, with nobody signed in', async () => {
    await cropAlert();
    const plan = await owner.post('/farm/reports/schedule', { report_type: 'attention', cadence: 'weekly' }); assert.equal(plan.status, 201, plan.text);
    assert.equal(await runDueSchedules(), 1);
    const [made] = await all(`SELECT farm_id, type, sections FROM farm.report WHERE tenant_id = $1`, [owner.tenant]);
    assert.deepEqual([made.farm_id, made.type, made.sections.kind, made.sections.fields[0].level], [null, 'scheduled', 'attention', 'needs_attention']);
  });
});
