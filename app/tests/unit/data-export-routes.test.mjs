// The data-export routes as the platform loads them, and what they do, run against a
// stand-in kit and a stand-in connection: no database. What the real database, its row
// rules and the real role check do is in tests/integration/data-export.test.mjs.
import test, { beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { readTable } from '../fixtures/data-export-read.mjs';

// Loading the kit builds a database pool. Nothing here uses it: these settings point nowhere.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test', FARM_FEATURES_ONLY: 'data-export' });
delete process.env.DATA_EXPORT_MAX_ROWS; delete process.env.DATA_EXPORT_MAX_BYTES;
const features = await import('../../api/v1/farm/features.mjs');
const { routeCapability } = await import('../../api/v1/platform/catalogue.mjs');
const { handlers } = await import('../../api/v1/farm/features/data-export/handlers.mjs');

const US = 'aaaaaaaa-0000-4000-8000-000000000001'; const THEM = 'bbbbbbbb-0000-4000-8000-000000000002';
const FILES = ['farms.geojson', 'parcels.geojson', 'zones.geojson', 'greenness-readings.csv', 'alerts.csv', 'reports.csv', 'twins.geojson', 'scan-jobs.csv'];
const TABLE = { farm_profile: 'farms.geojson', parcel: 'parcels.geojson', zone: 'zones.geojson', observation: 'greenness-readings.csv', alert: 'alerts.csv', report: 'reports.csv',
  twin: 'twins.geojson', twin_scan_job: 'scan-jobs.csv' };
const ROOMY = { rows: 100_000, bytes: 16 * 1024 * 1024, atOnce: 2 };
const SQUARE = '{"type":"Polygon","coordinates":[[[-93.7,41.99],[-93.66,41.99],[-93.66,42.02],[-93.7,42.02],[-93.7,41.99]]]}';
const day = (n) => new Date(Date.UTC(2026, 5, 1 + n, 16, 50));
const LOCK = "SELECT pg_try_advisory_xact_lock(hashtext('farm.data_export'),";   // how w.asked writes the account's lock

// --- a stand-in for the database --------------------------------------------------------
// w.rows[file] = [{ tenant, row }], each row as that file's query returns it, in its order.
let w;
const reading = (zone, n, value) => ({ farm: 'Home Farm', zone, acquired_at: day(n), value, low: value - 0.1, high: value + 0.1, cloud_pct: 1, collection: 'sentinel-2-l2a', scene_id: `S2A_${n}`, farm_id: 'f1', zone_id: `z-${zone}` });
beforeEach(() => {
  const ours = (row) => ({ tenant: US, row }); const theirs = (row) => ({ tenant: THEM, row });
  w = {
    asked: [], open: 0, closed: 0, audits: [], failOn: null, locked: new Set(), hold: null,
    tables: new Set(['farm.twin', 'farm.twin_scan_job']),   // the tables of other features that are there
    rows: {
      'farms.geojson': [ours({ geometry: SQUARE, farm_id: 'f1', name: 'Home Farm', status: 'active', crops: ['corn'], farm_types: [], acres: 120.5, timezone: 'America/Chicago', supplier: null, sourcing_region: null, created_at: day(0) }),
        ours({ geometry: null, farm_id: 'f2', name: '=Second', status: 'active', crops: [], farm_types: [], acres: null, timezone: 'UTC', created_at: day(1) }),
        theirs({ geometry: SQUARE, farm_id: 'x1', name: 'Their Farm', created_at: day(0) })],
      'parcels.geojson': [ours({ geometry: SQUARE, parcel_id: 'p1', name: 'North 80', farm_id: 'f1', farm: 'Home Farm', acres: 80, tags: [], created_at: day(0) })],
      'zones.geojson': [ours({ geometry: SQUARE, zone_id: 'z-North', name: 'North', type: 'crop', farm_id: 'f1', farm: 'Home Farm', parcel_id: 'p1', acres: 40.2, settings: { alertSensitivity: 'medium' }, tags: [], created_at: day(0) }),
        ours({ geometry: SQUARE, zone_id: 'z-South', name: 'South', type: 'crop', farm_id: 'f1', farm: 'Home Farm', parcel_id: null, acres: 12, settings: {}, tags: [], created_at: day(1) }),
        theirs({ geometry: SQUARE, zone_id: 'x-z', name: 'Their zone', farm_id: 'x1', farm: 'Their Farm', created_at: day(0) })],
      'greenness-readings.csv': [ours(reading('North', 0, 0.7)), ours(reading('North', 5, 0.4)), ours(reading('North', 10, 0.72)), ours(reading('South', 0, 0.3)),
        theirs({ ...reading('Their zone', 0, 0.9), farm: 'Their Farm' })],
      'alerts.csv': [ours({ farm: 'Home Farm', zone: 'North', created_at: day(20), category: 'frost', severity: 'medium', title: 'Frost is forecast', summary: null, status: 'open', evidence: {}, farm_id: 'f1', zone_id: 'z-North', alert_id: 'a2' }),
        ours({ farm: 'Home Farm', zone: null, created_at: day(10), category: 'wind', severity: 'high', title: 'Wind', summary: '+40 mph gusts', status: 'resolved', closed_at: day(11), close_reason: 'dealt_with', close_note: '-fine', evidence: { gust: 40 }, farm_id: 'f1', zone_id: null, alert_id: 'a1' }),
        theirs({ farm: 'Their Farm', created_at: day(1), title: 'Their alert', status: 'open', farm_id: 'x1', alert_id: 'xa' })],
      'reports.csv': [ours({ title: 'Field report', kind: 'field', farm: 'Home Farm', period_start: day(0), period_end: day(30), created_at: day(31), type: 'on-demand', status: 'final', summary: 'All fields steady.', farm_id: 'f1', report_id: 'r1' }),
        theirs({ title: 'Their report', created_at: day(2), farm_id: 'x1', report_id: 'xr' })],
      'twins.geojson': [ours({ shape: { type: 'point', lng: -93.68, lat: 42.0, rotation: 0, scale: 1 }, twin_id: 'barn-1', name: 'Barn', kind: 'barn', farm_id: 'f1', farm: 'Home Farm', details: { category: 'structure' }, created_at: day(0), updated_at: day(1) }),
        ours({ shape: { type: 'circle', center: [-93.7, 42.01], radiusM: 200 }, twin_id: 'pivot-1', name: 'Pivot', kind: 'pivot', farm_id: null, farm: null, details: {}, created_at: day(2), updated_at: day(2) }),
        theirs({ shape: { type: 'point', lng: -93.1, lat: 42.1 }, twin_id: 'their-twin', name: 'Their barn', kind: 'barn', farm_id: 'x1', farm: 'Their Farm', details: {}, created_at: day(0), updated_at: day(0) })],
      'scan-jobs.csv': [ours({ farm: 'Home Farm', data: { jobId: 'g-1', label: 'North field', status: 'complete', pct: 100, startedAt: day(3).getTime() }, farm_id: 'f1', build_id: 'job-1', created_at: day(3) }),
        theirs({ farm: 'Their Farm', data: { jobId: 'g-x', label: 'Their build' }, farm_id: 'x1', build_id: 'their-job', created_at: day(1) })],
    },
  };
});

// A connection that sees only its own customer's rows, as the row-level rules make it,
// and that insists every query names the customer.
function conn(tenant) {
  let cursor = null;
  return {
    async query(sql, params = []) {
      // Archived farms are exported too (693): the connection asks to see them, first.
      if (sql === "SELECT set_config('rwr.show_archived', 'on', true)") { w.shown = (w.shown ?? 0) + 1; return { rows: [] }; }
      w.asked.push(sql.split(/\s+/).slice(0, 2).join(' '));
      if (w.failOn && sql.startsWith(w.failOn)) throw new Error('the database said no');
      const fetch = /^FETCH (\d+) FROM data_export$/.exec(sql);
      if (fetch) { assert.ok(cursor, 'FETCH needs an open cursor'); return { rows: cursor.splice(0, Number(fetch[1])) }; }
      if (sql === 'CLOSE data_export') { assert.ok(cursor, 'CLOSE needs an open cursor'); cursor = null; w.closed++; return { rows: [] }; }
      // The account's lock, as another server process would hold it (w.locked), and a pause (w.hold) to keep a download running.
      if (sql.includes('pg_try_advisory_xact_lock')) {
        assert.deepEqual(params, [tenant], 'the lock is the caller\'s own account');
        if (w.hold) await w.hold;
        return { rows: [{ got: !w.locked.has(tenant) }] };
      }
      // Whether another feature's table is there: no customer data in it.
      if (sql.startsWith('SELECT to_regclass($1)')) return { rows: [{ found: w.tables.has(params[0]) }] };
      const from = /FROM farm\.(\w+)/.exec(sql)?.[1];
      if (from?.startsWith('twin') && !w.tables.has(`farm.${from}`)) throw new Error(`relation "farm.${from}" does not exist`);
      assert.match(sql, /tenant_id = \$1/, 'every query names the customer');
      assert.deepEqual(params, [tenant], 'and carries the caller\'s own id, nothing else');
      const mine = w.rows[TABLE[/FROM farm\.(\w+)/.exec(sql)[1]]].filter((r) => r.tenant === tenant).map((r) => r.row);
      if (sql.startsWith('DECLARE data_export NO SCROLL CURSOR FOR SELECT')) { assert.equal(cursor, null, 'one cursor at a time'); cursor = mine; w.open++; return { rows: [] }; }
      if (sql.startsWith('SELECT count(*)::int AS n FROM')) return { rows: [{ n: mine.length }] };
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

// --- a stand-in for the kit ---------------------------------------------------------------
const answer = (status, success) => (res, x) => { res.status = status; res.json = success ? { success, data: x } : { success, error: x ?? (status === 404 ? 'not_found' : 'forbidden') }; };
const kit = {
  ok: answer(200, true), badReq: answer(400, false), notFound: answer(404, false), forbid: answer(403, false),
  send: (res, status, body) => { res.status = status; res.json = body; },
  withTenantConn: async (req, fn) => fn(conn(req.tenant.id)),
  actor: (req) => req?.user?.sub || null,   // the kit's needs a uuid; any id stands in here
  recordAudit: (a) => { w.audits.push({ tenant: a.req.tenant.id, who: a.req.user.sub, action: a.action, resource: a.resource, id: a.resourceId ?? null, payload: a.payload }); },
};
const person = (tenant = US, home = tenant) => ({ url: '/api/v1/farm/data-export', requestId: 'req-1', tenant: { id: tenant, display_name: tenant === US ? 'Home Farms LLC' : 'Them Inc' }, user: { sub: 'u-1', tenant_id: home, roles: ['account:owner'] } });
// A response that keeps what was written to it, the way node's does.
function reply() {
  const res = { status: null, headers: {}, body: null, json: null };
  res.writeHead = (status, headers) => { res.status = status; res.headers = headers; };
  res.end = (body) => { res.body = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? '')); try { res.json ??= JSON.parse(res.body.toString('utf8')); } catch { /* a file */ } };
  return res;
}
async function ask(file, { req = person(), limits = ROOMY, query = '', routes = handlers(kit, limits) } = {}) {
  const { list, download } = routes;
  const res = reply();
  req.url += (file ? `/${file}` : '') + query;
  await (file ? download(req, res, { file }) : list(req, res));
  res.text = res.body?.toString('utf8') ?? null;
  res.contents = res.headers['x-export-contents'] ? JSON.parse(res.headers['x-export-contents']) : null;
  res.name = /filename="([^"]+)"/.exec(res.headers['content-disposition'] ?? '')?.[1] ?? null;
  return res;
}

