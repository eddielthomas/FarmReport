// Regional trends (regional-intel): the disclosure rule and that the SQL keeps the same
// numbers, each farm's own monthly numbers, saying yes, staff areas, the draft words being
// the same in code and in the notes, and FARM_RF2 off meaning no routes.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGPASSWORD: 'none', PGDATABASE: 'nothing_test' });
const R = await import('../../api/v1/farm/features/regional-intel/rules.mjs');
const { AGREEMENT, SHARE_VERSION, DRAFT_VERSIONS } = await import('../../api/v1/farm/features/regional-intel/agreement.mjs');
const { CONSENT_VERSION } = await import('../../api/v1/farm/features/_rf2/shared.mjs');
const feature = await import('../../api/v1/farm/features/regional-intel/feature.mjs');

const SQL = readFileSync(new URL('../../api/v1/db/sql/684_feat_regional-intel.sql', import.meta.url), 'utf8');
const DOC = readFileSync(new URL('../../../docs/features/regional-intel.md', import.meta.url), 'utf8');

// rows for cellOf: [customer, value, acres]
const rows = (list) => list.map(([tenantId, value, acres = 100], i) => ({ tenantId, farmId: `f${i}`, value, acres }));

describe('the disclosure rule', () => {
  test('the SQL function holds the same thresholds, steps and bands as rules.mjs', () => {
    assert.match(SQL, new RegExp(`v_min_farms\\s+CONSTANT INT := ${R.MIN_FARMS};`));
    assert.match(SQL, new RegExp(`v_min_customers\\s+CONSTANT INT := ${R.MIN_CUSTOMERS};`));
    assert.match(SQL, new RegExp(`v_max_top_share\\s+CONSTANT FLOAT8 := ${R.MAX_TOP_SHARE};`));
    assert.match(SQL, new RegExp(`WHEN 'greenness' THEN ${R.STEPS.greenness} WHEN 'water_in' THEN ${R.STEPS.water_in} ELSE ${R.STEPS.event_coverage} END`));
    assert.equal(R.STEPS.event_coverage, R.STEPS.probe_response);
    assert.match(SQL, /WHEN s\.n >= 50 THEN '50 or more' WHEN s\.n >= 20 THEN '20 to 49' WHEN s\.n >= 10 THEN '10 to 19' ELSE '5 to 9' END/);
    assert.deepEqual(R.BANDS.map(([n, w]) => [n, w]), [[50, '50 or more'], [20, '20 to 49'], [10, '10 to 19'], [5, '5 to 9']]);
    // The thresholds are constants, not arguments: nobody can call it with looser ones.
    assert.match(SQL, /regional_intel_cells\(p_area UUID, p_share_version TEXT, p_consent_version TEXT, p_months INT DEFAULT 12\)/);
    assert.match(SQL, /SECURITY DEFINER SET search_path = pg_catalog, public/);
    assert.match(SQL, /REVOKE ALL ON FUNCTION farm\.regional_intel_cells\(UUID, TEXT, TEXT, INT\) FROM PUBLIC;/);
    // What it returns has no column that could carry a farm, a zone or an account.
    const ret = /RETURNS TABLE \(([^)]*)\)/.exec(SQL)[1];
    assert.deepEqual(ret.split(',').map((s) => s.trim().split(' ')[0]), ['period', 'crop', 'stage', 'metric', 'farms', 'low', 'middle', 'high']);
  });
  test('count bands', () => {
    assert.deepEqual([0, 4, 5, 9, 10, 19, 20, 49, 50, 500].map(R.band), [null, null, '5 to 9', '5 to 9', '10 to 19', '10 to 19', '20 to 49', '20 to 49', '50 or more', '50 or more']);
  });
  test('rounding to the step, halves away from zero, as the SQL does', () => {
    assert.equal(R.roundTo(0.63, 0.02), 0.64);   // 0.63 / 0.02 is 31.4999… in floating point
    assert.equal(R.roundTo(0.61, 0.02), 0.62);
    assert.equal(R.roundTo(0.6049, 0.02), 0.6);
    assert.equal(R.roundTo(0.375, 0.05), 0.4);
    assert.equal(R.roundTo(0.324, 0.05), 0.3);
    assert.equal(R.roundTo(1.25, 0.1), 1.3);
    assert.equal(R.roundTo(-0.03, 0.02), -0.04);
    assert.equal(R.roundTo(0, 0.05), 0);
    assert.equal(R.roundTo(null, 0.05), null);
    assert.equal(R.roundTo(Number.NaN, 0.05), null);
  });
  test('quartiles interpolate as percentile_cont does', () => {
    assert.equal(R.quantile([1, 2, 3, 4, 5], 0.25), 2);
    assert.equal(R.quantile([1, 2, 3, 4], 0.5), 2.5);
    assert.equal(R.quantile([1, 2, 3, 4], 0.25), 1.75);
    assert.equal(R.quantile([7], 0.75), 7);
    assert.equal(R.quantile([], 0.5), null);
  });
  test('fewer than 5 farms: not shown', () => {
    assert.equal(R.cellOf('greenness', rows([['a', 0.5], ['b', 0.6], ['c', 0.7], ['a', 0.5]])), null);
    assert.equal(R.refusal({ farms: 4, customers: 4, topFarms: 1, topAcres: 1, acres: 4 }), 'too_few_farms');
  });
  test('5 farms from only 2 customers: not shown', () => {
    assert.equal(R.cellOf('greenness', rows([['a', 0.5], ['a', 0.6], ['b', 0.7], ['b', 0.5], ['b', 0.4]])), null);
  });
  test('one customer with more than half the farms: not shown', () => {
    assert.equal(R.cellOf('greenness', rows([['a', 0.5], ['a', 0.6], ['a', 0.7], ['b', 0.5], ['c', 0.4]])), null);
    assert.equal(R.refusal({ farms: 5, customers: 3, topFarms: 3, topAcres: 100, acres: 500 }), 'one_customer_has_most_farms');
  });
  test('one customer with more than half the acres: not shown', () => {
    assert.equal(R.cellOf('greenness', rows([['a', 0.5, 600], ['b', 0.6], ['b', 0.7], ['c', 0.5], ['c', 0.4]])), null);
    assert.equal(R.refusal({ farms: 6, customers: 3, topFarms: 2, topAcres: 501, acres: 1000 }), 'one_customer_has_most_acres');
  });
  test('exactly half is allowed', () => {
    assert.equal(R.refusal({ farms: 6, customers: 3, topFarms: 3, topAcres: 500, acres: 1000 }), null);
  });
  test('a group that passes: band and rounded quartiles, nothing else', () => {
    const cell = R.cellOf('greenness', rows([['a', 0.512], ['a', 0.597], ['b', 0.633], ['b', 0.701], ['c', 0.689], ['c', 0.455]]));
    // sorted 0.455 0.512 0.597 0.633 0.689 0.701: quartiles 0.53325, 0.615, 0.675
    assert.deepEqual(cell, { farms: '5 to 9', low: 0.54, middle: 0.62, high: 0.68 });
    assert.deepEqual(Object.keys(cell), ['farms', 'low', 'middle', 'high']);
  });
  test('shares round to 5 points and inches to a tenth', () => {
    const shares = R.cellOf('probe_response', rows([['a', 0.5], ['b', 0.6667], ['c', 0.75], ['a', 1], ['b', 0.3333]]));
    assert.deepEqual(shares, { farms: '5 to 9', low: 0.5, middle: 0.65, high: 0.75 });
    const inches = R.cellOf('water_in', rows([['a', 1.234], ['b', 2.51], ['c', 3.04], ['a', 0.97], ['b', 2.2]]));
    assert.deepEqual(inches, { farms: '5 to 9', low: 1.2, middle: 2.2, high: 2.5 });
  });
});

