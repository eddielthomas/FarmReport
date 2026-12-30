// The radar scans and their reports, through the real adapters, the real scan engine and
// the real /api/v1 router, against a stand-in gateway that checks the signed farm claim
// the way the real one is described to (relay-rf2.test.mjs). The app runs in this process;
// the harness's own API process has no claim key, so it stands for "not connected yet".
// Every reading here is made up. Notes: docs/features/scan-radar.md.
//
//   node scripts/dev/test.mjs --features scan-radar tests/integration/scan-radar.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';

delete process.env.SCAN_ADAPTERS;   // the real adapters, never the stand-in
const harness = await import('./harness.mjs');
const { start, stop, login, fakePort, square, raw } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const GW_PORT = fakePort(1); const APP_PORT = fakePort(2);
const KEY = 'scan-radar-claim-key';

const RADAR = ['scan.radar', 'report.flood', 'report.allweather'];
const CAPS = ['scan.radar', 'scan.lband', 'reports', 'report.flood', 'report.allweather', 'scan.optical', 'crop-health'];
const DAY = 86_400_000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const D3 = iso(3 * DAY); const D9 = iso(9 * DAY);   // the same passes, sent twice

// --- the stand-in gateway ---------------------------------------------------------------
const sign = (tenant, method, path, ts) => createHmac('sha256', KEY).update(['v1', ts, tenant, method, path].join('\n')).digest('hex');
const gw = { calls: [], features: [], status: 200, schema: 'farm.signal.v1' };
function verify(req, path) {
  const tenant = req.headers['x-farm-tenant']; const [v, ts, mac] = String(req.headers['x-farm-claim'] ?? '').split(':');
  if (!tenant || v !== 'v1' || !mac) return 'missing';
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return 'expired';
  return mac === sign(tenant, req.method, path, ts) ? null : 'bad_signature';
}
const gwServer = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const u = new URL(req.url, 'http://x');
    const call = { path: u.pathname, query: Object.fromEntries(u.searchParams), tenant: req.headers['x-farm-tenant'], auth: req.headers.authorization, verdict: verify(req, u.pathname) };
    gw.calls.push(call);
    if (call.verdict) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ detail: call.verdict })); }
    if (u.pathname !== '/api/farm/signals-by-bbox') { res.writeHead(404); return res.end(); }
    res.writeHead(gw.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(gw.status === 200 ? { type: 'FeatureCollection', schema: gw.schema, count: gw.features.length, features: gw.features } : { detail: 'internal error at 10.0.0.5:5432' }));
  });
});

// A made-up farm.signal.v1 feature as the draft contract describes it.
function feat(measurement, value, { tier = 'T1', at = iso(3 * DAY), ...radar } = {}) {
  const lband = measurement.startsWith('lband.');
  return {
    type: 'Feature', geometry: null,
    properties: {
      measurement, value, acquiredAt: at, sceneId: `SCENE-${measurement}-${at.slice(0, 10)}`, tier,
      radar: {
        contract: lband ? 'farm.lband.v0-draft' : 'farm.radar.v0-draft', origin: 'observed', unit: undefined, sigma: lband ? 0.04 : 0.03,
        mission: lband ? 'SAOCOM-1' : 'Sentinel-1', sensor: 'SAR', band: lband ? 'L' : 'C', pass: 'descending', relativeOrbit: 12,
        provider: lband ? 'CONAE' : 'Copernicus', collection: lband ? 'saocom-l3-sm' : 'sentinel-1-grd',
        nativeResolutionM: lband ? 100 : 20, scaleM: lband ? 200 : 20, looks: 30, coverage: 1,
        ...(measurement.includes('change') ? { reference: { from: iso(20 * DAY), to: iso(15 * DAY) } } : {}),
        ...radar,
      },
    },
  };
}