describe('as the platform loads it', () => {
  test('two routes for account owners, sold by no plan; two for everyone in the account, their own data, needing no capability', async () => {
    const [f, ...rest] = await features.load();
    assert.deepEqual([f?.name, rest.length], ['data-export', 0]);
    assert.deepEqual(f.routes.map((r) => [r.method, r.path, r.needs, r.capability, r.reading, r.portability]),
      [['GET', '/farm/data-export/mine', 'view', null, true, true], ['GET', '/farm/data-export/mine/scan-jobs.csv', 'view', null, true, true],
        ['GET', '/farm/data-export', 'owner', null, false, false], ['GET', '/farm/data-export/:file(slug)', 'owner', null, false, false]]);
    assert.deepEqual([f.workers, f.emails, f.on, f.alertKinds, f.reports], [undefined, undefined, undefined, undefined, undefined]);
  });
  test('the addresses reach it, and no route of the platform\'s own is in the way', async () => {
    assert.deepEqual((await features.find('GET', '/farm/data-export'))?.params, {});
    for (const file of [...FILES, 'everything.zip']) {
      assert.deepEqual((await features.find('GET', `/farm/data-export/${file}`))?.params, { file }, file);
      assert.equal(routeCapability('GET', `/farm/data-export/${file}`), null, file);
    }
    assert.equal(routeCapability('GET', '/farm/data-export'), null);
    for (const method of ['POST', 'PUT', 'DELETE']) assert.equal(await features.find(method, '/farm/data-export/farms.geojson'), null, method);
    for (const bad of ['../x', 'a/b', '_hidden', '', 'x'.repeat(70), 'farms geojson', '%2e%2e']) assert.equal(await features.find('GET', `/farm/data-export/${bad}`), null, bad);
  });
  test('the own-builds addresses reach their own routes, not the owners\' file route', async () => {
    const { mineList, mineDownload } = handlers(kit, ROOMY);
    const list = await features.find('GET', '/farm/data-export/mine');
    const file = await features.find('GET', '/farm/data-export/mine/scan-jobs.csv');
    assert.deepEqual([list.route.path, list.params, file.route.path, file.params],
      ['/farm/data-export/mine', {}, '/farm/data-export/mine/scan-jobs.csv', {}]);
    assert.deepEqual([list.route.handler.name, file.route.handler.name], [mineList.name, mineDownload.name]);
    for (const bad of ['mine/alerts.csv', 'mine/everything.zip', 'mine/twins.geojson', 'mine/x', 'mine/scan-jobs.csv/x']) assert.equal(await features.find('GET', `/farm/data-export/${bad}`), null, bad);
    for (const method of ['POST', 'PUT', 'DELETE']) assert.equal(await features.find(method, '/farm/data-export/mine/scan-jobs.csv'), null, method);
    assert.equal(routeCapability('GET', '/farm/data-export/mine/scan-jobs.csv'), null, 'no platform route is in the way');
  });
  test('managers, viewers and people with no role are refused before anything is read', async () => {
    for (const roles of [['farm:view', 'farm:onboard', 'alert:manage', 'report:generate'], ['farm:view'], []]) {
      for (const path of ['/farm/data-export', '/farm/data-export/farms.geojson', '/farm/data-export/everything.zip']) {
        const res = reply();
        await features.run({ ...person(), user: { sub: 'u-2', tenant_id: US, roles } }, res, await features.find('GET', path));
        assert.deepEqual([res.status, res.json.error], [403, 'account_owner_required'], `${roles} ${path}`);
      }
    }
    assert.deepEqual(w.asked, []);
  });
});