describe('a farm\'s own numbers', () => {
  const reading = (value, status = 'ok') => ({ date: '2026-12-10T00:00:00Z', value, status });
  test('greenness: each zone\'s middle clear reading, then the middle of the zones', () => {
    const g = R.greenness([
      { acres: 10, readings: [reading(0.5), reading(0.7), reading(0.6)] },             // 0.6
      { acres: 20, readings: [reading(0.8), reading(0.2, 'unconfirmed')] },           // 0.8
      { acres: 30, readings: [reading(0.4, 'rejected'), reading(null), reading(2)] }, // nothing clear
    ]);
    assert.deepEqual(g, { value: 0.7, support: 4, zones: 2, acres: 30 });
  });
  test('greenness: no clear reading is no number, not zero', () => {
    assert.equal(R.greenness([{ acres: 10, readings: [reading(0.5, 'unconfirmed')] }, { acres: 5, readings: [] }]), null);
  });
  const probes = (depth, ...rises) => rises.map((rise) => ({ depth_cm: depth, rise }));
  test('a watering is judged only when rain-free, alone in its period, and a depth has three probes', () => {
    const dry = { rain_mm: 0, overlapped: false };
    assert.deepEqual(R.judgeWatering(dry, probes(30, 0.004, 0.003, 0.001)), { judged: true, responded: true });
    assert.deepEqual(R.judgeWatering(dry, probes(30, 0.004, 0.001, 0.001)), { judged: true, responded: false });
    assert.deepEqual(R.judgeWatering({ rain_mm: 2, overlapped: false }, probes(30, 0.01, 0.01, 0.01)), { judged: false, responded: false });
    assert.deepEqual(R.judgeWatering({ rain_mm: null, overlapped: false }, probes(30, 0.01, 0.01, 0.01)), { judged: false, responded: false });
    assert.deepEqual(R.judgeWatering({ rain_mm: '', overlapped: false }, probes(30, 0.01, 0.01, 0.01)), { judged: false, responded: false });
    assert.deepEqual(R.judgeWatering({ rain_mm: 0, overlapped: true }, probes(30, 0.01, 0.01, 0.01)), { judged: false, responded: false });
    assert.deepEqual(R.judgeWatering(dry, probes(30, 0.01, 0.01)), { judged: false, responded: false });
    assert.deepEqual(R.judgeWatering(dry, probes(30, 0.01, 0.01, null)), { judged: false, responded: false });
    // One depth that can be judged is enough; a response at any judged depth counts.
    assert.deepEqual(R.judgeWatering(dry, [...probes(30, 0.0, 0.0, 0.0), ...probes(60, 0.005, 0.006, 0.0)]), { judged: true, responded: true });
  });
  test('waterings: coverage needs 3 waterings, response needs 3 judged ones', () => {
    const w = (judged, responded) => ({ judged, responded });
    const two = R.waterings([{ acres: 10, waterings: [w(true, true), w(true, false)] }]);
    assert.deepEqual(two, { event_coverage: null, probe_response: null });
    const some = R.waterings([{ acres: 10, waterings: [w(true, true), w(false, false), w(true, false)] }, { acres: 5, waterings: [w(false, false)] }]);
    assert.deepEqual(some.event_coverage, { value: 0.5, support: 4, zones: 2, acres: 15 });
    assert.equal(some.probe_response, null);   // only 2 judged
    const enough = R.waterings([{ acres: 10, waterings: [w(true, true), w(true, false), w(true, true)] }]);
    assert.deepEqual(enough.probe_response, { value: 0.6667, support: 3, zones: 1, acres: 10 });
  });
  const r = (day, v, ok = true) => ({ t: Date.parse(`${day}T12:00:00Z`), v, ok, day });
  test('meters: a register that went down, or a failed interval reading, makes the delivery unknown', () => {
    const reg = { mode: 'total', readings: [r('2026-11-30', 1000), r('2026-12-02', 1500), r('2026-12-05', 2100)] };
    assert.equal(R.deliveredLitres([reg], '2026-12-01', '2026-12-31'), 1100);
    assert.equal(R.deliveredLitres([{ mode: 'total', readings: [r('2026-12-01', 1000), r('2026-12-02', 900)] }], '2026-12-01', '2026-12-31'), null);
    assert.equal(R.deliveredLitres([{ mode: 'interval', readings: [r('2026-12-01', 50), r('2026-12-02', null, false)] }], '2026-12-01', '2026-12-31'), null);
    assert.equal(R.deliveredLitres([{ mode: 'interval', readings: [r('2026-12-01', 50), r('2026-12-02', 70)] }], '2026-12-01', '2026-12-31'), 120);
    assert.equal(R.deliveredLitres([{ mode: 'interval', readings: [r('2026-11-20', 50)] }], '2026-12-01', '2026-12-31'), null);   // nothing in the period
    assert.equal(R.deliveredLitres([], '2026-12-01', '2026-12-31'), null);
  });
  test('inches only over a checked wetted area, and only with a known delivery', () => {
    // 25,400 litres over 1,000 m² is 25.4 mm, one inch.
    assert.deepEqual(R.waterInches([{ acres: 1, litres: 25_400, wetted_m2: 1000 }, { acres: 2, litres: null, wetted_m2: 500 }, { acres: 3, litres: 9000, wetted_m2: null }]),
      { value: 1, support: 1, zones: 1, acres: 1 });
    assert.equal(R.waterInches([{ acres: 1, litres: null, wetted_m2: 1000 }]), null);
    assert.equal(R.waterInches([{ acres: 1, litres: 0, wetted_m2: 1000 }]).value, 0);   // a known nothing is zero
  });
  test('contributions: per crop and stage; without the data agreement only greenness', () => {
    const z = (crop, stage, acres, values, extra = {}) => ({ crop, stage, acres, readings: values.map((v) => reading(v)), waterings: [], litres: null, wetted_m2: null, ...extra });
    const zones = [
      z('corn-grain', 'mid', 40, [0.7]), z('corn-grain', 'mid', 60, [0.8]),
      z('soybeans', 'late', 30, [0.5], { litres: 25_400, wetted_m2: 1000 }),
      z('soybeans', 'harvested', 30, [0.5]), z('Bad crop', 'mid', 30, [0.5]),
    ];
    assert.deepEqual(R.contributions(zones, { records: false }).map((c) => [c.crop, c.stage, c.metric, c.value, c.acres]),
      [['corn-grain', 'mid', 'greenness', 0.75, 100], ['soybeans', 'late', 'greenness', 0.5, 30]]);
    assert.deepEqual(R.contributions(zones, { records: true }).map((c) => [c.crop, c.stage, c.metric, c.value]),
      [['corn-grain', 'mid', 'greenness', 0.75], ['soybeans', 'late', 'greenness', 0.5], ['soybeans', 'late', 'water_in', 1]]);
  });
  test('the farm\'s own month and day, in its own time zone', () => {
    assert.equal(R.monthOf('2026-12-29'), '2026-12-01');
    assert.equal(R.nextMonth('2026-12-01'), '2027-01-01');
    assert.equal(R.nextMonth('2026-02-01'), '2026-03-01');
    assert.equal(R.dayIn('America/Chicago', '2027-01-01T03:00:00Z'), '2026-12-31');
    assert.equal(R.dayIn('Not/AZone', '2027-01-01T03:00:00Z'), '2027-01-01');
  });
});

