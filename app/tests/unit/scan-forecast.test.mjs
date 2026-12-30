// scan-forecast: the draft contract, the honesty rules, the reports' rules and the adapter.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { check, present, toSignals, atLeastT1, MIN_SEASONS, YIELD_UNITS } from '../../api/v1/farm/features/scan-forecast/contract.mjs';
import { composeYield, composeContract, contractStatus, readContract, production, cropName } from '../../api/v1/farm/features/scan-forecast/rules.mjs';
import { fetchIssue, configured } from '../../api/v1/farm/features/scan-forecast/adapter.mjs';
import { doc, forecast } from '../fixtures/scan-forecast-docs.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const L = (...l) => new Set(l.length ? l : ['z1']);
const refusedWith = (d, error, labels = L()) => { const r = check(d, labels); assert.equal(r.ok, false, JSON.stringify(r)); assert.equal(r.error, error); return r; };

// A stored row as store.mjs gives it, from one checked forecast's variable.
function rowOf(f, variable, over = {}) {
  const x = f.variables[variable];
  return {
    variable, origin: f.origin, tier: f.tier, label: f.label, history_seasons: f.history_seasons,
    abstain: x?.abstain ?? null, crop: x?.crop ?? null, unit: x?.unit ?? null, season: x?.season ?? null,
    ranges: x?.abstain ? null : variable === 'greenness' ? { horizon: x.horizon, steps: x.steps } : { p10: x.p10, p50: x.p50, p90: x.p90 },
    issued_at: '2026-12-28T06:00:00.000Z', model_version: '0.0.1', basis: f.basis, ...over,
  };
}
const checked1 = (over = {}) => check(doc([forecast('z1', over)]), L()).forecasts[0];

// Every number in a body sits in a { low, high } pair (or is a count, acres or a year), and
// no middle value or bare 'value' is anywhere.
function rangesOnly(body, path = '$') {
  if (Array.isArray(body)) return body.forEach((x, i) => rangesOnly(x, `${path}[${i}]`));
  if (!body || typeof body !== 'object') return;
  for (const k of ['p50', 'value', 'point', 'mean', 'median', 'estimate']) assert.ok(!Object.hasOwn(body, k), `${path} has ${k}`);
  if ('low' in body || 'high' in body) assert.ok('low' in body && 'high' in body, `${path} has half a range`);
  for (const [k, v] of Object.entries(body)) rangesOnly(v, `${path}.${k}`);
}