// The own-builds routes, as anyone in the account asks them.
const member = (tenant = US, over = {}) => ({ ...person(tenant), user: { sub: 'u-2', tenant_id: tenant, roles: ['farm:view', 'farm:onboard'] }, ...over });
async function askMine(file, { req = member(), limits = ROOMY, query = '', routes = handlers(kit, limits) } = {}) {
  const res = reply();
  req.url += `/mine${file ? `/${file}` : ''}${query}`;
  await (file ? routes.mineDownload(req, res, {}) : routes.mineList(req, res, {}));
  res.text = res.body?.toString('utf8') ?? null;
  res.contents = res.headers['x-export-contents'] ? JSON.parse(res.headers['x-export-contents']) : null;
  res.name = /filename="([^"]+)"/.exec(res.headers['content-disposition'] ?? '')?.[1] ?? null;
  return res;
}

describe('a person\'s own satellite builds', () => {
  test('the file: scan-jobs.csv\'s rows, under its own name, recorded as theirs', async () => {
    const res = await askMine('scan-jobs.csv');
    assert.equal(res.status, 200);
    assert.match(res.name, /^report-farm-my-satellite-builds-\d{4}-\d\d-\d\d\.csv$/);
    assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8');
    assert.equal(res.text, (await ask('scan-jobs.csv')).text, 'the same rows and columns as in the owner\'s download');
    assert.ok(!res.text.includes('Their build'));
    assert.deepEqual(res.contents, [{ file: 'scan-jobs.csv', part: 1, first: 1, included: 1, total: 1, cut: false }]);
    assert.deepEqual(w.audits[0], { tenant: US, who: 'u-2', action: 'farm.data_export.download', resource: 'farm.data_export', id: 'my-satellite-builds.csv',
      payload: { name: res.name, bytes: res.body.length, contents: res.contents } });
  });
  test('the rows are read with the caller\'s own person in the query, not only by the row rule', async () => {
    const seen = [];
    const spy = { ...kit, withTenantConn: async (req, fn) => { const c = conn(req.tenant.id); return fn({ query: (sql, p) => { seen.push(sql); return c.query(sql, p); } }); } };
    await askMine('scan-jobs.csv', { routes: handlers(spy, ROOMY) });
    await askMine('', { routes: handlers(spy, ROOMY) });
    const reads = seen.filter((sql) => sql.includes('twin_scan_job'));
    assert.ok(reads.length >= 3);
    for (const sql of reads) assert.match(sql, /user_id = \(SELECT NULLIF\(current_setting\('app\.actor_id', true\), ''\)::uuid\)/);
  });
  test('every export connection first asks to see archived farms (693)', async () => {
    w.shown = 0;
    await askMine('scan-jobs.csv'); await askMine(''); await ask('farms.geojson'); await ask('');
    assert.equal(w.shown, 4, 'one per connection');
  });
  test('the count: how many they have, and the limits', async () => {
    const res = await askMine('');
    assert.deepEqual([res.status, res.json.data], [200, { file: 'scan-jobs.csv', total: 1, limits: { rows: 100_000, megabytes: 16 } }]);
    assert.deepEqual(w.audits, [], 'looking is not downloading');
  });
  test('parts, as for every file', async () => {
    w.rows['scan-jobs.csv'].push(...[2, 3].map((n) => ({ tenant: US, row: { farm: 'Home Farm', data: { label: `Build ${n}` }, farm_id: 'f1', build_id: `job-${n}`, created_at: day(n) } })));
    const limits = { ...ROOMY, rows: 2 };
    const one = await askMine('scan-jobs.csv', { limits });
    const two = await askMine('scan-jobs.csv', { limits, query: '?part=2' });
    assert.deepEqual([one.contents[0].cut, two.contents[0].cut, one.contents[0].total, readTable(two.text).length], [true, false, 3, 1]);
    assert.match(one.name, /-part-1\.csv$/);
    assert.deepEqual([(await askMine('scan-jobs.csv', { limits, query: '?part=3' })).status], [404]);
  });
  test('anything else after a "?" is refused, and nothing is read', async () => {
    for (const [file, query] of [['', '?part=2'], ['', '?user=x'], ['scan-jobs.csv', '?user_id=u-1'], ['scan-jobs.csv', '?part=0'], ['scan-jobs.csv', '?part=10000']]) {
      assert.deepEqual([(await askMine(file, { query })).status], [400], file + query);
    }
    assert.deepEqual(w.asked, []);
  });
  test('no signed-in person, nothing: refused before anything is read, never someone else\'s rows', async () => {
    for (const user of [{ tenant_id: US, roles: ['farm:view'] }, { sub: '', tenant_id: US, roles: ['farm:view'] }]) {
      for (const file of ['', 'scan-jobs.csv']) {
        const res = await askMine(file, { req: member(US, { user }) });
        assert.deepEqual([res.status, res.json.error], [403, 'signed_in_person_required'], file);
      }
    }
    assert.deepEqual([w.asked, w.audits], [[], []]);
  });
  test('staff inside a customer\'s account are refused, and it is recorded', async () => {
    const staff = member(THEM, { user: { sub: 'staff-1', tenant_id: US, roles: ['platform:admin'] } });
    const res = await askMine('scan-jobs.csv', { req: staff });
    assert.deepEqual([res.status, res.json.error], [403, 'own_account_only']);
    assert.deepEqual([w.asked, w.audits.map((a) => a.action)], [[], ['farm.data_export.refused']]);
  });
  test('one download at a time for the account: an owner\'s running download holds a member\'s back, and the other way', async () => {
    const routes = handlers(kit, ROOMY);
    let release; w.hold = new Promise((r) => { release = r; });
    const first = ask('everything.zip', { routes });
    await new Promise((r) => { setImmediate(r); });
    const second = await askMine('scan-jobs.csv', { routes });
    assert.deepEqual([second.status, second.json.error], [429, 'export_in_progress']);
    assert.equal((await askMine('', { routes })).status, 200, 'the count is not held up');
    w.hold = null; release(); await first;
    w.locked.add(US);
    assert.deepEqual([(await askMine('scan-jobs.csv', { routes })).status], [429], 'a lock held by another server process too');
  });
});