describe('saying yes', () => {
  test('the yes must name the current words', () => {
    assert.deepEqual(R.readGive({ version: SHARE_VERSION }, SHARE_VERSION), {});
    for (const [body, error] of [[{ version: 'v1' }, 'not_the_current_version'], [{ version: 'r1-draft' }, 'not_the_current_version'], [{}, 'version_must_be_text'],
      [{ version: 1 }, 'version_must_be_text'], [{ version: 'x'.repeat(33) }, 'version_must_be_text'], [[], 'invalid_body'], [null, 'invalid_body'], ['r1-draft', 'invalid_body']]) {
      assert.deepEqual(R.readGive(body, SHARE_VERSION), { error }, JSON.stringify(body));
    }
  });
  test('where it stands', () => {
    const h = [{ id: 'k1', version: SHARE_VERSION, given_at: '2026-12-20T10:00:00Z', given_by: 'Olive', revoked_at: null, revoked_by: null }];
    const s = R.standing({ id: 'k1', version: SHARE_VERSION, given_at: '2026-12-20T10:00:00Z' }, h, SHARE_VERSION);
    assert.deepEqual([s.state, s.live.given_by, s.live.given_at], ['given', 'Olive', '2026-12-20T10:00:00.000Z']);
    assert.equal(R.standing({ id: 'k0', version: 'r0', given_at: '2026-01-01T00:00:00Z' }, [], SHARE_VERSION).state, 'outdated');
    assert.deepEqual(R.standing(null, [], SHARE_VERSION), { state: 'not_given', current_version: SHARE_VERSION, live: null, history: [] });
  });
  test('a yes given to the draft wording is not a yes to the approved words', () => {
    assert.deepEqual([...DRAFT_VERSIONS], ['r1-draft']);
    for (const v of DRAFT_VERSIONS) {
      assert.notEqual(v, SHARE_VERSION);
      assert.equal(R.standing({ id: 'k1', version: v, given_at: '2026-12-20T10:00:00Z' }, [], SHARE_VERSION).state, 'outdated', v);
      assert.deepEqual(R.readGive({ version: v }, SHARE_VERSION), { error: 'not_the_current_version' }, v);
    }
  });
});

