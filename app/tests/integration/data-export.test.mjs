// Account owners take their data away: who may, what is in the files, what a limit does
// to them, and what is written down about each download.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { readTable, wouldRun } from '../fixtures/data-export-read.mjs';

process.env.DATA_EXPORT_MAX_ROWS = '12';   // the API's limit, low enough to go over with a handful of rows
const harness = await import('./harness.mjs');
const { start, stop, login, raw, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
const { cropHealthByZone } = await import('../../api/v1/farm/kit.mjs');
const { build, counts } = await import('../../api/v1/farm/features/data-export/files.mjs');

// The last two are the Twin Studio's (tests/integration/data-export-twins.test.mjs). This file
// runs with the twin store loaded or not: here there are no twins, so they are empty either way.
const FILES = ['farms.geojson', 'parcels.geojson', 'zones.geojson', 'greenness-readings.csv', 'alerts.csv', 'reports.csv', 'twins.geojson', 'scan-jobs.csv'];
const ZIP = 'everything.zip';
const ROOMY = { rows: 100_000, bytes: 16 * 1024 * 1024 };
const RISKY_FARM = '+Farm "North", east';
const RISKY_ZONE = '=HYPERLINK("http://evil.example","x")';
const day = (n) => new Date(Date.UTC(2026, 5, 1 + n, 16, 50));

let owner; let manager; let viewer; let staff; let rival;
let farm; let zone; let parcel; let farm2; let zone2; let rivalFarm;

// --- asking the API ------------------------------------------------------------------
// '' is the list; anything else is a file. The body is kept as bytes: a zip is not text.
async function get(who, name, { tenant = who.tenant, query = '', method = 'GET' } = {}) {
  const headers = { authorization: `Bearer ${who.token}`, 'x-access-pass': who.pass };
  if (tenant) headers['x-tenant-id'] = tenant;
  const r = await fetch(`http://127.0.0.1:${harness.PORT}/api/v1/farm/data-export${name ? `/${name}` : ''}${query}`, { method, headers, signal: AbortSignal.timeout(30_000) });
  const bytes = Buffer.from(await r.arrayBuffer());
  const text = bytes.toString('utf8');
  let json = null; try { json = JSON.parse(text); } catch { /* a file */ }
  return {
    status: r.status, headers: r.headers, bytes, text, json, error: r.status === 200 ? null : json?.error,
    name: /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? null,
    contents: JSON.parse(r.headers.get('x-export-contents') ?? 'null'),
  };
}
const table = async (who, name) => { const r = await get(who, name); assert.equal(r.status, 200, r.text); return readTable(r.text); };
const shapes = async (who, name) => { const r = await get(who, name); assert.equal(r.status, 200, r.text); return JSON.parse(r.text); };

// What was written to the audit log for one account since this test began. It is written after the answer.
let since;
async function audited(action, atLeast, tenant = owner.tenant) {
  const read = () => all(
    `SELECT actor_id, actor_email, resource, resource_id, payload FROM iam.audit_event
      WHERE tenant_id = $1 AND action = $2 AND created_at >= $3 ORDER BY resource_id`, [tenant, action, since]);
  for (let i = 0; i < 60; i++) {
    const rows = await read();
    if (rows.length >= atLeast) return rows;
    await new Promise((r) => { setTimeout(r, 50); });
  }
  return read();
}
const settle = () => new Promise((r) => { setTimeout(r, 400); });   // long enough for a log line that should not come

// --- putting data in -----------------------------------------------------------------
const addFarm = (tenant, name, outline = null) => one(
  `INSERT INTO farm.farm_profile (tenant_id, name, boundaries)
   VALUES ($1, $2, CASE WHEN $3::text IS NULL THEN NULL ELSE ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($3::text), 4326))::geography END) RETURNING id`,
  [tenant, name, outline ? JSON.stringify(outline) : null]);
const addZone = (tenant, farmId, name, outline) => one(
  `INSERT INTO farm.zone (tenant_id, farm_id, name, type, intent, geom)
   VALUES ($1, $2, $3, 'crop', '{"alertSensitivity":"medium"}', ST_SetSRID(ST_GeomFromGeoJSON($4::text), 4326)::geography) RETURNING id`,
  [tenant, farmId, name, JSON.stringify(outline)]);
const addReading = (tenant, farmId, zoneId, n, value, { props = {}, cloud = null, scene = null, collection = 'sentinel-2-l2a', measurement = 'ndvi' } = {}) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, cloud_pct, source_type, collection, scene_id, acquired_at, props)
   VALUES ($1, $2, $3, $4, $5, $6, 'index', $7, 'satellite', $8, $9, $10, $11::jsonb)`,
  [tenant, farmId, zoneId, `${measurement}:${zoneId}:${n}`, measurement, value, cloud, collection, scene, day(n), JSON.stringify(props)]);
const addAlert = (tenant, farmId, n, a = {}) => one(
  `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, evidence, status, close_reason, close_note, closed_at, created_at)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13) RETURNING id`,
  [tenant, farmId, a.zone ?? null, a.severity ?? 'medium', a.category ?? 'frost', a.title ?? `Alert ${n}`, a.summary ?? null, JSON.stringify(a.evidence ?? {}),
    a.status ?? 'open', a.reason ?? null, a.note ?? null, a.closed ?? null, day(n)]);
const addReport = (tenant, farmId, n, r = {}) => one(
  `INSERT INTO farm.report (tenant_id, farm_id, type, title, period_start, period_end, status, summary, sections, created_at)
   VALUES ($1, $2, $3, $4, $5, $6, 'final', $7, $8::jsonb, $9) RETURNING id`,
  [tenant, farmId, r.type ?? 'on-demand', r.title ?? `Report ${n}`, r.from ?? null, r.to ?? null, r.summary ?? null, JSON.stringify({ version: 2, kind: r.kind ?? 'field' }), day(n)]);

let alertA; let alertB; let reportA; let reportB;

before(async () => {
  await start();
  [owner, manager, viewer, staff, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'),
    login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  ({ id: farm } = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]));
  ({ id: zone } = await one('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]));
  ({ id: parcel } = await one('SELECT id FROM farm.parcel WHERE farm_id = $1', [farm]));
});
after(stop);

// Every test starts from the same two accounts.
beforeEach(async () => {
  const both = [owner.tenant, rival.tenant];
  for (const t of ['farm.report', 'farm.alert', 'farm.observation']) await db.query(`DELETE FROM ${t} WHERE tenant_id = ANY($1)`, [both]);
  await db.query('DELETE FROM farm.farm_profile WHERE tenant_id = ANY($1) AND id <> $2', [both, farm]);
  await db.query('DELETE FROM farm.zone WHERE farm_id = $1 AND id <> $2', [farm, zone]);
  // The audit log cannot be deleted from, so each test reads only what was written after it began.
  ({ at: since } = await one('SELECT clock_timestamp() AS at'));

  // Ours: a second farm with nothing drawn, and names a spreadsheet would run.
  ({ id: farm2 } = await addFarm(owner.tenant, RISKY_FARM));
  ({ id: zone2 } = await addZone(owner.tenant, farm, RISKY_ZONE, square(-93.69, 42.0)));
  await addReading(owner.tenant, farm, zone, 0, 0.7, { props: { p10: 0.6, p90: 0.8 }, cloud: 2.5, scene: 'S2A_0' });
  await addReading(owner.tenant, farm, zone, 5, 0.4, { props: { p10: 0.3, p90: 0.5 }, cloud: 0, scene: 'S2A_5' });      // haze: the next pass is back up
  await addReading(owner.tenant, farm, zone, 10, 0.72, { props: { p10: 0.6, p90: 0.8 }, cloud: 1, scene: 'S2A_10' });
  await addReading(owner.tenant, farm, zone, 15, 0.5, { collection: null });                                             // a drop nothing has confirmed, and little else known
  await addReading(owner.tenant, farm, zone2, 0, -0.05, { props: { p10: -0.1, p90: 0.02 }, cloud: 12, scene: 'S2A_0' });
  await addReading(owner.tenant, farm, zone, 3, 0.9, { measurement: 'evi' });   // not greenness
  await addReading(owner.tenant, farm, null, 4, 0.33);                           // a reading whose zone was removed
  ({ id: alertA } = await addAlert(owner.tenant, farm, 20, { zone, severity: 'high', category: 'greenness-drop', title: 'Greenness fell in Center Pivot A',
    summary: 'It fell by 0.20, on two passes.', evidence: { drop: 0.2 }, status: 'resolved', reason: 'false_alarm', note: '-2+3 was a typo', closed: day(22) }));
  ({ id: alertB } = await addAlert(owner.tenant, farm2, 30, { title: 'Frost is forecast', status: 'ack' }));
  ({ id: reportA } = await addReport(owner.tenant, farm, 40, { title: 'Field report', from: day(0), to: day(30), summary: '@risk: none' }));
  ({ id: reportB } = await addReport(owner.tenant, null, 41, { title: '+Portfolio', type: 'scheduled', kind: 'attention' }));

  // Theirs.
  ({ id: rivalFarm } = await addFarm(rival.tenant, 'Rival Ranch', square(-93.1, 42.1)));
  const { id: rivalZone } = await addZone(rival.tenant, rivalFarm, 'Rival zone', square(-93.1, 42.1));
  await addReading(rival.tenant, rivalFarm, rivalZone, 0, 0.61);
  await addAlert(rival.tenant, rivalFarm, 1, { title: 'Rival alert' });
  await addReport(rival.tenant, rivalFarm, 2, { title: 'Rival report' });
});

describe('who may download', () => {
  test('an owner is told what there is, and the limits', async () => {
    const r = await get(owner, '');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.data, {
      files: [{ file: 'farms.geojson', total: 2 }, { file: 'parcels.geojson', total: 1 }, { file: 'zones.geojson', total: 2 },
        { file: 'greenness-readings.csv', total: 5 }, { file: 'alerts.csv', total: 2 }, { file: 'reports.csv', total: 2 },
        { file: 'twins.geojson', total: 0 }, { file: 'scan-jobs.csv', total: 0 }],
      zip: ZIP, limits: { rows: 12, megabytes: 16 },
    });
  });
  test('an owner gets every file, and the zip', async () => {
    for (const name of [...FILES, ZIP]) assert.equal((await get(owner, name)).status, 200, name);
  });
  test('managers and viewers are refused everything, and so is someone not signed in', async () => {
    for (const who of [manager, viewer]) {
      for (const name of ['', ...FILES, ZIP]) {
        const r = await get(who, name);
        assert.deepEqual([r.status, r.error], [403, 'account_owner_required'], name);
        assert.ok(!r.text.includes('Demo Corn Farm'));
      }
    }
    for (const name of ['', 'farms.geojson', ZIP]) {
      assert.equal((await raw('GET', `/farm/data-export${name ? `/${name}` : ''}`, { pass: owner.pass })).status, 401, name);
    }
    await settle();
    assert.deepEqual(await audited('farm.data_export.download', 0), [], 'a refused download is not a download');
  });
  test('it needs no feature to be switched on: nothing here is sold by a plan', async () => {
    const was = await all('SELECT id, state FROM platform.capability');
    await db.query(`UPDATE platform.capability SET state = 'planned'`);
    try {
      assert.equal((await get(owner, '')).status, 200);
      assert.equal((await shapes(owner, 'zones.geojson')).features.length, 2);
      assert.equal((await table(owner, 'greenness-readings.csv')).length, 5);
    } finally {
      await db.query(`UPDATE platform.capability c SET state = w.state FROM unnest($1::text[], $2::text[]) AS w(id, state) WHERE c.id = w.id`,
        [was.map((c) => c.id), was.map((c) => c.state)]);
    }
  });
});

describe('only the caller\'s own account', () => {
  test('another customer gets their own data and none of ours', async () => {
    assert.deepEqual((await get(rival, '')).json.data.files.map((f) => f.total), [1, 0, 1, 1, 1, 1, 0, 0]);
    assert.deepEqual((await shapes(rival, 'farms.geojson')).features.map((f) => f.properties.name), ['Rival Ranch']);
    assert.deepEqual((await table(rival, 'alerts.csv')).map((a) => a.title), ['Rival alert']);
    const zip = await JSZip.loadAsync((await get(rival, ZIP)).bytes);
    for (const entry of Object.values(zip.files)) {
      const text = await entry.async('string');
      for (const ours of [farm, zone, parcel, farm2, zone2, alertA, reportA, 'Demo Corn Farm', 'Center Pivot A', 'North 80', 'Field report', 'Demo Buyer']) {
        assert.ok(!text.includes(ours), `${entry.name} holds ${ours}`);
      }
    }
  });
  test('and we get none of theirs', async () => {
    const zip = await JSZip.loadAsync((await get(owner, ZIP)).bytes);
    for (const entry of Object.values(zip.files)) {
      const text = await entry.async('string');
      for (const theirs of [rivalFarm, 'Rival', 'Acme']) assert.ok(!text.includes(theirs), `${entry.name} holds ${theirs}`);
    }
  });
  test('the account cannot be chosen: not in a header, not in the address', async () => {
    for (const name of ['', 'farms.geojson', ZIP]) {
      const r = await get(rival, name, { tenant: owner.tenant });
      assert.deepEqual([r.status, r.error], [403, 'tenant_mismatch'], name);
      const q = await get(rival, name, { query: `?tenant_id=${owner.tenant}` });
      assert.deepEqual([q.status, q.error], [400, 'no_parameters_accepted'], name);
    }
    // With no header at all, it is the account the person signed in to.
    assert.deepEqual((await shapes(rival, 'farms.geojson')).features.map((f) => f.properties.name),
      JSON.parse((await get(rival, 'farms.geojson', { tenant: null })).text).features.map((f) => f.properties.name));
  });
  test('staff working inside a customer\'s account cannot take its data, and the attempt is recorded', async () => {
    for (const name of ['', 'farms.geojson', ZIP]) {
      const r = await get(staff, name, { tenant: rival.tenant });
      assert.deepEqual([r.status, r.error], [403, 'own_account_only'], name);
      assert.ok(!r.text.includes('Rival Ranch'));
    }
    const tried = await audited('farm.data_export.refused', 3, rival.tenant);
    assert.equal(tried.length, 3);
    assert.deepEqual([tried[0].actor_id, tried[0].payload.reason], [staff.id, 'own_account_only']);
    assert.deepEqual(await audited('farm.data_export.download', 0, rival.tenant), []);
    // In the account they belong to, staff pass the platform's owner check like anywhere else.
    assert.equal((await get(staff, 'farms.geojson')).status, 200);
  });
  test('even a wrong account id on a customer\'s connection reads nothing', async () => {
    const asOwner = (fn) => withTenantConn({ tenant: { id: owner.tenant } }, fn);
    assert.deepEqual(await asOwner((c) => counts(c, rival.tenant)), Object.fromEntries(FILES.map((f) => [f, 0])));
    for (const name of FILES) {
      const f = await asOwner((c) => build(c, rival.tenant, name, ROOMY));
      assert.deepEqual([f.included, f.total, f.cut], [0, 0, false], name);
      assert.ok(!f.text.includes('Rival'), name);
    }
  });
});

describe('the outlines', () => {
  test('farms: the outline as it is stored, and what we know about each', async () => {
    const r = await get(owner, 'farms.geojson');
    assert.equal(r.headers.get('content-type'), 'application/geo+json; charset=utf-8');
    assert.match(r.name, /^report-farm-farms-\d{4}-\d\d-\d\d\.geojson$/);
    const doc = JSON.parse(r.text);
    assert.deepEqual([doc.type, doc.name, doc.report_farm], ['FeatureCollection', 'farms', { complete: true, part: 1, first: 1, included: 2, total: 2, more_parts: false }]);
    const [demo, bare] = doc.features;
    const { stored } = await one('SELECT ST_AsGeoJSON(boundaries, 7)::json AS stored FROM farm.farm_profile WHERE id = $1', [farm]);
    assert.deepEqual(demo.geometry, stored);
    assert.equal(demo.geometry.type, 'MultiPolygon');
    assert.deepEqual({ ...demo.properties, added: null }, {
      farm_id: farm, name: 'Demo Corn Farm', status: 'active', crops: ['corn', 'soybean'], farm_types: ['row-crop'], acres: 2965.26,
      timezone: 'America/Chicago', supplier: 'Prairie Grain Cooperative', sourcing_region: 'Central Iowa', added: null,
    });
    assert.ok(!Number.isNaN(Date.parse(demo.properties.added)));
    // Nothing was drawn and no area was recorded: both are missing, not zero.
    assert.deepEqual([bare.type, bare.geometry, bare.properties.name, bare.properties.acres, bare.properties.supplier, bare.properties.crops],
      ['Feature', null, RISKY_FARM, null, null, []]);
  });
  test('parcels and zones: each with its farm, its area and its outline', async () => {
    const parcels = await shapes(owner, 'parcels.geojson');
    assert.equal(parcels.features.length, 1);
    assert.deepEqual({ ...parcels.features[0].properties, added: null },
      { parcel_id: parcel, name: 'North 80', farm: 'Demo Corn Farm', farm_id: farm, acres: 790.74, tags: ['field'], added: null });
    assert.equal(parcels.features[0].geometry.type, 'Polygon');

    const zones = await shapes(owner, 'zones.geojson');
    assert.deepEqual(zones.features.map((f) => f.properties.name), ['Center Pivot A', RISKY_ZONE], 'a name is data here, not a formula');
    const [pivot, other] = zones.features.map((f) => f.properties);
    assert.deepEqual([pivot.zone_id, pivot.farm, pivot.farm_id, pivot.parcel_id, pivot.type, pivot.tags], [zone, 'Demo Corn Farm', farm, parcel, 'irrigation-zone', ['irrigated']]);
    assert.deepEqual(pivot.settings, { expectedWaterFlow: true, standingWaterAllowed: false, vegetationPriority: 'high', alertSensitivity: 'medium' });
    assert.deepEqual([other.zone_id, other.parcel_id], [zone2, null]);
    const { acres } = await one('SELECT round((ST_Area(geom) / 4046.8564)::numeric, 2)::float8 AS acres FROM farm.zone WHERE id = $1', [zone]);
    assert.ok(acres > 0);
    assert.equal(pivot.acres, acres, 'worked out from the outline');
    for (const f of zones.features) assert.equal(f.geometry.coordinates[0].length, 5, 'a closed square');
  });
});

describe('the tables', () => {
  test('greenness readings: every stored pass of every zone, marked as the farm page marks them', async () => {
    const r = await get(owner, 'greenness-readings.csv');
    assert.equal(r.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.match(r.name, /^report-farm-greenness-readings-\d{4}-\d\d-\d\d\.csv$/);
    const rows = readTable(r.text);
    const ids = { farm_id: farm, zone_id: zone };
    assert.deepEqual(rows, [
      { farm: 'Demo Corn Farm', zone: 'Center Pivot A', date: day(0).toISOString(), greenness: '0.7', greenness_low: '0.6', greenness_high: '0.8', cloud_percent: '2.5', check: 'ok', source: 'sentinel-2-l2a', image: 'S2A_0', ...ids },
      { farm: 'Demo Corn Farm', zone: 'Center Pivot A', date: day(5).toISOString(), greenness: '0.4', greenness_low: '0.3', greenness_high: '0.5', cloud_percent: '0', check: 'ignored, likely haze', source: 'sentinel-2-l2a', image: 'S2A_5', ...ids },
      { farm: 'Demo Corn Farm', zone: 'Center Pivot A', date: day(10).toISOString(), greenness: '0.72', greenness_low: '0.6', greenness_high: '0.8', cloud_percent: '1', check: 'ok', source: 'sentinel-2-l2a', image: 'S2A_10', ...ids },
      // What was not stored is an empty cell. A cloud reading of 0 above is a real zero.
      { farm: 'Demo Corn Farm', zone: 'Center Pivot A', date: day(15).toISOString(), greenness: '0.5', greenness_low: '', greenness_high: '', cloud_percent: '', check: 'sharp drop, waiting for a second pass', source: '', image: '', ...ids },
      { farm: 'Demo Corn Farm', zone: `'${RISKY_ZONE}`, date: day(0).toISOString(), greenness: '-0.05', greenness_low: '-0.1', greenness_high: '0.02', cloud_percent: '12', check: 'ok', source: 'sentinel-2-l2a', image: 'S2A_0', farm_id: farm, zone_id: zone2 },
    ]);
  });
  test('the marks are the ones the farm page works out', async () => {
    const page = await withTenantConn({ tenant: { id: owner.tenant } }, (c) => cropHealthByZone(c, { tenantId: owner.tenant, farmId: farm }));
    const words = { ok: 'ok', unconfirmed: 'sharp drop, waiting for a second pass', rejected: 'ignored, likely haze' };
    const onPage = page.flatMap((z) => z.readings.map((x) => `${z.zone_id} ${x.date} ${x.value} ${words[x.status]}`));
    const inFile = (await table(owner, 'greenness-readings.csv')).map((x) => `${x.zone_id} ${x.date} ${x.greenness} ${x.check}`);
    assert.equal(onPage.length, 5);
    assert.deepEqual(inFile, onPage);
  });
  test('alerts: newest first, in plain words, with what was recorded when one was closed', async () => {
    const rows = await table(owner, 'alerts.csv');
    assert.deepEqual(rows, [
      { farm: `'${RISKY_FARM}`, zone: '', raised: day(30).toISOString(), kind: 'frost', severity: 'medium', title: 'Frost is forecast', summary: '', status: 'seen',
        closed: '', close_reason: '', close_note: '', evidence: '', farm_id: farm2, zone_id: '', alert_id: alertB },
      { farm: 'Demo Corn Farm', zone: 'Center Pivot A', raised: day(20).toISOString(), kind: 'greenness-drop', severity: 'high', title: 'Greenness fell in Center Pivot A',
        summary: 'It fell by 0.20, on two passes.', status: 'closed', closed: day(22).toISOString(), close_reason: 'false alarm', close_note: "'-2+3 was a typo",
        evidence: '{"drop":0.2}', farm_id: farm, zone_id: zone, alert_id: alertA },
    ]);
  });
  test('reports: the list, newest first; a report about the whole account has no farm', async () => {
    const rows = await table(owner, 'reports.csv');
    assert.deepEqual(rows, [
      { title: "'+Portfolio", kind: 'attention', farm: '', period_start: '', period_end: '', made: day(41).toISOString(), made_how: 'scheduled', status: 'final', summary: '', farm_id: '', report_id: reportB },
      { title: 'Field report', kind: 'field', farm: 'Demo Corn Farm', period_start: day(0).toISOString(), period_end: day(30).toISOString(), made: day(40).toISOString(),
        made_how: 'on-demand', status: 'final', summary: "'@risk: none", farm_id: farm, report_id: reportA },
    ]);
  });
  test('no cell in any table would be run by a spreadsheet', async () => {
    await addAlert(owner.tenant, farm, 31, { title: '=1+1', summary: '@SUM(A1)', note: '\t=cmd', status: 'resolved', reason: 'other', closed: day(32) });
    await addReport(owner.tenant, farm, 42, { title: '-1+1', summary: ' =2+2' });
    let cells = 0;
    for (const name of FILES.filter((f) => f.endsWith('.csv'))) {
      for (const row of await table(owner, name)) for (const [column, value] of Object.entries(row)) { cells++; assert.equal(wouldRun(value), false, `${name} ${column}: ${value}`); }
    }
    assert.ok(cells > 100);
    const [made] = await table(owner, 'reports.csv');
    assert.deepEqual([made.title, made.summary], ["'-1+1", "' =2+2"]);
  });
});