describe('the list', () => {
  test('counts what the caller\'s own account has, and gives the limits', async () => {
    const res = await ask('');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.data, {
      files: [{ file: 'farms.geojson', total: 2 }, { file: 'parcels.geojson', total: 1 }, { file: 'zones.geojson', total: 2 },
        { file: 'greenness-readings.csv', total: 4 }, { file: 'alerts.csv', total: 2 }, { file: 'reports.csv', total: 1 },
        { file: 'twins.geojson', total: 2 }, { file: 'scan-jobs.csv', total: 1 }],
      zip: 'everything.zip', limits: { rows: 100_000, megabytes: 16 },
    });
    assert.deepEqual((await ask('', { req: person(THEM) })).json.data.files.map((f) => f.total), [1, 0, 1, 1, 1, 1, 1, 1]);
    assert.deepEqual(w.audits, [], 'looking is not downloading');
  });
});

describe('one file', () => {
  test('outlines: the caller\'s own, with a missing outline and a missing area left missing', async () => {
    const res = await ask('farms.geojson');
    assert.equal(res.status, 200);
    const doc = JSON.parse(res.text);
    assert.deepEqual(doc.report_farm, { complete: true, part: 1, first: 1, included: 2, total: 2, more_parts: false });
    assert.deepEqual(doc.features.map((f) => [f.properties.name, f.geometry?.type ?? null, f.properties.acres]), [['Home Farm', 'Polygon', 120.5], ['=Second', null, null]]);
    assert.ok(!res.text.includes('Their'));
    assert.deepEqual([res.headers['content-type'], res.headers['x-content-type-options'], res.headers['cache-control'], res.headers['x-request-id']],
      ['application/geo+json; charset=utf-8', 'nosniff', 'no-store', 'req-1']);
    assert.match(res.name, /^report-farm-farms-\d{4}-\d\d-\d\d\.geojson$/);
    assert.equal(res.headers['content-length'], res.body.length);
    assert.match(res.headers['access-control-expose-headers'], /x-export-contents/);
  });
  test('readings: marked zone by zone; alerts and reports: text made safe, gaps left empty', async () => {
    const readings = readTable((await ask('greenness-readings.csv')).text);
    assert.deepEqual(readings.map((r) => `${r.zone} ${r.greenness} ${r.check}`), ['North 0.7 ok', 'North 0.4 ignored, likely haze', 'North 0.72 ok', 'South 0.3 ok']);
    const alerts = readTable((await ask('alerts.csv')).text);
    assert.deepEqual(alerts.map((a) => [a.title, a.zone, a.summary, a.status, a.close_reason, a.close_note, a.evidence]),
      [['Frost is forecast', 'North', '', 'open', '', '', ''], ['Wind', '', "'+40 mph gusts", 'closed', 'dealt with', "'-fine", '{"gust":40}']]);
    assert.deepEqual(readTable((await ask('reports.csv')).text).map((r) => [r.title, r.kind, r.farm, r.made_how]), [['Field report', 'field', 'Home Farm', 'on-demand']]);
  });
  test('another customer asking gets their own rows and none of ours', async () => {
    for (const file of FILES) {
      const res = await ask(file, { req: person(THEM) });
      assert.equal(res.status, 200, file);
      for (const ours of ['Home Farm', 'North', 'Field report', 'Frost']) assert.ok(!res.text.includes(ours), `${file} holds ${ours}`);
    }
    assert.deepEqual(JSON.parse((await ask('zones.geojson', { req: person(THEM) })).text).features.map((f) => f.properties.name), ['Their zone']);
  });
  test('a name that is not one of the six is not found, and nothing is read', async () => {
    for (const file of ['passwords.csv', 'constructor', 'toString', 'readme.txt', 'farms.json']) {
      const res = await ask(file);
      assert.deepEqual([res.status, res.json.error], [404, 'not_found'], file);
    }
    assert.deepEqual([w.asked, w.audits], [[], []]);
  });
  test('anything after a "?" is refused, and nothing is read', async () => {
    for (const [file, query] of [['', '?limit=5'], ['', '?part=2'], ['alerts.csv', '?tenant_id=' + THEM], ['everything.zip', '?format=xlsx'], ['everything.zip', '?part=2'],
      ['zones.geojson', '?x'], ['zones.geojson', '?part=0'], ['zones.geojson', '?part=10000'], ['zones.geojson', '?part=2&x=1']]) {
      const res = await ask(file, { query });
      assert.deepEqual([res.status, res.json.error], [400, 'no_parameters_accepted'], file + query);
    }
    assert.deepEqual([w.asked, w.audits], [[], []]);
    assert.equal((await ask('zones.geojson', { query: '?' })).status, 200, 'a bare "?" chooses nothing');
  });
});