describe('the words', () => {
  test('approved as r1 (owner, 2026-12-29), their own version, never the data agreement\'s', () => {
    assert.equal(AGREEMENT.draft, false);
    assert.equal(AGREEMENT.version, SHARE_VERSION);
    assert.equal(SHARE_VERSION, 'r1');
    assert.doesNotMatch(SHARE_VERSION, /draft/);
    assert.notEqual(SHARE_VERSION, CONSENT_VERSION);
    assert.match(AGREEMENT.paragraphs[0], /separate from your data agreement/);
  });
  test('they state the rule with the same numbers as the code', () => {
    const all = AGREEMENT.paragraphs.join(' ');
    assert.ok(all.includes(`at least ${R.MIN_FARMS} farms from at least ${R.MIN_CUSTOMERS} different customers`));
    assert.equal(R.MAX_TOP_SHARE, 0.5);
    assert.ok(all.includes('more than half of its farms or more than half of its acres'));
    assert.ok(all.includes('You can stop at any time'));
    assert.ok(all.includes('remove this farm\'s numbers straight away'));
  });
  test('the notes carry the same words, marked as approved', () => {
    assert.ok(DOC.includes(`version ${SHARE_VERSION}`));
    assert.ok(DOC.includes(`**${AGREEMENT.title}**`));
    for (const p of AGREEMENT.paragraphs) assert.ok(DOC.includes(`> ${p}`), `missing from the notes: ${p.slice(0, 60)}…`);
    assert.ok(DOC.includes('### The words, version r1 (approved)'));
    assert.doesNotMatch(DOC, /DRAFT/);
  });
  test('no promise of savings, yield or safety', () => {
    assert.doesNotMatch(AGREEMENT.paragraphs.join(' '), /sav(e|ing)|yield|safe|guarantee|anonymous/i);
  });
});