describe('the draft contract', () => {
  test('a good document is read whole', () => {
    const r = check(doc(), L());
    assert.equal(r.ok, true);
    assert.equal(r.forecasts.length, 1);
    assert.deepEqual(r.forecasts[0].variables.yield, { crop: 'corn', unit: 'bu/ac', season: 2027, p10: 150, p50: 168, p90: 185 });
  });
  test('wrong schema, unsupported version, unknown fields are refused', () => {
    refusedWith(doc(undefined, { schema: 'farm.forecast.v1' }), 'wrong_schema');
    refusedWith(doc(undefined, { version: '1.0.0' }), 'unsupported_version');
    refusedWith({ ...doc(), extra: 1 }, 'unexpected_field');
    refusedWith(doc([forecast('z1', { yield: { ...forecast().yield, colour: 'x' } })]), 'unexpected_field');
  });
  test('rule 1: a single number is refused, also a range with no width', () => {
    refusedWith(doc([forecast('z1', { yield: { crop: 'corn', unit: 'bu/ac', season: 2027, value: 168 } })]), 'point_not_range');
    refusedWith(doc([forecast('z1', { yield: { crop: 'corn', unit: 'bu/ac', season: 2027, p10: 168, p90: 168 } })]), 'point_not_range');
    refusedWith(doc([forecast('z1', { harvest_window: { crop: 'corn', p10: '2027-10-01', p90: '2027-10-01' } })]), 'point_not_range');
    refusedWith(doc([forecast('z1', { greenness: { horizon: { from: '2026-12-29', to: '2027-01-28' }, steps: [{ date: '2027-01-05', p10: 0.3, p90: 0.3 }] } })]), 'point_not_range');
    refusedWith(doc([forecast('z1', { yield: { crop: 'corn', unit: 'bu/ac', season: 2027, p10: 150 } })]), 'missing_field');
  });
  test('ranges must be in order and possible', () => {
    refusedWith(doc([forecast('z1', { yield: { ...forecast().yield, p10: 190 } })]), 'range_out_of_order');
    refusedWith(doc([forecast('z1', { yield: { ...forecast().yield, p50: 200 } })]), 'range_out_of_order');
    refusedWith(doc([forecast('z1', { yield: { ...forecast().yield, p10: -5 } })]), 'invalid_value');
    refusedWith(doc([forecast('z1', { yield: { ...forecast().yield, p90: Number.NaN } })]), 'invalid_value');
    refusedWith(doc([forecast('z1', { yield: { ...forecast().yield, unit: 'kg/plant' } })]), 'unknown_unit');
    refusedWith(doc([forecast('z1', { greenness: { horizon: { from: '2026-12-29', to: '2027-01-28' }, steps: [{ date: '2027-01-05', p10: 0.2, p90: 1.4 }] } })]), 'invalid_value');
    refusedWith(doc([forecast('z1', { greenness: { horizon: { from: '2026-12-29', to: '2027-01-28' }, steps: [{ date: '2027-03-05', p10: 0.2, p90: 0.4 }] } })]), 'outside_horizon');
    refusedWith(doc([forecast('z1', { harvest_window: { crop: 'corn', p10: '2028-09-20', p90: '2028-10-12' } })]), 'horizon_too_long');
  });
  test('only the fields we asked about, each once', () => {
    refusedWith(doc([forecast('z9')]), 'unknown_zone');
    refusedWith(doc([forecast('z1'), forecast('z1')]), 'duplicate_zone');
    refusedWith(doc([forecast('z1', { greenness: null, harvest_window: null, yield: null })]), 'no_forecast');
  });
  test('rule 4: a part not given stays missing, never zero; a given 0 stays 0', () => {
    const f = checked1({ greenness: null, harvest_window: undefined });
    assert.equal(f.variables.greenness, null);
    assert.equal(f.variables.harvest_window, null);
    const zero = checked1({ yield: { crop: 'corn', unit: 'bu/ac', season: 2027, p10: 0, p90: 40 } });
    const shown = present(rowOf(zero, 'yield'));
    assert.equal(shown.state, 'shown');
    assert.equal(shown.low, 0);
    assert.equal(present(null).state, 'withheld');
    assert.equal(present(null).reason, 'missing');
  });
  test('farm.signal.v1: value is always null, the range is p10/p90', () => {
    const r = check(doc(), L());
    const fc = toSignals(r, () => 'zone-a');
    assert.equal(fc.schema, 'farm.signal.v1');
    assert.equal(fc.count, 3);
    for (const f of fc.features) { assert.equal(f.properties.value, null); assert.equal(f.properties.sceneId, null); }
    const y = fc.features.find((f) => f.properties.measurement === 'forecast.yield').properties;
    assert.deepEqual([y.p10, y.p90, y.tier, y.zone], [150, 185, 'T1_L', 'zone-a']);
  });
});