describe('every download', () => {
  test('tells the browser what it is, to save it, and not to guess', async () => {
    const types = { geojson: 'application/geo+json; charset=utf-8', csv: 'text/csv; charset=utf-8', zip: 'application/zip' };
    for (const name of [...FILES, ZIP]) {
      const r = await get(owner, name);
      assert.equal(r.headers.get('content-type'), types[name.split('.').at(-1)], name);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', name);
      assert.match(r.headers.get('content-disposition'), /^attachment; filename="report-farm-[a-z-]+-\d{4}-\d\d-\d\d\.(geojson|csv|zip)"$/, name);
      assert.equal(r.headers.get('cache-control'), 'no-store', name);
      assert.equal(Number(r.headers.get('content-length')), r.bytes.length, name);
    }
  });
  test('says what it holds', async () => {
    assert.deepEqual((await get(owner, 'zones.geojson')).contents, [{ file: 'zones.geojson', part: 1, first: 1, included: 2, total: 2, cut: false }]);
    assert.deepEqual((await get(owner, ZIP)).contents.map((c) => `${c.file} ${c.included}/${c.total} ${c.cut}`),
      ['farms.geojson 2/2 false', 'parcels.geojson 1/1 false', 'zones.geojson 2/2 false', 'greenness-readings.csv 5/5 false', 'alerts.csv 2/2 false', 'reports.csv 2/2 false',
        'twins.geojson 0/0 false', 'scan-jobs.csv 0/0 false']);
  });
  test('the zip holds the same files, and a guide', async () => {
    const r = await get(owner, ZIP);
    assert.deepEqual([r.bytes[0], r.bytes[1]], [0x50, 0x4b], 'a zip file');
    const zip = await JSZip.loadAsync(r.bytes, { checkCRC32: true });
    assert.deepEqual(Object.keys(zip.files).sort(), [...FILES, 'README.txt'].sort());
    for (const name of FILES) assert.deepEqual(await zip.file(name).async('nodebuffer'), (await get(owner, name)).bytes, name);
    const guide = await zip.file('README.txt').async('string');
    assert.match(guide, /for Demo Buyer Co\./);
    assert.match(guide, /farms\.geojson\s+2 farms\r\n/);
    assert.match(guide, /parcels\.geojson\s+1 parcel\r\n/);
    assert.match(guide, /greenness-readings\.csv\s+5 greenness readings\r\n/);
    assert.ok(!guide.includes('NOT COMPLETE'));
  });
  test('asked for twice gives the same file, and changes nothing we hold', async () => {
    const held = () => one(`SELECT ${['farm_profile', 'parcel', 'zone', 'observation', 'alert', 'report']
      .map((t) => `(SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x.id), '')) FROM farm.${t} x) AS ${t}`).join(', ')}`);
    const before = await held();
    for (const name of FILES) assert.deepEqual((await get(owner, name)).bytes, (await get(owner, name)).bytes, name);
    await get(owner, ZIP); await get(owner, ZIP);
    assert.deepEqual(await held(), before);
  });
  test('is written to the audit log: who, which file and what was in it. Looking at the list is not', async () => {
    const zones = await get(owner, 'zones.geojson');
    const zip = await get(owner, ZIP);
    await get(owner, '');
    const rows = await audited('farm.data_export.download', 2);
    assert.deepEqual(rows.map((r) => [r.resource, r.resource_id, r.actor_id, r.actor_email]),
      [['farm.data_export', ZIP, owner.id, 'owner@demo-buyer.demo'], ['farm.data_export', 'zones.geojson', owner.id, 'owner@demo-buyer.demo']]);
    assert.deepEqual([rows[1].payload.name, rows[1].payload.bytes, rows[1].payload.contents], [zones.name, zones.bytes.length, zones.contents]);
    assert.deepEqual([rows[0].payload.name, rows[0].payload.bytes, rows[0].payload.contents], [zip.name, zip.bytes.length, zip.contents]);
    await settle();
    assert.equal((await audited('farm.data_export.download', 0)).length, 2);
    assert.deepEqual(await audited('farm.data_export.download', 0, rival.tenant), [], 'nothing in another account\'s log');
  });
});