describe('areas set up by staff', () => {
  const sq = (lon, lat, d) => ({ type: 'Polygon', coordinates: [[[lon, lat], [lon + d, lat], [lon + d, lat + d], [lon, lat + d], [lon, lat]]] });
  test('a good area', () => {
    const a = R.readArea({ name: '  Westside   Irrigation District ', kind: 'district', outline: sq(-93, 42, 0.2) });
    assert.equal(a.name, 'Westside Irrigation District');
    assert.equal(a.kind, 'district');
    assert.equal(JSON.parse(a.outline).type, 'MultiPolygon');
  });
  test('bad input is refused', () => {
    const outline = sq(-93, 42, 0.2);
    for (const [body, error] of [
      [null, 'invalid_body'], [[], 'invalid_body'], [{ name: 'A', kind: 'district', outline }, 'invalid_name'],
      [{ name: 'Area', kind: 'state', outline }, 'invalid_kind'], [{ name: 'Area', kind: 'district', outline: null }, 'invalid_outline'],
      [{ name: 'Area', kind: 'district', outline: { type: 'Point', coordinates: [1, 2] } }, 'invalid_outline'],
      [{ name: 'Area', kind: 'district', outline: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0.5]]] } }, 'invalid_outline'],
      [{ name: 'Area', kind: 'district', outline: { type: 'Polygon', coordinates: [[[0, 0], [200, 0], [1, 1], [0, 0]]] } }, 'invalid_outline'],
      [{ name: 'Area', kind: 'district', outline, tenant_id: 'x' }, 'unknown_field'],
      [{ name: 'Area', kind: 'district', outline: { type: 'Polygon', coordinates: [[...Array.from({ length: 5001 }, (_, i) => [i / 10000, 0]), [0, 0]]] } }, 'outline_too_detailed'],
    ]) assert.deepEqual(R.readArea(body), { error }, JSON.stringify(body).slice(0, 80));
  });
});