// --- the app, in this process ---------------------------------------------------------
let handleV1; let startScan;
const appServer = http.createServer(async (req, res) => {
  try { if (!(await handleV1(req, res))) { res.writeHead(404); res.end(); } } catch (err) { res.writeHead(500); res.end(String(err)); }
});
async function call(who, method, path, body) {
  const headers = { authorization: `Bearer ${who.token}`, 'x-tenant-id': who.tenant, 'x-access-pass': who.pass };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`http://127.0.0.1:${APP_PORT}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, data: json?.data, text };
}
const listen = (s, p) => new Promise((r) => { s.listen(p, '127.0.0.1', r); });
const close = (s) => new Promise((r) => { s.closeAllConnections(); s.close(r); });
const scan = async (who, id, farmId) => {
  const r = await startScan({ tenant: { id: who.tenant } }, id, farmId);
  return r.done ? { ...r, result: await r.done } : r;
};
const stored = (farmId, scanId) => db.query(
  `SELECT measurement, value::float8 AS value, unit, acquired_at, props, zone_id FROM farm.observation WHERE farm_id = $1 AND props->>'scan' = $2 ORDER BY acquired_at, measurement`, [farmId, scanId]);
const setState = (ids, state) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [state, ids]);

let owner; let viewer; let rival; let farm; let bigZone; let tinyZone; let rivalFarm;

before(async () => {
  await listen(gwServer, GW_PORT);
  await start();
  // Only this process talks to the stand-in gateway; the harness's API process keeps no claim key.
  process.env.ALPHAGEO_GATEWAY_ORIGIN = `http://127.0.0.1:${GW_PORT}`;
  process.env.ALPHAGEO_HARVEST_TOKEN = 'scan-radar-token';
  process.env.ALPHAGEO_FARM_CLAIM_KEY = KEY;
  delete process.env.ALPHAGEO_GATEWAY_BASIC;
  ({ handleV1 } = await import('../../api/v1/index.mjs'));
  ({ startScan } = await import('../../api/v1/farm/scans/engine.mjs'));
  await listen(appServer, APP_PORT);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  [owner, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  // A farm of our own with a large zone and one smaller than a 100 m square.
  const f = await one(`INSERT INTO farm.farm_profile (tenant_id, name, status) VALUES ($1, 'Radar Test Farm', 'active') RETURNING id`, [owner.tenant]);
  farm = f.id;
  bigZone = (await one(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'River bottom', 'crop', ST_GeomFromGeoJSON($3)::geography) RETURNING id`, [owner.tenant, farm, JSON.stringify(square(-93.3, 42, 0.004))])).id;
  tinyZone = (await one(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Corner', 'crop', ST_GeomFromGeoJSON($3)::geography) RETURNING id`, [owner.tenant, farm, JSON.stringify(square(-93.31, 42, 0.0005))])).id;
  const rf = await one(`INSERT INTO farm.farm_profile (tenant_id, name, status) VALUES ($1, 'Rival Farm', 'active') RETURNING id`, [rival.tenant]);
  rivalFarm = rf.id;
  await db.query(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'R', 'crop', ST_GeomFromGeoJSON($3)::geography)`, [rival.tenant, rivalFarm, JSON.stringify(square(-94, 41, 0.004))]);
});
after(async () => { await close(appServer); await stop(); await close(gwServer); });
beforeEach(() => { gw.calls.length = 0; gw.features = []; gw.status = 200; gw.schema = 'farm.signal.v1'; });

describe('shipped built, still planned', () => {
  test('the four rows are built, planned, and say they wait for the gateway', async () => {
    const { rows } = await db.query(`SELECT id, built, state, summary, limits_text FROM platform.capability WHERE id = ANY($1) ORDER BY id`, [['scan.radar', 'scan.lband', 'report.flood', 'report.allweather']]);
    assert.equal(rows.length, 4);
    for (const r of rows) {
      assert.deepEqual([r.id, r.built, r.state], [r.id, true, 'planned']);
      assert.match(r.summary, /not connected yet/);
      assert.match(r.limits_text, /^Not available yet/);
    }
  });
  test('the migrations run twice change nothing, and never switch anything on', async () => {
    const before_ = (await db.query(`SELECT id, built, state, summary, limits_text FROM platform.capability WHERE id = ANY($1) ORDER BY id`, [CAPS])).rows;
    for (const f of ['685_feat_scan-radar.sql', '686_feat_scan-radar__reports.sql']) await db.query(readFileSync(new URL(`../../api/v1/db/sql/${f}`, import.meta.url), 'utf8'));
    assert.deepEqual((await db.query(`SELECT id, built, state, summary, limits_text FROM platform.capability WHERE id = ANY($1) ORDER BY id`, [CAPS])).rows, before_);
  });
});

describe('switched off', () => {
  test('every route is refused, no scan starts, and the gateway is never asked', async () => {
    for (const path of [`/farm/farms/${farm}/scan-radar`, `/farm/farms/${farm}/scan-lband`]) {
      const r = await call(owner, 'GET', path);
      assert.deepEqual([r.status, r.json?.error], [403, 'feature_not_available'], path);
    }
    for (const type of ['flood', 'allweather']) assert.equal((await call(owner, 'POST', '/farm/reports/generate', { farm_id: farm, type })).status, 403);
    gw.features = [feat('radar.water_fraction', 0.3)];
    for (const id of ['scan.radar', 'scan.lband']) assert.equal((await scan(owner, id, farm)).state, 'not_available');
    assert.equal(gw.calls.length, 0);
    assert.equal((await stored(farm, 'scan.radar')).rows.length, 0);
  });
  test('switched on only here, in this throwaway database', async () => {
    await setState(CAPS, 'on');
    assert.equal((await one(`SELECT count(*)::int AS n FROM platform.capability WHERE id = ANY($1) AND state = 'on'`, [CAPS])).n, CAPS.length);
  });
});

describe('not connected yet', () => {
  test('without the claim key the panel says not available, and shows no reading', async () => {
    // The harness's own API process: same database, gateway not set up for farm calls.
    const r = await raw('GET', `/farm/farms/${farm}/scan-radar`, owner);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.connected, r.data.not_available, r.data.draft], [false, 'not_connected', true]);
    assert.ok(r.data.zones.every((z) => z.water === null && z.change === null && z.backscatter === null && z.history.length === 0));
    const l = await raw('GET', `/farm/farms/${farm}/scan-lband`, owner);
    assert.deepEqual([l.status, l.data.connected], [200, false]);
  });
});

describe('a radar scan through the relay', () => {
  test('asks for this customer, signed, and stores only honest readings', async () => {
    gw.features = [
      feat('radar.water_fraction', 0.3, { at: D3 }),                                  // T1: stored, shown
      feat('radar.water_fraction', 0.4, { at: D9, tier: 'DEV' }),                     // DEV: stored, shown only labelled
      feat('radar.water_fraction', 0.5, { at: iso(5 * DAY), origin: 'simulated' }),  // never stored
      feat('radar.water_fraction', null, { at: iso(6 * DAY) }),                      // missing: never a zero
      feat('radar.water_fraction', 0.2, { at: iso(7 * DAY), sigma: null }),          // no uncertainty
      feat('radar.water_fraction', 1.7, { at: iso(8 * DAY) }),                       // impossible
      feat('radar.water_fraction', 0.2, { at: iso(10 * DAY), contract: 'farm.radar.v9' }),
      feat('radar.backscatter_change_db', -4.2, { at: D3, sigma: 0.4 }),               // a change, against its reference
      { type: 'Feature', properties: { measurement: 'leak.risk', value: 0.9 } },      // not this scan's
    ];
    const r = await scan(owner, 'scan.radar', farm);
    assert.equal(r.state, 'started');
    assert.equal(r.result.status, 'complete');
    assert.equal(gw.calls.length, 2, 'one call per zone');
    for (const c of gw.calls) {
      assert.deepEqual([c.path, c.verdict, c.tenant, c.auth], ['/api/farm/signals-by-bbox', null, owner.tenant, 'Bearer scan-radar-token']);
      assert.equal(c.query.contract, 'farm.radar.v0-draft');
      assert.deepEqual(c.query.type.split(',').sort(), ['radar.backscatter_change_db', 'radar.change_fraction', 'radar.water_fraction']);
      assert.match(c.query.bbox, /^-?\d+(\.\d+)?,-?\d+(\.\d+)?,-?\d+(\.\d+)?,-?\d+(\.\d+)?$/);
      assert.ok(c.query.from && c.query.to);
      assert.equal(c.query.tenant_id, undefined);
    }
    const { rows } = await stored(farm, 'scan.radar');
    assert.equal(rows.length, 6, 'three readings for each of the two zones');
    assert.ok(rows.every((o) => o.props.origin === 'observed' && o.props.sigma > 0 && Number.isFinite(o.value)));
    assert.deepEqual([...new Set(rows.map((o) => `${o.measurement}:${o.value}:${o.props.tier}`))].sort(),
      ['radar_backscatter_change:-4.2:T1', 'radar_water_fraction:0.3:T1', 'radar_water_fraction:0.4:DEV']);
    const run = await one(`SELECT status, result_summary FROM farm.scan WHERE farm_id = $1 AND source = 'scan.radar' ORDER BY started_at DESC LIMIT 1`, [farm]);
    assert.equal(run.status, 'complete');
    assert.equal(run.result_summary.readings, 6);
    assert.equal(run.result_summary.withheld, 10);
  });
  test('running twice changes nothing', async () => {
    gw.features = [feat('radar.water_fraction', 0.3, { at: D3 }), feat('radar.water_fraction', 0.4, { at: D9, tier: 'DEV' }), feat('radar.backscatter_change_db', -4.2, { at: D3, sigma: 0.4 })];
    const before_ = (await stored(farm, 'scan.radar')).rows;
    await db.query(`UPDATE farm.scan SET started_at = started_at - interval '1 day' WHERE farm_id = $1`, [farm]);
    const r = await scan(owner, 'scan.radar', farm);
    assert.equal(r.result.status, 'complete');
    const after_ = (await stored(farm, 'scan.radar')).rows;
    assert.deepEqual(after_.map((o) => [o.measurement, o.value, o.zone_id, o.acquired_at.toISOString()]), before_.map((o) => [o.measurement, o.value, o.zone_id, o.acquired_at.toISOString()]));
  });
  test('a gateway that fails stores nothing, charges nothing, and shows nothing internal', async () => {
    gw.status = 500;
    await db.query(`UPDATE farm.scan SET started_at = started_at - interval '1 day' WHERE farm_id = $1`, [farm]);
    const r = await scan(owner, 'scan.radar', farm);
    assert.equal(r.result.status, 'failed');
    assert.equal(r.result.credits, 0);
    const run = await one(`SELECT error, result_summary FROM farm.scan WHERE farm_id = $1 AND source = 'scan.radar' ORDER BY started_at DESC LIMIT 1`, [farm]);
    assert.equal(run.error, 'gateway_upstream_refused');
    assert.doesNotMatch(JSON.stringify(run), /10\.0\.0\.5|5432|127\.0\.0\.1/);
  });
  test('an answer that is not farm.signal.v1 is not read', async () => {
    gw.schema = 'farm.twin.v1';
    gw.features = [feat('radar.water_fraction', 0.9, { at: iso(2 * DAY) })];
    await db.query(`UPDATE farm.scan SET started_at = started_at - interval '1 day' WHERE farm_id = $1`, [farm]);
    const r = await scan(owner, 'scan.radar', farm);
    assert.equal(r.result.status, 'failed');
    assert.ok(!(await stored(farm, 'scan.radar')).rows.some((o) => o.value === 0.9));
  });
});

describe('what the radar panel shows', () => {
  test('a reading below T1 only with "Not yet qualified"; nothing simulated or missing', async () => {
    const r = await call(owner, 'GET', `/farm/farms/${farm}/scan-radar`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.connected, r.data.not_available, r.data.contract], [true, null, 'farm.radar.v0-draft']);
    const z = r.data.zones.find((x) => x.zone_id === bigZone);
    assert.equal(z.water.value, 0.3); assert.equal(z.water.sigma, 0.03); assert.equal(z.water.label, null);
    assert.equal(z.backscatter.value, -4.2); assert.ok(z.backscatter.reference_from);
    const dev = z.history.find((h) => h.tier === 'DEV');
    assert.equal(dev.value, 0.4);
    assert.equal(dev.label.words, 'Not yet qualified');
    for (const zone of r.data.zones) for (const h of [zone.water, zone.change, zone.backscatter, ...zone.history].filter(Boolean)) {
      assert.ok(h.qualified || h.label?.words === 'Not yet qualified', JSON.stringify(h));
      assert.ok(h.sigma > 0 && Number.isFinite(h.value));
    }
    assert.doesNotMatch(r.text, /simulated|0\.5,/);
  });
  test('a reading stored by mistake as simulated is still never shown', async () => {
    await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at, props)
      VALUES ($1, $2, $3, 'sim-test', 'radar_water_fraction', 0.77, 'fraction', 'satellite', now() - interval '1 day', '{"scan":"scan.radar","origin":"simulated","sigma":0.01,"tier":"T2"}')`, [owner.tenant, farm, bigZone]);
    const r = await call(owner, 'GET', `/farm/farms/${farm}/scan-radar`);
    assert.doesNotMatch(r.text, /0\.77/);
    await db.query(`DELETE FROM farm.observation WHERE external_id = 'sim-test'`);
  });
});