describe('the honesty rules when showing', () => {
  test('rule 1: what is shown is low and high, never the middle', () => {
    const f = checked1();
    for (const v of ['greenness', 'harvest_window', 'yield']) {
      const s = present(rowOf(f, v));
      assert.equal(s.state, 'shown', v);
      rangesOnly(s);
    }
    assert.deepEqual([present(rowOf(f, 'yield')).low, present(rowOf(f, 'yield')).high], [150, 185]);
    assert.deepEqual([present(rowOf(f, 'harvest_window')).from, present(rowOf(f, 'harvest_window')).to], ['2027-09-20', '2027-10-12']);
  });
  test('rule 2: below T1 is withheld unless the gateway labels it not yet qualified, and then it carries the label', () => {
    assert.equal(atLeastT1('T0'), false);
    assert.equal(atLeastT1('T1_L'), true);
    assert.equal(atLeastT1('T9_NEW'), false, 'an unknown tier counts as below T1');
    const t0 = checked1({ qualification: { tier: 'T0' } });
    assert.deepEqual([present(rowOf(t0, 'yield')).state, present(rowOf(t0, 'yield')).reason], ['withheld', 'not_qualified']);
    const odd = checked1({ qualification: { tier: 'T9_NEW' } });
    assert.equal(present(rowOf(odd, 'yield')).reason, 'not_qualified');
    const labelled = checked1({ qualification: { tier: 'T0', label: 'not_yet_qualified' } });
    const s = present(rowOf(labelled, 'yield'));
    assert.equal(s.state, 'shown');
    assert.equal(s.certainty.qualified, false);
    assert.equal(s.certainty.label, 'not_yet_qualified');
    assert.match(s.certainty.words, /Not yet qualified/);
    const good = present(rowOf(checked1(), 'yield'));
    assert.equal(good.certainty.qualified, true);
    assert.equal(good.certainty.label, null);
  });
  test('rule 3: too little history abstains plainly; unknown history too; the gateway may abstain', () => {
    for (const seasons of [0, 1, MIN_SEASONS - 1]) {
      const s = present(rowOf(checked1({ history: { seasons } }), 'yield'));
      assert.equal(s.state, 'abstain');
      assert.equal(s.reason, 'too_little_history');
      assert.equal(s.seasons, seasons);
      assert.ok(!('low' in s) && !('high' in s));
      assert.match(s.words, /needs at least 3/);
    }
    assert.equal(present(rowOf(checked1({ history: { seasons: MIN_SEASONS } }), 'yield')).state, 'shown');
    assert.equal(present(rowOf(checked1({ history: null }), 'yield')).state, 'abstain');
    assert.equal(present(rowOf(checked1({ history: { seasons: null } }), 'yield')).state, 'abstain');
    const g = present(rowOf(checked1({ yield: { abstain: 'no_crop' } }), 'yield'));
    assert.deepEqual([g.state, g.reason], ['abstain', 'no_crop']);
  });
  test('rule 5: simulated and public reference never on a customer farm; a demo account sees them labelled', () => {
    for (const origin of ['simulated', 'public_reference']) {
      const f = checked1({ origin });
      assert.deepEqual([present(rowOf(f, 'yield')).state, present(rowOf(f, 'yield')).reason], ['withheld', 'simulated_only']);
      const demo = present(rowOf(f, 'yield'), { demo: true });
      assert.equal(demo.state, 'shown');
      assert.equal(demo.origin, origin);
    }
    refusedWith(doc([forecast('z1', { origin: 'made-up' })]), 'invalid_value');
    assert.equal(present(rowOf(checked1(), 'yield', { origin: 'made-up' }), { demo: true }).state, 'withheld');
  });
  test('the order of the rules: simulated is withheld before anything about it is said', () => {
    const f = checked1({ origin: 'simulated', qualification: { tier: 'T0' }, history: { seasons: 1 } });
    assert.equal(present(rowOf(f, 'yield')).reason, 'simulated_only');
  });
});

describe('the yield report', () => {
  const farm = { name: 'Home farm', acres: 200 };
  const shownYield = (over = {}) => present(rowOf(checked1(over), 'yield'));
  test('per field and for the farm, ranges only', () => {
    const body = composeYield({ farm, madeAt: '2026-12-29T00:00:00Z', zones: [
      { name: 'North', acres: 100, yield: shownYield(), harvest: present(rowOf(checked1(), 'harvest_window')) },
      { name: 'South', acres: 50, yield: shownYield(), harvest: null },
    ] });
    assert.deepEqual(body.farm_total, { unit: 'bu', crop: 'corn', season: 2027, low: 22500, high: 27750 });
    assert.deepEqual(body.fields[0].per_acre, { unit: 'bu/ac', low: 150, high: 185 });
    assert.deepEqual(body.fields[0].harvest, { from: '2027-09-20', to: '2027-10-12', crop: 'corn' });
    rangesOnly(body);
  });
  test('a field without a range is listed as missing and the farm gets no total', () => {
    const body = composeYield({ farm, madeAt: 'x', zones: [
      { name: 'North', acres: 100, yield: shownYield() },
      { name: 'South', acres: 50, yield: shownYield({ history: { seasons: 1 } }) },
    ] });
    assert.equal(body.farm_total, null);
    assert.equal(body.fields[1].state, 'abstain');
    assert.ok(body.missing.some((m) => /South/.test(m)));
    assert.ok(body.missing.some((m) => /No total for the farm/.test(m)));
    rangesOnly(body);
  });
  test('nothing to report: null (the report is refused and costs nothing)', () => {
    assert.equal(composeYield({ farm, madeAt: 'x', zones: [{ name: 'N', acres: 1, yield: present(null) }] }), null);
    assert.equal(composeYield({ farm, madeAt: 'x', zones: [] }), null);
  });
  test('unqualified forecasts are said to be so', () => {
    const body = composeYield({ farm, madeAt: 'x', zones: [{ name: 'N', acres: 10, yield: shownYield({ qualification: { tier: 'T0', label: 'not_yet_qualified' } }) }] });
    assert.equal(body.unqualified, true);
    assert.ok(body.highlights.some((h) => /not yet qualified/.test(h)));
  });
  test('t/ha becomes short tons per acre', () => {
    const p = production({ state: 'shown', unit: 't/ha', low: 10, high: 12 }, 100);
    assert.equal(p.unit, 'ton');
    assert.ok(Math.abs(p.low - 10 * YIELD_UNITS['t/ha'].perAcre * 100) < 1e-9);
    assert.ok(Math.abs(YIELD_UNITS['t/ha'].perAcre - 0.4461) < 0.001);
    assert.equal(production({ state: 'abstain' }, 100), null);
    assert.equal(production({ state: 'shown', unit: 'bu/ac', low: 1, high: 2 }, null), null);
  });
});