describe('what is asked for must be understood', () => {
  test('a file that is not one of the six is not found', async () => {
    for (const name of ['passwords.csv', 'farms.json', 'readme.txt', 'everything.tar', 'constructor', '__proto__', 'farms.geojson.bak', '..%2Ffarms.geojson', 'farms.geojson/extra']) {
      assert.equal((await get(owner, name)).status, 404, name);
    }
  });
  test('only a part of one file can be chosen, so anything else after a "?" is refused', async () => {
    for (const [name, query] of [['', '?limit=5'], ['alerts.csv', '?limit=1000000'], ['alerts.csv', '?farm_id=' + farm], [ZIP, '?format=xlsx'], ['zones.geojson', '?x'],
      [ZIP, '?part=2'], ['', '?part=2'], ['alerts.csv', '?part=0'], ['alerts.csv', '?part=99999'], ['alerts.csv', '?part=2&part=3']]) {
      const r = await get(owner, name, { query });
      assert.deepEqual([r.status, r.error], [400, 'no_parameters_accepted'], name + query);
    }
  });
  test('there is nothing to send, change or delete', async () => {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      for (const name of ['', 'farms.geojson']) assert.equal((await get(owner, name, { method })).status, 404, `${method} ${name}`);
    }
  });
});

describe('an account with nothing yet', () => {
  beforeEach(async () => {
    for (const t of ['farm.report', 'farm.farm_profile']) await db.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [rival.tenant]);
  });
  test('is told so: every count is zero', async () => {
    assert.deepEqual((await get(rival, '')).json.data.files, FILES.map((file) => ({ file, total: 0 })));
  });
  test('gets files that are empty and say they are complete, not an error and not a made-up row', async () => {
    for (const name of FILES.filter((f) => f.endsWith('.geojson'))) {
      const doc = await shapes(rival, name);
      assert.deepEqual([doc.features, doc.report_farm], [[], { complete: true, part: 1, first: 1, included: 0, total: 0, more_parts: false }], name);
    }
    for (const name of FILES.filter((f) => f.endsWith('.csv'))) {
      const r = await get(rival, name);
      assert.deepEqual(readTable(r.text), [], name);
      assert.equal(r.text.split('\r\n').length, 2, 'the header line and nothing else');
    }
    const guide = await (await JSZip.loadAsync((await get(rival, ZIP)).bytes)).file('README.txt').async('string');
    assert.equal(guide.match(/none yet/g).length, FILES.length);
  });
});