describe('cells for the screen', () => {
  test('grouped by measure, crop and stage, months newest first; unknown rows dropped', () => {
    const cells = [
      { period: '2026-11-01', crop: 'corn-grain', stage: 'mid', metric: 'greenness', farms: '5 to 9', low: 0.5, middle: 0.6, high: 0.7 },
      { period: '2026-12-01', crop: 'corn-grain', stage: 'mid', metric: 'greenness', farms: '10 to 19', low: 0.52, middle: 0.62, high: 0.72 },
      { period: new Date('2026-12-01T00:00:00Z'), crop: 'alfalfa-hay', stage: 'late', metric: 'water_in', farms: '5 to 9', low: 1.1, middle: 1.5, high: 2 },
      { period: '2026-12-01', crop: 'corn-grain', stage: 'mid', metric: 'secret', farms: '5 to 9', low: 1, middle: 1, high: 1 },
      { period: '2026-12-01', crop: 'corn-grain', stage: 'ripe', metric: 'greenness', farms: '5 to 9', low: 1, middle: 1, high: 1 },
    ];
    const g = R.groupCells(cells);
    assert.deepEqual(g.map((x) => [x.metric, x.crop_name, x.stage_name, x.months.map((m) => m.month)]),
      [['greenness', 'Corn for grain', 'Full cover', ['2026-12-01', '2026-11-01']], ['water_in', 'Alfalfa hay', 'Ripening', ['2026-12-01']]]);
    assert.deepEqual(g[0].months[0], { month: '2026-12-01', farms: '10 to 19', low: 0.52, middle: 0.62, high: 0.72 });
  });
  test('crop names: the grower\'s list, or the key in words', () => {
    assert.equal(R.cropName('corn-grain'), 'Corn for grain');
    assert.equal(R.cropName('hemp-fiber'), 'Hemp fiber');
    assert.equal(R.cropName('constructor'), 'Constructor');   // own keys only
    assert.equal(R.stageName('toString'), null);
  });
});

describe('FARM_RF2 off', () => {
  test('no routes and no worker are added', () => {
    assert.deepEqual(feature.default.routes, []);
    assert.deepEqual(feature.default.workers, []);
    assert.equal(feature.routes.length, 8);
  });
  test('every handler answers 404 without touching the database', async () => {
    for (const r of feature.routes) {
      const res = { status: null, writeHead(s) { this.status = s; return this; }, setHeader() {}, write() {}, end() {} };
      const req = { url: r.path, method: r.method, headers: {}, tenant: { id: '00000000-0000-4000-8000-000000000001' }, user: { roles: [] }, on() {} };
      await r.handler(req, res, { farmId: '00000000-0000-4000-8000-000000000002', areaId: '00000000-0000-4000-8000-000000000003', accountId: '00000000-0000-4000-8000-000000000004' });
      assert.equal(res.status, 404, `${r.method} ${r.path}`);
    }
    assert.equal(await feature.workers[0].run(), 0);
  });
  test('the stop route has no capability, so a farm can always stop; the yes needs an owner', () => {
    const find = (m, p) => feature.routes.find((r) => r.method === m && r.path === p);
    assert.deepEqual([find('DELETE', '/farm/farms/:farmId/regional-share').capability, find('DELETE', '/farm/farms/:farmId/regional-share').needs], [undefined, 'owner']);
    assert.deepEqual([find('POST', '/farm/farms/:farmId/regional-share').capability, find('POST', '/farm/farms/:farmId/regional-share').needs], ['regional-intel', 'owner']);
    for (const r of feature.routes.filter((x) => x.path.includes('/accounts/'))) assert.equal(r.needs, 'operator');
    for (const r of feature.routes.filter((x) => x.method === 'GET' && !x.path.includes('/accounts/'))) assert.deepEqual([r.capability, r.reading, r.needs], ['regional-intel', true, 'view']);
  });
});