describe('soil moisture under crops', () => {
  test('never finer than supported, never NISAR before its fix, never a zone under one 100 m square', async () => {
    gw.features = [
      feat('lband.soil_moisture', 0.27, { at: iso(2 * DAY) }),                              // 200 m, T1: shown on the big zone
      feat('lband.soil_moisture', 0.31, { at: iso(4 * DAY), scaleM: 30, minScaleM: 10 }),    // 30 m: never
      feat('lband.soil_moisture', 0.22, { at: '2026-12-20T10:00:00Z', mission: 'NISAR' }),    // before the fix: never
      feat('lband.soil_moisture', 0.24, { at: iso(60_000), mission: 'NISAR', tier: 'DEV' }), // after the fix: stored, labelled
    ];
    const r = await scan(owner, 'scan.lband', farm);
    assert.equal(r.result.status, 'complete');
    assert.equal(gw.calls[0].query.contract, 'farm.lband.v0-draft');
    const { rows } = await stored(farm, 'scan.lband');
    assert.deepEqual([...new Set(rows.map((o) => o.value))].sort(), [0.24, 0.27]);
    assert.ok(rows.every((o) => o.props.scale_m >= 100 && o.props.min_scale_m === 100));

    const v = await call(owner, 'GET', `/farm/farms/${farm}/scan-lband`);
    assert.equal(v.status, 200, v.text);
    const big = v.data.zones.find((z) => z.zone_id === bigZone);
    const tiny = v.data.zones.find((z) => z.zone_id === tinyZone);
    assert.ok(big.acres > v.data.min_acres && tiny.acres < v.data.min_acres);
    assert.equal(big.moisture.unit, 'm3/m3');
    assert.ok(big.history.some((h) => h.value === 0.24 && h.label?.words === 'Not yet qualified'));
    assert.deepEqual([tiny.moisture, tiny.none, tiny.history.length], [null, 'zone_too_small', 0], 'stored, but never shown for a zone this small');
    assert.doesNotMatch(v.text, /0\.31|0\.22/);
    assert.doesNotMatch(v.text, /irrigation[\s-]*detect/i);
  });
});