describe('only the caller\'s own account', () => {
  test('staff working inside a customer\'s account are refused, nothing is read, and the attempt is recorded', async () => {
    const staff = () => ({ ...person(THEM, US), user: { sub: 'staff-1', tenant_id: US, roles: ['platform:admin'] } });
    for (const file of ['', 'farms.geojson', 'everything.zip']) {
      const res = await ask(file, { req: staff() });
      assert.deepEqual([res.status, res.json.error], [403, 'own_account_only'], file);
    }
    assert.deepEqual(w.asked, []);
    assert.deepEqual(w.audits, Array(3).fill({ tenant: THEM, who: 'staff-1', action: 'farm.data_export.refused', resource: 'farm.data_export', id: null, payload: { reason: 'own_account_only' } }));
  });
  test('a caller whose sign-in names no account is refused too', async () => {
    const res = await ask('farms.geojson', { req: { ...person(), user: { sub: 'u-9', tenant_id: null, roles: ['platform:admin'] } } });
    assert.deepEqual([res.status, res.json.error], [403, 'own_account_only']);
  });
});

describe('everything in one zip', () => {
  test('holds the six files exactly as they come one by one, and the guide', async () => {
    const res = await ask('everything.zip');
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/zip');
    assert.match(res.name, /^report-farm-everything-\d{4}-\d\d-\d\d\.zip$/);
    const zip = await JSZip.loadAsync(res.body, { checkCRC32: true });
    assert.deepEqual(Object.keys(zip.files).sort(), [...FILES, 'README.txt'].sort());
    for (const file of FILES) assert.equal(await zip.file(file).async('string'), (await ask(file)).text, file);
    const guide = await zip.file('README.txt').async('string');
    assert.match(guide, /for Home Farms LLC\./);
    assert.match(guide, /greenness-readings\.csv\s+4 greenness readings\r\n/);
    assert.deepEqual(res.contents.map((c) => `${c.file} ${c.included}/${c.total} ${c.cut}`),
      ['farms.geojson 2/2 false', 'parcels.geojson 1/1 false', 'zones.geojson 2/2 false', 'greenness-readings.csv 4/4 false', 'alerts.csv 2/2 false', 'reports.csv 1/1 false',
        'twins.geojson 2/2 false', 'scan-jobs.csv 1/1 false']);
  });
});