describe('the limit on one file', () => {
  test('cuts a table off at the newest rows, and says so in the name, the answer and the list', async () => {
    for (let i = 0; i < 11; i++) await addAlert(owner.tenant, farm, 50 + i, { category: 'irrigation-failure' });   // 13 with the two already there
    const r = await get(owner, 'alerts.csv');
    assert.equal(r.status, 200);
    assert.deepEqual(r.contents, [{ file: 'alerts.csv', part: 1, first: 1, included: 12, total: 13, cut: true }]);
    assert.match(r.name, /^report-farm-alerts-\d{4}-\d\d-\d\d-part-1\.csv$/);
    const rows = readTable(r.text);
    assert.equal(rows.length, 12);
    assert.deepEqual([rows[0].title, rows.at(-1).title], ['Alert 60', 'Frost is forecast'], 'the newest twelve');
    assert.ok(!rows.some((a) => a.alert_id === alertA), 'the oldest is the one left out');
    const listed = (await get(owner, '')).json.data;
    assert.deepEqual([listed.files.find((f) => f.file === 'alerts.csv').total, listed.limits.rows], [13, 12]);
  });
  test('cuts outlines off too, and the file itself says it is not complete', async () => {
    for (let i = 0; i < 12; i++) await addZone(owner.tenant, farm, `Extra ${i}`, square(-93.6 + i * 0.01, 42.0));   // 14
    const r = await get(owner, 'zones.geojson');
    const doc = JSON.parse(r.text);
    assert.deepEqual([doc.features.length, doc.report_farm], [12, { complete: false, part: 1, first: 1, included: 12, total: 14, more_parts: true }]);
    assert.match(r.name, /-part-1\.geojson$/);
    assert.deepEqual(doc.features.slice(0, 2).map((f) => f.properties.name), ['Center Pivot A', RISKY_ZONE], 'in the order they were added');
  });
  test('the zip names itself partial and its guide says which file is short', async () => {
    for (let i = 0; i < 11; i++) await addAlert(owner.tenant, farm, 50 + i, { category: 'irrigation-failure' });
    const r = await get(owner, ZIP);
    assert.match(r.name, /^report-farm-everything-\d{4}-\d\d-\d\d-partial\.zip$/);
    assert.deepEqual(r.contents.filter((c) => c.cut), [{ file: 'alerts.csv', part: 1, first: 1, included: 12, total: 13, cut: true }]);
    const zip = await JSZip.loadAsync(r.bytes);
    const guide = await zip.file('README.txt').async('string');
    assert.match(guide, /alerts\.csv\s+NOT COMPLETE: 12 of 13 alerts \(the newest\)/);
    assert.match(guide, /at most 12 rows and about 16 MB/);
    assert.match(guide, /zones\.geojson\s+2 zones\r\n/, 'the others are whole');
    assert.equal(readTable(await zip.file('alerts.csv').async('string')).length, 12);
  });
  test('readings cut off in the middle of a zone keep the marks they have in the whole file', async () => {
    const mine = (limits) => withTenantConn({ tenant: { id: owner.tenant } }, (c) => build(c, owner.tenant, 'greenness-readings.csv', limits));
    const whole = readTable((await mine(ROOMY)).text);
    assert.equal(whole.length, 5);
    for (const keep of [1, 2, 3, 4]) {
      const part = await mine({ ...ROOMY, rows: keep });
      assert.deepEqual([part.included, part.total, part.cut], [keep, 5, true], `cut after ${keep}`);
      assert.deepEqual(readTable(part.text), whole.slice(0, keep), `cut after ${keep}`);
    }
    assert.equal(whole[1].check, 'ignored, likely haze');   // only known from the pass after it, which a cut at 2 leaves out
  });
  test('a file also stops at its size, but never before its first row', async () => {
    const mine = (name, limits) => withTenantConn({ tenant: { id: owner.tenant } }, (c) => build(c, owner.tenant, name, limits));
    const zones = await mine('zones.geojson', { rows: 1000, bytes: 1000 });   // room for one small outline, not two
    assert.deepEqual([zones.included, zones.total, zones.cut], [1, 2, true]);
    assert.equal(JSON.parse(zones.text).features.length, 1);
    const have = { 'farms.geojson': 2, 'parcels.geojson': 1, 'zones.geojson': 2, 'greenness-readings.csv': 5, 'alerts.csv': 2, 'reports.csv': 2 };
    for (const name of Object.keys(have)) {
      const tiny = await mine(name, { rows: 1000, bytes: 1 });
      assert.deepEqual([tiny.included, tiny.total, tiny.cut], [1, have[name], have[name] > 1], name);
    }
    const alerts = await mine('alerts.csv', { rows: 1000, bytes: 100_000 });
    assert.deepEqual([alerts.included, alerts.total, alerts.cut], [2, 2, false], 'room enough is not a cut');
  });
});