describe('the flood and all-weather reports', () => {
  test('flood: by date, with uncertainty, unqualified listed but not counted', async () => {
    const r = await call(owner, 'POST', '/farm/reports/generate', { farm_id: farm, type: 'flood', period: { start: iso(30 * DAY), end: iso(0) } });
    assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.equal(b.kind, 'flood');
    const z = b.zones.find((x) => x.name === 'River bottom');
    assert.deepEqual(z.passes.map((p) => [p.share, p.qualified]), [[0.4, false], [0.3, true]]);
    assert.equal(z.passes[0].label.words, 'Not yet qualified');
    assert.ok(z.passes[1].acres_low < z.passes[1].acres && z.passes[1].acres < z.passes[1].acres_high);
    assert.match(b.highlights[0], /^River bottom: standing water on 1 of 1 qualified passes/);
    assert.ok(b.sources.some((s) => /Sentinel-1/.test(s)) && b.sources.some((s) => /farm\.radar\.v0-draft/.test(s)));
    assert.doesNotMatch(JSON.stringify(b), new RegExp(`${owner.tenant}|${bigZone}|${farm}`), 'no ids in a report');
  });
  test('all-weather: radar change inside the gaps between clear crop-health passes', async () => {
    for (const [days, value] of [[25, 0.7], [1, 0.72]]) {
      await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
        VALUES ($1, $2, $3, $4, 'ndvi', $5, 'index', 'satellite', now() - ($6 || ' days')::interval)`, [owner.tenant, farm, bigZone, `ndvi-test-${days}`, value, String(days)]);
    }
    const r = await call(owner, 'POST', '/farm/reports/generate', { farm_id: farm, type: 'allweather', period: { start: iso(30 * DAY), end: iso(0) } });
    assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.equal(b.optical, true);
    const gap = b.zones.find((x) => x.name === 'River bottom').gaps.find((g) => g.passes.length);
    assert.ok(gap.days > 10);
    assert.equal(gap.passes[0].measurement, 'backscatter');
    assert.equal(gap.passes[0].state, 'changed');
    assert.match(b.highlights[0], /^River bottom: radar saw change on/);
  });
  test('a farm with no radar readings has nothing to report and is charged nothing', async () => {
    const empty = await one(`INSERT INTO farm.farm_profile (tenant_id, name, status) VALUES ($1, 'Quiet Farm', 'active') RETURNING id`, [owner.tenant]);
    for (const type of ['flood', 'allweather']) {
      const r = await call(owner, 'POST', '/farm/reports/generate', { farm_id: empty.id, type });
      assert.deepEqual([r.status, r.json?.error], [422, 'nothing_to_report'], type);
    }
  });
});

describe('who may see what', () => {
  test('another customer gets 404 on every route and report', async () => {
    for (const path of [`/farm/farms/${farm}/scan-radar`, `/farm/farms/${farm}/scan-lband`]) assert.equal((await call(rival, 'GET', path)).status, 404, path);
    for (const type of ['flood', 'allweather']) assert.equal((await call(rival, 'POST', '/farm/reports/generate', { farm_id: farm, type })).status, 404);
    // and our customer cannot read theirs
    assert.equal((await call(owner, 'GET', `/farm/farms/${rivalFarm}/scan-radar`)).status, 404);
  });
  test('a viewer reads but cannot make reports', async () => {
    assert.equal((await call(viewer, 'GET', `/farm/farms/${farm}/scan-radar`)).status, 200);
    assert.equal((await call(viewer, 'POST', '/farm/reports/generate', { farm_id: farm, type: 'flood' })).status, 403);
  });
  test('bad ids are refused', async () => {
    for (const id of ['not-a-farm', '1', `${farm}x`]) assert.ok([400, 404].includes((await call(owner, 'GET', `/farm/farms/${id}/scan-radar`)).status), id);
  });
  test('paused: what is stored stays readable, and no new scan starts', async () => {
    await setState(RADAR, 'paused');
    try {
      const r = await call(owner, 'GET', `/farm/farms/${farm}/scan-radar`);
      assert.equal(r.status, 200);
      assert.equal(r.data.zones.find((z) => z.zone_id === bigZone).water.value, 0.3);
      gw.calls.length = 0;
      assert.equal((await scan(owner, 'scan.radar', farm)).state, 'not_available');
      assert.equal(gw.calls.length, 0);
    } finally { await setState(RADAR, 'on'); }
  });
});