describe('twins and satellite builds', () => {
  test('twins come as GeoJSON with the studio\'s shape kept, on a farm or on none', async () => {
    const res = await ask('twins.geojson');
    assert.equal(res.status, 200);
    const doc = JSON.parse(res.text);
    assert.deepEqual(doc.features.map((f) => [f.properties.twin_id, f.properties.farm, f.geometry.type]), [['barn-1', 'Home Farm', 'Point'], ['pivot-1', null, 'Polygon']]);
    assert.deepEqual(doc.features[0].geometry.coordinates, [-93.68, 42]);
    assert.deepEqual(doc.features[1].properties.shape, { type: 'circle', center: [-93.7, 42.01], radiusM: 200 });
    assert.equal(doc.features[1].geometry.coordinates[0].length, 49);
    assert.equal(doc.features[0].properties.category, 'structure');
    assert.ok(!res.text.includes('Their barn'));
  });
  test('builds come as a table, only the caller\'s', async () => {
    const rows = readTable((await ask('scan-jobs.csv')).text);
    assert.deepEqual(rows.map((r) => [r.build_id, r.build, r.status, r.percent_done, r.service_job_id, r.started]),
      [['job-1', 'North field', 'complete', '100', 'g-1', day(3).toISOString()]]);
  });
  test('where the twin store\'s tables are not there, both files are there and empty', async () => {
    w.tables.clear();
    const list = await ask('');
    assert.deepEqual(list.json.data.files.slice(-2), [{ file: 'twins.geojson', total: 0 }, { file: 'scan-jobs.csv', total: 0 }]);
    const twins = await ask('twins.geojson');
    assert.equal(twins.status, 200);
    assert.deepEqual(JSON.parse(twins.text).features, []);
    assert.deepEqual(readTable((await ask('scan-jobs.csv')).text), []);
    assert.equal((await ask('scan-jobs.csv', { query: '?part=2' })).status, 404);
    const zip = await JSZip.loadAsync((await ask('everything.zip')).body);
    assert.ok(zip.file('twins.geojson') && zip.file('scan-jobs.csv'));
  });
});