describe('contract risk', () => {
  const y = (over = {}) => present(rowOf(checked1(over), 'yield'));
  const contract = (volume, unit = 'bu') => ({ supplier: 'Prairie Co-op', crop: 'corn', season: 2027, volume, unit });
  const farms = (...fields) => [{ name: 'Home', fields }];
  test('likely when even the low end reaches the volume', () => {
    const s = contractStatus(contract(15000), farms({ acres: 100, yield: y() }));
    assert.equal(s.status, 'likely');
    assert.deepEqual(s.forecast, { unit: 'bu', low: 15000, high: 18500 });
  });
  test('at risk when the volume is above the low end, and says when even the high end falls short', () => {
    assert.equal(contractStatus(contract(16000), farms({ acres: 100, yield: y() })).status, 'at_risk');
    const s = contractStatus(contract(20000), farms({ acres: 100, yield: y() }));
    assert.equal(s.status, 'at_risk');
    assert.match(s.why, /Even the high end/);
  });
  test('not enough data: a field without a range is never counted as zero', () => {
    for (const bad of [y({ history: { seasons: 1 } }), y({ origin: 'simulated' }), y({ qualification: { tier: 'T0' } }), present(null)]) {
      const s = contractStatus(contract(100), farms({ acres: 100, yield: y() }, { acres: 100, yield: bad }));
      assert.equal(s.status, 'not_enough_data');
      assert.equal(s.forecast, null);
      assert.match(s.why, /not counted as zero/);
    }
    assert.equal(contractStatus(contract(100), []).status, 'not_enough_data');
    assert.equal(contractStatus(contract(100), [{ name: 'Empty', fields: [] }]).status, 'not_enough_data');
  });
  test('bushels and tons are not turned into each other', () => {
    const s = contractStatus(contract(10, 'ton'), farms({ acres: 100, yield: y() }));
    assert.equal(s.status, 'not_enough_data');
    assert.match(s.why, /weight per bushel/);
  });
  test('the report: ranges only, missing listed', () => {
    const body = composeContract({ season: 2027, madeAt: 'x', rows: [
      { ...contract(15000), farms: farms({ acres: 100, yield: y() }) },
      { ...contract(15000), supplier: 'River Bend', farms: [] },
    ] });
    assert.deepEqual(body.contracts.map((c) => c.status), ['likely', 'not_enough_data']);
    assert.equal(body.missing.length, 1);
    rangesOnly(body);
    assert.equal(composeContract({ rows: [], madeAt: 'x' }), null);
  });
  test('typed-in volumes are checked', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    assert.deepEqual(readContract({ supplier_id: id, crop: ' Corn ', season: 2027, volume: 10, unit: 'bu' }, UUID).value.crop, 'corn');
    for (const [k, v, e] of [['volume', 0, 'invalid_volume'], ['volume', -1, 'invalid_volume'], ['volume', '10', 'invalid_volume'], ['volume', null, 'invalid_volume'],
      ['unit', 'kg', 'invalid_unit'], ['season', 1999, 'invalid_season'], ['crop', '<b>', 'invalid_crop'], ['supplier_id', 'x', 'invalid_supplier_id']]) {
      assert.equal(readContract({ supplier_id: id, crop: 'corn', season: 2027, volume: 10, unit: 'bu', [k]: v }, UUID).error, e, `${k}=${v}`);
    }
    assert.equal(readContract({ supplier_id: id, crop: 'corn', season: 2027, volume: 10, unit: 'bu', tenant_id: id }, UUID).error, 'unknown_field');
    assert.equal(cropName('x'.repeat(61)), null);
  });
});