describe('a file too large for one download comes in parts', () => {
  test('the next parts hold the rest, and all the parts together are the whole file', async () => {
    for (let i = 0; i < 23; i++) await addAlert(owner.tenant, farm, 50 + i, { category: 'irrigation-failure' });   // 25 with the two already there
    const parts = [];
    for (const part of [1, 2, 3]) parts.push(await get(owner, 'alerts.csv', { query: part === 1 ? '' : `?part=${part}` }));
    assert.deepEqual(parts.map((r) => r.status), [200, 200, 200]);
    assert.deepEqual(parts.map((r) => r.contents[0]), [
      { file: 'alerts.csv', part: 1, first: 1, included: 12, total: 25, cut: true },
      { file: 'alerts.csv', part: 2, first: 13, included: 12, total: 25, cut: true },
      { file: 'alerts.csv', part: 3, first: 25, included: 1, total: 25, cut: false },
    ]);
    assert.deepEqual(parts.map((r) => /-part-(\d)\.csv$/.exec(r.name)?.[1]), ['1', '2', '3']);
    const together = parts.flatMap((r) => readTable(r.text));
    const whole = readTable((await withTenantConn({ tenant: { id: owner.tenant } }, (c) => build(c, owner.tenant, 'alerts.csv', ROOMY))).text);
    assert.equal(whole.length, 25);
    assert.deepEqual(together, whole, 'every alert once, in order');
    const past = await get(owner, 'alerts.csv', { query: '?part=4' });
    assert.deepEqual([past.status, past.error], [404, 'no_such_part']);
    const sent = await audited('farm.data_export.download', 3);
    assert.deepEqual(sent.map((r) => r.payload.contents[0].part).sort(), [1, 2, 3], 'each part is recorded');
  });
  test('readings in a later part keep the marks they have in the whole file', async () => {
    const mine = (limits, part) => withTenantConn({ tenant: { id: owner.tenant } }, (c) => build(c, owner.tenant, 'greenness-readings.csv', limits, part));
    const whole = readTable((await mine(ROOMY, 1)).text);
    for (const rows of [1, 2, 3]) {
      const got = [];
      for (let part = 1; ; part++) {
        const f = await mine({ ...ROOMY, rows }, part);
        if (!f) break;
        got.push(...readTable(f.text));
      }
      assert.deepEqual(got, whole, `${rows} a part`);
    }
  });
});