describe('the limit', () => {
  test('cuts a file off, and says so in its name, in the answer and inside the file', async () => {
    const res = await ask('zones.geojson', { limits: { ...ROOMY, rows: 1 } });
    assert.deepEqual(res.contents, [{ file: 'zones.geojson', part: 1, first: 1, included: 1, total: 2, cut: true }]);
    assert.match(res.name, /-part-1\.geojson$/);
    const doc = JSON.parse(res.text);
    assert.deepEqual([doc.features.map((f) => f.properties.name), doc.report_farm], [['North'], { complete: false, part: 1, first: 1, included: 1, total: 2, more_parts: true }]);
    const csv = await ask('alerts.csv', { limits: { ...ROOMY, rows: 1 } });
    assert.deepEqual([csv.contents[0].cut, readTable(csv.text).map((a) => a.title)], [true, ['Frost is forecast']]);
    assert.match(csv.name, /-part-1\.csv$/);
  });
  test('in the zip, the name and the guide say which files are short', async () => {
    const res = await ask('everything.zip', { limits: { ...ROOMY, rows: 2 } });
    assert.match(res.name, /-partial\.zip$/);
    assert.deepEqual(res.contents.filter((c) => c.cut).map((c) => `${c.file} ${c.included}/${c.total}`), ['greenness-readings.csv 2/4']);
    const guide = await (await JSZip.loadAsync(res.body)).file('README.txt').async('string');
    assert.match(guide, /greenness-readings\.csv\s+NOT COMPLETE: 2 of 4 greenness readings \(those on the farms you added first\)/);
    assert.match(guide, /zones\.geojson\s+2 zones\r\n/);
    assert.match(guide, /at most 2 rows and about 16 MB/);
  });
  test('a reading at the cut is marked with the help of the one left out', async () => {
    const part = readTable((await ask('greenness-readings.csv', { limits: { ...ROOMY, rows: 2 } })).text);
    assert.deepEqual(part.map((r) => r.check), ['ok', 'ignored, likely haze']);   // not "waiting": the next pass is known, just not in the file
  });
  test('size stops a file as well, but never before its first row', async () => {
    const one = await ask('zones.geojson', { limits: { rows: 1000, bytes: 1 } });
    assert.deepEqual(one.contents, [{ file: 'zones.geojson', part: 1, first: 1, included: 1, total: 2, cut: true }]);
    const both = await ask('zones.geojson', { limits: { rows: 1000, bytes: 10_000 } });
    assert.deepEqual(both.contents, [{ file: 'zones.geojson', part: 1, first: 1, included: 2, total: 2, cut: false }]);
  });
  test('reading stops as soon as a file is full, however much more there is', async () => {
    w.rows['alerts.csv'] = Array.from({ length: 9000 }, (_, i) => ({ tenant: US, row: { farm: 'Home Farm', created_at: day(i % 300), title: `Alert ${i}`, status: 'open', farm_id: 'f1', alert_id: `a${i}` } }));
    const res = await ask('alerts.csv', { limits: { ...ROOMY, rows: 3 } });
    assert.deepEqual(res.contents, [{ file: 'alerts.csv', part: 1, first: 1, included: 3, total: 9000, cut: true }]);
    assert.deepEqual(w.asked, [LOCK, 'SELECT count(*)::int', 'DECLARE data_export', 'FETCH 2000', 'CLOSE data_export'], 'one batch, then the cursor is closed');
  });
  test('a long table is read in batches to its end', async () => {
    w.rows['alerts.csv'] = Array.from({ length: 4500 }, (_, i) => ({ tenant: US, row: { farm: 'Home Farm', created_at: day(i % 300), title: `Alert ${i}`, status: 'open', farm_id: 'f1', alert_id: `a${i}` } }));
    const res = await ask('alerts.csv');
    assert.deepEqual(res.contents, [{ file: 'alerts.csv', part: 1, first: 1, included: 4500, total: 4500, cut: false }]);
    assert.equal(readTable(res.text).length, 4500);
    assert.deepEqual(w.asked.filter((q) => q.startsWith('FETCH')), ['FETCH 2000', 'FETCH 2000', 'FETCH 2000']);
    w.asked = []; w.rows['alerts.csv'].length = 4000;   // exactly two batches: the third comes back empty
    assert.equal((await ask('alerts.csv')).contents[0].included, 4000);
    assert.equal(w.asked.filter((q) => q.startsWith('FETCH')).length, 3);
  });
  test('outlines are fetched a few at a time', async () => {
    await ask('farms.geojson');
    assert.deepEqual(w.asked, [LOCK, 'SELECT count(*)::int', 'DECLARE data_export', 'FETCH 20', 'CLOSE data_export']);
  });
});

describe('a file too large for one download comes in parts', () => {
  const alerts = (k) => Array.from({ length: k }, (_, i) => ({ tenant: US, row: { farm: 'Home Farm', created_at: day(100 - i), title: `Alert ${i}`, status: 'open', farm_id: 'f1', alert_id: `a${i}` } }));
  test('each next part goes on where the last stopped, and together they are the whole file', async () => {
    w.rows['alerts.csv'] = alerts(9);
    const whole = readTable((await ask('alerts.csv')).text);
    const small = { ...ROOMY, rows: 4 };
    const parts = [];
    for (const part of [1, 2, 3]) parts.push(await ask('alerts.csv', { limits: small, query: part === 1 ? '' : `?part=${part}` }));
    assert.deepEqual(parts.map((r) => r.contents), [
      [{ file: 'alerts.csv', part: 1, first: 1, included: 4, total: 9, cut: true }],
      [{ file: 'alerts.csv', part: 2, first: 5, included: 4, total: 9, cut: true }],
      [{ file: 'alerts.csv', part: 3, first: 9, included: 1, total: 9, cut: false }],
    ]);
    assert.deepEqual(parts.map((r) => r.name.replace(/\d{4}-\d\d-\d\d/, 'DAY')), ['report-farm-alerts-DAY-part-1.csv', 'report-farm-alerts-DAY-part-2.csv', 'report-farm-alerts-DAY-part-3.csv']);
    assert.deepEqual(parts.flatMap((r) => readTable(r.text)), whole);
    assert.equal((await ask('alerts.csv', { limits: small, query: '?part=1' })).body.toString(), parts[0].body.toString(), '?part=1 is the first part');
    const after = await ask('alerts.csv', { limits: small, query: '?part=4' });
    assert.deepEqual([after.status, after.json.error], [404, 'no_such_part']);
    assert.equal(w.audits.filter((a) => a.action === 'farm.data_export.download').length, 5, 'the whole file and every part that was sent are recorded, the missing part is not');
  });
  test('outlines come in parts too, and say which part they are', async () => {
    const two = await ask('zones.geojson', { limits: { ...ROOMY, rows: 1 }, query: '?part=2' });
    assert.deepEqual(JSON.parse(two.text).report_farm, { complete: false, part: 2, first: 2, included: 1, total: 2, more_parts: false });
    assert.deepEqual(JSON.parse(two.text).features.map((f) => f.properties.name), ['South']);
  });
  test('readings in a later part are marked as in the whole file', async () => {
    const whole = readTable((await ask('greenness-readings.csv')).text);
    for (const rows of [1, 2, 3]) {
      const got = [];
      for (let part = 1; ; part++) {
        const r = await ask('greenness-readings.csv', { limits: { ...ROOMY, rows }, query: `?part=${part}` });
        if (r.status === 404) break;
        got.push(...readTable(r.text));
      }
      assert.deepEqual(got, whole, `${rows} a part`);
    }
  });
  test('a whole file is one part and is not named as one', async () => {
    const r = await ask('alerts.csv');
    assert.doesNotMatch(r.name, /part|partial/);
  });
});