describe('the gateway adapter', () => {
  const zones = [{ id: 'aaaaaaaa-1111-4111-8111-111111111111', geometry: { type: 'Polygon', coordinates: [[[-93.5, 42], [-93.49, 42], [-93.49, 42.01], [-93.5, 42]]] } }];
  test('unconfigured: not available yet, and nothing is called', async () => {
    let called = 0;
    const fetchImpl = async () => { called++; throw new Error('must not be called'); };
    for (const env of [{}, { ALPHAGEO_GATEWAY_ORIGIN: 'http://127.0.0.1:9', ALPHAGEO_HARVEST_TOKEN: 'x' },
      { ALPHAGEO_GATEWAY_ORIGIN: 'http://127.0.0.1:9', FARM_FORECAST_GATEWAY: '1' }]) {
      assert.equal(configured(env), false);
      assert.deepEqual(await fetchIssue({ zones }, { env, fetchImpl }), { unavailable: 'not_available_yet' });
    }
    assert.equal(called, 0);
  });

  // A stand-in gateway on this machine.
  async function gateway(answer) {
    const seen = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => { seen.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body || 'null') }); answer(req, res, seen.at(-1)); });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const env = { ALPHAGEO_GATEWAY_ORIGIN: `http://127.0.0.1:${server.address().port}`, ALPHAGEO_HARVEST_TOKEN: 'test-token', FARM_FORECAST_GATEWAY: '1' };
    return { env, seen, close: () => new Promise((r) => server.close(r)) };
  }
  const json = (res, status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };

  test('configured: sends outlines under labels only, and keeps a checked answer', async () => {
    const gw = await gateway((req, res) => json(res, 200, doc()));
    try {
      const r = await fetchIssue({ zones }, { env: gw.env });
      assert.equal(r.ok, true);
      assert.equal(r.zoneOf('z1'), zones[0].id);
      const sent = gw.seen[0];
      assert.equal(sent.path, '/api/farm/forecast');
      assert.equal(sent.auth, 'Bearer test-token');
      assert.deepEqual(sent.body.zones.map((z) => z.label), ['z1']);
      assert.ok(!JSON.stringify(sent.body).includes(zones[0].id), 'no zone id leaves');
      assert.deepEqual(Object.keys(sent.body).sort(), ['horizon_days', 'schema', 'version', 'zones']);
    } finally { await gw.close(); }
  });
  test('404 is "not available yet"; a bad document, a redirect or an error is a failure with a code only', async () => {
    const cases = [
      [(req, res) => json(res, 404, {}), { unavailable: 'not_available_yet' }],
      [(req, res) => json(res, 200, doc([forecast('z1', { yield: { crop: 'corn', unit: 'bu/ac', season: 2027, value: 1 } })])), 'point_not_range'],
      [(req, res) => json(res, 200, doc([forecast('z7')])), 'unknown_zone'],
      [(req, res) => { res.writeHead(302, { location: 'http://elsewhere.invalid/' }); res.end(); }, 'redirect_refused'],
      [(req, res) => json(res, 500, { trace: 'secret' }), 'gateway_refused'],
      [(req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>'); }, 'not_json'],
      [(req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{oops'); }, 'malformed'],
    ];
    for (const [answer, want] of cases) {
      const gw = await gateway(answer);
      try {
        const r = await fetchIssue({ zones }, { env: gw.env });
        if (typeof want === 'string') assert.equal(r.failed, want); else assert.deepEqual(r, want);
      } finally { await gw.close(); }
    }
  });
  test('the plug: read() fails with not_available_yet while unconfigured', async () => {
    const { default: plug } = await import('../../api/v1/farm/features/scan-forecast/adapter.mjs');
    assert.equal(plug.id, 'scan.forecast');
    for (const k of ['firstRunDays', 'overlapDays']) assert.equal(typeof plug[k], 'number');
    const saved = process.env.FARM_FORECAST_GATEWAY; delete process.env.FARM_FORECAST_GATEWAY;
    try {
      assert.equal(plug.available(), false);
      await assert.rejects(plug.read({ zones }, () => {}), /not_available_yet/);
    } finally { if (saved !== undefined) process.env.FARM_FORECAST_GATEWAY = saved; }
  });
});