describe('the size of an outline file', () => {
  test('counts everything written for an outline, so large settings cannot make a file pass its limit (security review)', async () => {
    const big = JSON.stringify({ note: 'x'.repeat(200_000) });
    const { intent: was } = await one('SELECT intent FROM farm.zone WHERE id = $1', [zone]);   // zone2 is made again before every test
    await db.query('UPDATE farm.zone SET intent = $2::jsonb WHERE id = ANY($1)', [[zone, zone2], big]);
    try {
      const f = await withTenantConn({ tenant: { id: owner.tenant } }, (c) => build(c, owner.tenant, 'zones.geojson', { rows: 100_000, bytes: 4096 }));
      assert.deepEqual([f.included, f.total, f.cut], [1, 2, true], 'the first outline is always taken, the second does not fit');
      assert.ok(Buffer.byteLength(f.text) < 210_000, `${Buffer.byteLength(f.text)} bytes`);
      assert.equal(JSON.parse(f.text).report_farm.complete, false);
    } finally {
      await db.query('UPDATE farm.zone SET intent = $2::jsonb WHERE id = $1', [zone, JSON.stringify(was)]);
    }
  });
});

describe('downloads at the same time', () => {
  test('while one is being made for an account, another for it is refused; other accounts go ahead (security review)', async () => {
    // A download held by another server process: the account's lock, taken here on a connection of our own.
    const held = await harness.db.connect();
    try {
      await held.query("SELECT pg_advisory_lock(hashtext('farm.data_export'), hashtext($1::text))", [owner.tenant]);
      for (const name of [ZIP, 'alerts.csv']) {
        const r = await get(owner, name);
        assert.deepEqual([r.status, r.error], [429, 'export_in_progress'], name);
      }
      assert.equal((await get(owner, '')).status, 200, 'the list is not held up');
      assert.equal((await get(rival, ZIP)).status, 200, 'another account is not held up');
    } finally {
      await held.query("SELECT pg_advisory_unlock(hashtext('farm.data_export'), hashtext($1::text))", [owner.tenant]).catch(() => {});
      held.release();
    }
    await settle();
    assert.deepEqual(await audited('farm.data_export.download', 0), [], 'a refused download is not recorded as one');
    assert.equal((await get(owner, 'alerts.csv')).status, 200, 'once it is over, the next one goes ahead');
  });
  test('many at once from one owner: each is either made or refused as busy, never anything else', async () => {
    const got = await Promise.all(Array.from({ length: 6 }, () => get(owner, ZIP)));
    for (const r of got) assert.ok(r.status === 200 || (r.status === 429 && ['export_in_progress', 'busy_try_again'].includes(r.error)), `${r.status} ${r.error}`);
    assert.ok(got.some((r) => r.status === 200));
  });
});