describe('the size of an outline file counts everything written for each outline', () => {
  test('large settings stop a file at its size, and the file says it is not complete (security review)', async () => {
    w.rows['zones.geojson'] = [0, 1, 2].map((i) => ({ tenant: US, row: { geometry: SQUARE, zone_id: `z${i}`, name: `Z${i}`, farm_id: 'f1', farm: 'Home Farm', settings: { note: 'x'.repeat(200_000) }, tags: [], created_at: day(i) } }));
    const res = await ask('zones.geojson', { limits: { rows: 100_000, bytes: 4096, atOnce: 2 } });
    assert.deepEqual(res.contents, [{ file: 'zones.geojson', part: 1, first: 1, included: 1, total: 3, cut: true }], 'only the first, which is always taken');
    assert.ok(res.body.length < 210_000, `${res.body.length} bytes`);
    // Room for two: the second fits, the third does not.
    const one = Buffer.byteLength(JSON.stringify(JSON.parse(res.text).features[0])) + 2;
    const two = await ask('zones.geojson', { limits: { rows: 100_000, bytes: one * 2 + 10, atOnce: 2 } });
    assert.deepEqual([two.contents[0].included, two.contents[0].cut], [2, true]);
    assert.ok(two.body.length <= one * 2 + 10 + 200, 'the file is no larger than the limit, apart from its frame');
  });
});

describe('downloads at the same time', () => {
  const OTHER = 'cccccccc-0000-4000-8000-000000000003';
  // Starts a download that stays open until `release()` is called.
  function pause() {
    let release; w.hold = new Promise((r) => { release = r; });
    return () => { w.hold = null; release(); };
  }
  test('one account makes one at a time; the second is refused, nothing is read and nothing recorded', async () => {
    const routes = handlers(kit, ROOMY);
    const release = pause();
    const first = ask('everything.zip', { routes });
    await new Promise((r) => { setImmediate(r); });
    const second = await ask('alerts.csv', { routes });
    assert.deepEqual([second.status, second.json.error], [429, 'export_in_progress']);
    release();
    assert.equal((await first).status, 200);
    assert.equal(w.audits.length, 1, 'only the download that was made');
    assert.equal((await ask('alerts.csv', { routes })).status, 200, 'once it is done, the next one goes ahead');
  });
  test('the server makes only a few at once, whoever asks', async () => {
    const routes = handlers(kit, { ...ROOMY, atOnce: 2 });
    const release = pause();
    const running = [ask('everything.zip', { routes }), ask('everything.zip', { routes, req: person(THEM) })];
    await new Promise((r) => { setImmediate(r); });
    const third = await ask('farms.geojson', { routes, req: person(OTHER) });
    assert.deepEqual([third.status, third.json.error], [429, 'busy_try_again']);
    release();
    assert.deepEqual((await Promise.all(running)).map((r) => r.status), [200, 200]);
    assert.equal((await ask('farms.geojson', { routes, req: person(OTHER) })).status, 200);
  });
  test('a download running in another server process for the same account is honoured', async () => {
    w.locked.add(US);
    const res = await ask('zones.geojson');
    assert.deepEqual([res.status, res.json.error], [429, 'export_in_progress']);
    assert.deepEqual([w.open, w.audits], [0, []], 'nothing read, nothing recorded');
    assert.equal((await ask('zones.geojson', { req: person(THEM) })).status, 200, 'another account is not held up');
  });
  test('a download that failed lets the next one go ahead', async () => {
    const routes = handlers(kit, ROOMY);
    w.failOn = 'FETCH';
    await assert.rejects(ask('alerts.csv', { routes }));
    w.failOn = null;
    assert.equal((await ask('alerts.csv', { routes })).status, 200);
  });
  test('looking at the list is never held up', async () => {
    const routes = handlers(kit, ROOMY);
    const release = pause();
    const first = ask('everything.zip', { routes });
    await new Promise((r) => { setImmediate(r); });
    assert.equal((await ask('', { routes })).status, 200);
    release(); await first;
  });
});

describe('what is recorded', () => {
  test('every download: who, which file, its name, its size and what it held', async () => {
    const one = await ask('zones.geojson');
    const zip = await ask('everything.zip', { limits: { ...ROOMY, rows: 2 } });
    assert.deepEqual(w.audits, [
      { tenant: US, who: 'u-1', action: 'farm.data_export.download', resource: 'farm.data_export', id: 'zones.geojson', payload: { name: one.name, bytes: one.body.length, contents: one.contents } },
      { tenant: US, who: 'u-1', action: 'farm.data_export.download', resource: 'farm.data_export', id: 'everything.zip', payload: { name: zip.name, bytes: zip.body.length, contents: zip.contents } },
    ]);
  });
  test('a download that failed is not recorded as one, and its cursor is not left open', async () => {
    w.failOn = 'FETCH';
    await assert.rejects(ask('alerts.csv'), /the database said no/);
    assert.deepEqual([w.audits, w.open, w.closed], [[], 1, 1]);
    w.failOn = 'DECLARE';
    await assert.rejects(ask('everything.zip'), /the database said no/);
    assert.deepEqual(w.audits, []);
  });
  test('asking twice gives the same bytes: nothing in a file depends on when it was made', async () => {
    for (const file of FILES) assert.deepEqual((await ask(file)).body, (await ask(file)).body, file);
  });
  test('every cursor that was opened was closed', async () => {
    await ask('everything.zip');
    assert.deepEqual([w.open, w.closed], [8, 8]);
  });
});
