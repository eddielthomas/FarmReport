// The radar scans: the draft contract's door (toRow), what a stored reading may show
// (present), the flood and all-weather reports, the honesty rules, and the adapters with
// the gateway not set up. No database, no network. Notes: docs/features/scan-radar.md.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// The gateway is not set up in this process: the adapters must do nothing.
for (const k of ['ALPHAGEO_GATEWAY_ORIGIN', 'ALPHAGEO_HARVEST_BASE', 'ALPHAGEO_HARVEST_TOKEN', 'ALPHAGEO_FARM_CLAIM_KEY', 'SCAN_ADAPTERS']) delete process.env[k];
// The relay's imports set up a database pool; nothing here connects to it (port 9 answers nobody).
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'none', PGDATABASE: 'none_test', PGPASSWORD: 'none' });

const C = await import('../../api/v1/farm/features/scan-radar/contract.mjs');
const R = await import('../../api/v1/farm/features/scan-radar/rules.mjs');
const { toRow, CONTRACTS } = C;
const { present, NOT_QUALIFIED, composeFlood, composeAllWeather, opticalGaps, changeState, waterPass, moistureMinAcres } = R;

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// A made-up farm.signal.v1 feature as the draft contract describes it.
function feat(measurement, value, radar = {}, props = {}) {
  const lband = measurement.startsWith('lband.');
  return {
    type: 'Feature', geometry: null,
    properties: {
      measurement, value, acquiredAt: '2027-01-05T11:52:10Z', sceneId: 'S1A_TEST_1', tier: 'T1', ...props,
      radar: {
        contract: lband ? CONTRACTS['scan.lband'] : CONTRACTS['scan.radar'], origin: 'observed', sigma: lband ? 0.04 : 0.03,
        mission: lband ? 'NISAR' : 'Sentinel-1', sensor: lband ? 'L-SAR' : 'C-SAR', band: lband ? 'L' : 'C', pass: 'ascending', relativeOrbit: 63,
        provider: lband ? 'NASA-ISRO' : 'Copernicus', collection: lband ? 'nisar-l3-sme' : 'sentinel-1-grd',
        nativeResolutionM: lband ? 200 : 20, scaleM: lband ? 200 : 20, looks: 40, coverage: 1,
        ...(measurement.includes('change') ? { reference: { from: '2026-12-30', to: '2027-01-03' } } : {}),
        ...radar,
      },
    },
  };
}
const radarRow = (f) => toRow(f, { scanId: 'scan.radar', zoneId: 'z1' });
const lbandRow = (f) => toRow(f, { scanId: 'scan.lband', zoneId: 'z1' });
// A stored row as farm.observation would give it back.
const stored = (row) => ({ measurement: row.values[0].measurement, value: row.values[0].value, unit: row.values[0].unit, acquired_at: row.acquired_at, props: { ...row.values[0].detail, scan: 'x' } });

describe('the draft contract door', () => {
  test('a good T1 water reading becomes a reading with its uncertainty, sensor and pass', () => {
    const r = radarRow(feat('radar.water_fraction', 0.2));
    assert.equal(r.type, 'reading');
    assert.equal(r.date, '2027-01-05');
    assert.equal(r.clear_fraction, null);
    const v = r.values[0];
    assert.equal(v.measurement, 'radar_water_fraction'); assert.equal(v.unit, 'fraction'); assert.equal(v.value, 0.2);
    assert.equal(v.detail.sigma, 0.03); assert.equal(v.detail.tier, 'T1'); assert.equal(v.detail.pass, 'ascending');
    assert.equal(v.detail.contract, 'farm.radar.v0-draft'); assert.equal(v.detail.origin, 'observed');
  });
  test('a measurement of another scan is not this scan\'s', () => {
    assert.equal(radarRow(feat('lband.soil_moisture', 0.2)), null);
    assert.equal(lbandRow(feat('radar.water_fraction', 0.2)), null);
    assert.equal(radarRow(feat('leak.risk', 0.2)), null);
  });
  test('missing is not zero: no value, null, NaN or a string is never stored', () => {
    for (const v of [null, undefined, Number.NaN, '0.2', Infinity]) assert.equal(radarRow(feat('radar.water_fraction', v)).reason, 'no_value', String(v));
  });
  test('simulated and reference values are never stored, nor ones with no origin', () => {
    for (const origin of ['simulated', 'public_reference', undefined, 'OBSERVED']) {
      assert.equal(radarRow(feat('radar.water_fraction', 0.2, { origin })).reason, 'not_observed', String(origin));
    }
  });
  test('no uncertainty, no reading', () => {
    for (const sigma of [null, 0, -0.1, '0.03']) assert.equal(radarRow(feat('radar.water_fraction', 0.2, { sigma })).reason, 'no_uncertainty', String(sigma));
  });
  test('impossible values, wrong contract, wrong unit, no date, partial cover', () => {
    assert.equal(radarRow(feat('radar.water_fraction', 1.2)).reason, 'impossible_value');
    assert.equal(radarRow(feat('radar.backscatter_change_db', -45)).reason, 'impossible_value');
    assert.equal(lbandRow(feat('lband.soil_moisture', 0.9)).reason, 'impossible_value');
    assert.equal(radarRow(feat('radar.water_fraction', 0.2, { contract: 'farm.radar.v1' })).reason, 'unknown_contract');
    assert.equal(radarRow(feat('radar.water_fraction', 0.2, { unit: '%' })).reason, 'malformed');
    assert.equal(radarRow(feat('radar.water_fraction', 0.2, {}, { acquiredAt: 'soon' })).reason, 'no_date');
    assert.equal(radarRow(feat('radar.water_fraction', 0.2, { coverage: 0.3 })).reason, 'partial_cover');
    assert.equal(radarRow({ type: 'Feature' }).reason, 'malformed');
    assert.equal(radarRow({ properties: { measurement: 'radar.water_fraction', value: 0.2 } }).reason, 'malformed');
  });
  test('a change with no reference period is not a reading', () => {
    assert.equal(radarRow(feat('radar.backscatter_change_db', 2, { reference: null })).reason, 'malformed');
  });
  test('an unknown tier is taken as none', () => {
    assert.equal(radarRow(feat('radar.water_fraction', 0.2, {}, { tier: 'T9' })).values[0].detail.tier, 'none');
    assert.equal(radarRow(feat('radar.water_fraction', 0.2, {}, { tier: undefined })).values[0].detail.tier, 'none');
  });
});

describe('soil moisture is never finer than supported', () => {
  test('100 m is the draft minimum', () => {
    assert.equal(lbandRow(feat('lband.soil_moisture', 0.25, { scaleM: 100 })).type, 'reading');
    assert.equal(lbandRow(feat('lband.soil_moisture', 0.25, { scaleM: 99 })).reason, 'finer_than_supported');
    assert.equal(lbandRow(feat('lband.soil_moisture', 0.25, { scaleM: null })).reason, 'finer_than_supported');
  });
  test('single-date moisture at 40 m or finer is never shown, even when the contract says it is fine', () => {
    for (const scaleM of [10, 30, 40]) assert.equal(lbandRow(feat('lband.soil_moisture', 0.25, { scaleM, minScaleM: 10 })).reason, 'finer_than_supported', String(scaleM));
    assert.equal(lbandRow(feat('lband.soil_moisture', 0.25, { scaleM: 60, minScaleM: 40 })).reason, 'finer_than_supported', 'a 40 m minimum is not believed');
  });
  test('a reading may state a larger minimum, or a smaller one above 40 m', () => {
    assert.equal(lbandRow(feat('lband.soil_moisture', 0.25, { scaleM: 150, minScaleM: 200 })).reason, 'finer_than_supported');
    assert.equal(lbandRow(feat('lband.soil_moisture', 0.25, { scaleM: 60, minScaleM: 50 })).type, 'reading');
  });
  test('a zone smaller than one square of the minimum scale shows no moisture', () => {
    const row = stored(lbandRow(feat('lband.soil_moisture', 0.25)));
    assert.ok(Math.abs(moistureMinAcres(null) - 2.471) < 0.01);
    assert.equal(present(row, { zoneAcres: 2.4 }), null);
    assert.equal(present(row, { zoneAcres: null }), null);
    assert.equal(present(row, { zoneAcres: 3 }).value, 0.25);
    assert.equal(present({ ...row, props: { ...row.props, scale_m: 30 } }, { zoneAcres: 30 }), null, 'a row stored before the rule');
  });
});

describe('NISAR before its calibration fix is invalid', () => {
  test('absolute values before Dec 29, 2026 are held back; from that day they pass', () => {
    assert.equal(lbandRow(feat('lband.soil_moisture', 0.25, {}, { acquiredAt: '2026-12-28T23:59:59Z' })).reason, 'nisar_before_fix');
    assert.equal(lbandRow(feat('lband.soil_moisture', 0.25, {}, { acquiredAt: '2026-12-29T00:00:00Z' })).type, 'reading');
    assert.equal(radarRow(feat('radar.water_fraction', 0.2, { mission: 'nisar' }, { acquiredAt: '2026-11-01T00:00:00Z' })).reason, 'nisar_before_fix');
  });
  test('a change against a reference period starting before the fix is held back', () => {
    assert.equal(radarRow(feat('radar.backscatter_change_db', 2, { mission: 'NISAR', reference: { from: '2026-12-20', to: '2026-12-31' } })).reason, 'nisar_before_fix');
  });
  test('other missions are not affected', () => {
    assert.equal(radarRow(feat('radar.water_fraction', 0.2, { mission: 'Sentinel-1' }, { acquiredAt: '2026-11-01T00:00:00Z' })).type, 'reading');
  });
  test('a NISAR row stored before the rule is not shown', () => {
    const row = stored(lbandRow(feat('lband.soil_moisture', 0.25)));
    assert.equal(present({ ...row, acquired_at: '2026-12-01T00:00:00Z' }, { zoneAcres: 50 }), null);
  });
});

describe('below T1 only with the "Not yet qualified" label', () => {
  test('T1 and T2 carry no label; none and DEV carry the label', () => {
    for (const tier of ['T1', 'T2']) assert.equal(present(stored(radarRow(feat('radar.water_fraction', 0.2, {}, { tier })))).label, null);
    for (const tier of ['DEV', 'none', 'T0', undefined]) {
      const p = present(stored(radarRow(feat('radar.water_fraction', 0.2, {}, { tier }))));
      assert.equal(p.qualified, false);
      assert.equal(p.label.words, 'Not yet qualified');
      assert.equal(p.label, NOT_QUALIFIED);
    }
  });
  test('whatever is stored, a shown reading is qualified or labelled', () => {
    const tiers = ['T2', 'T1', 'DEV', 'none', null, 'x'];
    const origins = ['observed', 'simulated', null];
    const values = [0.1, null, Number.NaN, 2];
    const sigmas = [0.02, null, 0];
    for (const tier of tiers) for (const origin of origins) for (const value of values) for (const sigma of sigmas) {
      const p = present({ measurement: 'radar_water_fraction', value, acquired_at: '2027-01-05T00:00:00Z', props: { tier, origin, sigma } });
      if (!p) continue;
      assert.equal(origin, 'observed');
      assert.ok(Number.isFinite(p.value) && p.sigma > 0);
      assert.ok(p.qualified || p.label?.words === 'Not yet qualified', JSON.stringify({ tier, origin }));
    }
  });
  test('never a simulated value, never a missing one as a number', () => {
    const base = stored(radarRow(feat('radar.water_fraction', 0.2)));
    assert.equal(present({ ...base, props: { ...base.props, origin: 'simulated' } }), null);
    assert.equal(present({ ...base, value: null }), null);
    assert.equal(present({ ...base, props: { ...base.props, sigma: null } }), null);
  });
});

describe('the flood report', () => {
  const water = (date, value, sigma = 0.02, tier = 'T1') => present(stored(radarRow(feat('radar.water_fraction', value, { sigma }, { acquiredAt: `${date}T11:00:00Z`, tier }))));
  test('a pass is wet, dry or unclear from its value and twice its uncertainty', () => {
    assert.equal(waterPass(water('2027-01-05', 0.2), 100).state, 'wet');
    assert.equal(waterPass(water('2027-01-05', 0.01, 0.01), 100).state, 'dry');
    assert.equal(waterPass(water('2027-01-05', 0.06, 0.02), 100).state, 'unclear');
    const p = waterPass(water('2027-01-05', 0.2, 0.03), 50);
    assert.deepEqual([p.acres, p.acres_low, p.acres_high], [10, 7, 13]);
    assert.equal(waterPass(water('2027-01-05', 0.2), null).acres, null, 'unknown area stays unknown');
  });
  test('by date, with uncertainty; unqualified readings are listed but never counted', () => {
    const body = composeFlood({
      farm: { name: 'F', crops: [], acres: 200 }, sources: ['s'], contract: 'farm.radar.v0-draft',
      zones: [
        { name: 'North', acres: 100, water: [water('2027-01-12', 0.3), water('2027-01-05', 0.1)] },
        { name: 'South', acres: 50, water: [water('2027-01-06', 0.01, 0.01)] },
        { name: 'East', acres: 50, water: [water('2027-01-06', 0.5, 0.02, 'DEV')] },
        { name: 'West', acres: 50, water: [] },
      ],
    }, { start: '2027-01-01T00:00:00Z', end: '2027-01-31T00:00:00Z' });
    const [north, south, east] = body.zones;
    assert.deepEqual(north.passes.map((p) => p.date), ['2027-01-05', '2027-01-12']);
    assert.equal(north.most.date, '2027-01-12');
    assert.equal(body.highlights[0], 'North: standing water on 2 of 2 qualified passes. The most was about 30 acres (between 26 and 34) on Jan 12.');
    assert.ok(body.highlights.some((h) => h === 'No standing water clearly seen in South.'));
    assert.ok(!body.highlights.some((h) => /East: standing/.test(h)), 'DEV never in the summary');
    assert.equal(east.passes[0].label.words, 'Not yet qualified');
    assert.equal(south.wet_passes, 0);
    assert.ok(body.missing.some((m) => /No radar pass in this period for West/.test(m)));
    assert.equal(body.draft, true);
  });
  test('passes outside the period are left out; nothing at all is nothing to report', () => {
    const g = { farm: { name: 'F' }, sources: [], contract: 'c', zones: [{ name: 'N', acres: 10, water: [water('2026-11-01', 0.3)] }] };
    assert.equal(composeFlood(g, { start: '2027-01-01T00:00:00Z', end: '2027-01-31T00:00:00Z' }), null);
  });
});

describe('the all-weather change report', () => {
  const chg = (date, value, sigma = 0.3, tier = 'T1') => present(stored(radarRow(feat('radar.backscatter_change_db', value, { sigma }, { acquiredAt: `${date}T11:00:00Z`, tier }))));
  test('gaps are stretches of more than 10 days with no clear crop-health pass', () => {
    assert.deepEqual(opticalGaps(['2027-01-03', '2027-01-08', '2027-01-25'], { from: '2027-01-01', to: '2027-01-31' }),
      [{ from: '2027-01-08', to: '2027-01-25', days: 17, clearFrom: true, clearTo: true }]);
    assert.deepEqual(opticalGaps([], { from: '2027-01-01', to: '2027-01-31' }), [{ from: '2027-01-01', to: '2027-01-31', days: 30, clearFrom: false, clearTo: false }]);
    assert.deepEqual(opticalGaps(['2027-01-01', '2027-01-31'], { from: '2027-01-01', to: '2027-01-31' }), [{ from: '2027-01-01', to: '2027-01-31', days: 30, clearFrom: true, clearTo: true }]);
  });
  test('a change is clearly past ±1.5 dB, steady clearly within, else unclear', () => {
    assert.equal(changeState(chg('2027-01-10', -3)), 'changed');
    assert.equal(changeState(chg('2027-01-10', 0.2)), 'steady');
    assert.equal(changeState(chg('2027-01-10', 1.4)), 'unclear');
  });
  test('radar passes inside each gap, the qualified ones in the summary', () => {
    const body = composeAllWeather({
      farm: { name: 'F' }, sources: [], contract: 'c', optical: true,
      zones: [
        { name: 'North', acres: 100, clearDays: ['2027-01-03', '2027-01-25'], changes: [chg('2027-01-03', -4), chg('2027-01-12', -4), chg('2027-01-14', -4, 0.3, 'DEV'), chg('2027-01-28', 0.1)] },
        { name: 'South', acres: 10, clearDays: ['2027-01-02', '2027-01-09', '2027-01-16', '2027-01-23', '2027-01-30'], changes: [chg('2027-01-12', -4)] },
      ],
    }, { start: '2027-01-01T00:00:00Z', end: '2027-01-31T00:00:00Z' });
    const north = body.zones[0];
    assert.equal(north.gaps.length, 1);
    assert.deepEqual(north.gaps[0].passes.map((p) => p.date), ['2027-01-12', '2027-01-14'], 'passes on clear days are not in the gap');
    assert.equal(north.gaps[0].passes[1].label.words, 'Not yet qualified');
    assert.equal(body.highlights.length, 1);
    assert.match(body.highlights[0], /^North: radar saw change on Jan 12 while the crop-health satellite had no clear view \(Jan 3 to Jan 25\)\.$/);
    assert.ok(body.missing.some((m) => /No cloudy gap longer than 10 days for South/.test(m)));
  });
  test('two readings of one pass are one pass in the summary', () => {
    const share = present(stored(radarRow(feat('radar.change_fraction', 0.4, { sigma: 0.02 }, { acquiredAt: '2027-01-12T11:00:00Z' }))));
    const body = composeAllWeather({ farm: { name: 'F' }, sources: [], contract: 'c', optical: false,
      zones: [{ name: 'N', acres: 1, clearDays: [], changes: [chg('2027-01-12', -4), share, chg('2027-01-20', -4)] }] }, { start: '2027-01-01T00:00:00Z', end: '2027-01-31T00:00:00Z' });
    assert.match(body.highlights[0], /^N: radar saw change on 2 passes from Jan 12 /);
    const once = composeAllWeather({ farm: { name: 'F' }, sources: [], contract: 'c', optical: false,
      zones: [{ name: 'N', acres: 1, clearDays: [], changes: [chg('2027-01-12', -4), share] }] }, { start: '2027-01-01T00:00:00Z', end: '2027-01-31T00:00:00Z' });
    assert.match(once.highlights[0], /^N: radar saw change on Jan 12 /);
  });
  test('without crop-health readings the whole period is one gap, and the report says so', () => {
    const body = composeAllWeather({ farm: { name: 'F' }, sources: [], contract: 'c', optical: false,
      zones: [{ name: 'N', acres: 1, clearDays: ['2027-01-10'], changes: [chg('2027-01-10', -4)] }] }, { start: '2027-01-01T00:00:00Z', end: '2027-01-31T00:00:00Z' });
    assert.equal(body.zones[0].gaps.length, 1);
    assert.ok(body.missing[0].startsWith('No crop-health readings were available'));
  });
  test('only unqualified readings: listed, and the summary says nothing is counted', () => {
    const body = composeAllWeather({ farm: { name: 'F' }, sources: [], contract: 'c', optical: false,
      zones: [{ name: 'N', acres: 1, clearDays: [], changes: [chg('2027-01-10', -4, 0.3, 'DEV')] }] }, { start: '2027-01-01T00:00:00Z', end: '2027-01-31T00:00:00Z' });
    assert.deepEqual(body.highlights, ['Only readings not yet qualified by our science team: they are listed below and not counted here.']);
  });
});

describe('words', () => {
  // Every file of this feature a customer's words can come from.
  const files = [
    'api/v1/farm/features/scan-radar', 'api/v1/farm/scans/gateway-radar.mjs', 'src/crm/features/scan-radar',
    'api/v1/db/sql/685_feat_scan-radar.sql', 'api/v1/db/sql/686_feat_scan-radar__reports.sql',
  ].flatMap(function walk(p) {
    const full = join(APP, p);
    return statSync(full).isDirectory() ? readdirSync(full).flatMap((f) => walk(join(p, f))) : [full];
  });
  test('nothing is ever called an irrigation detector', () => {
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      assert.doesNotMatch(text, /irrigation[\s-]*detect|detect\w*\s+(?:of\s+)?irrigation|irrigation\s+(?:finder|sensor|alarm|monitor|check)/i, f);
    }
  });
  test('no "N/A" and no zero standing in for missing', () => {
    for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), /N\/A|\?\? 0\b|\|\| 0\b/, f);
  });
});

describe('the adapters, with the gateway not set up', () => {
  test('they are the real ones, registered, and say why nothing can be read', async () => {
    const { adapterFor, adapterIds } = await import('../../api/v1/farm/scans/adapters.mjs');
    for (const id of ['scan.radar', 'scan.lband']) {
      const a = adapterFor(id);
      assert.ok(adapterIds().includes(id));
      assert.equal(a.standIn, undefined, 'never the test stand-in');
      assert.equal(await a.available(), 'gateway_unconfigured');
      let rows = 0;
      await assert.rejects(a.read({ start: '2027-01-01', end: '2027-01-05', zones: [{ id: 'z', geometry: { type: 'Polygon', coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0]]] } }] }, () => { rows++; }, { tenantId: 't' }), /gateway_unconfigured/);
      assert.equal(rows, 0);
    }
  });
  test('the engine starts nothing: not available, before any access check or database work', async () => {
    const { startScan } = await import('../../api/v1/farm/scans/engine.mjs');
    for (const id of ['scan.radar', 'scan.lband']) {
      assert.deepEqual(await startScan({ tenant: { id: '00000000-0000-4000-8000-000000000001' } }, id, '00000000-0000-4000-8000-000000000002'), { state: 'not_available', reason: 'gateway_unconfigured' });
    }
  });
  test('the relay says not set up without calling anything', async () => {
    const { farmSignals, gatewayReady } = await import('../../api/v1/farm/gateway.mjs');
    assert.equal(gatewayReady(), 'gateway_unconfigured');
    assert.deepEqual(await farmSignals('t', { bbox: '0,0,1,1' }), { ok: false, reason: 'gateway_unconfigured' });
  });
});

describe('the stand-in is for tests only', () => {
  test('no app file imports it', () => {
    const roots = ['api', 'src'].map((r) => join(APP, r));
    const walk = (d) => readdirSync(d).flatMap((f) => {
      const p = join(d, f);
      if (f === 'node_modules') return [];
      return statSync(p).isDirectory() ? walk(p) : /\.(mjs|js|ts|tsx)$/.test(f) ? [p] : [];
    });
    for (const f of roots.flatMap(walk)) assert.doesNotMatch(readFileSync(f, 'utf8'), /(?:from|import\()\s*['"][^'"]*scan-radar-standin/, f);
  });
  test('it refuses to load in production', () => {
    const url = new URL('../fixtures/scan-radar-standin.mjs', import.meta.url).href;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(url)})`], { env: { ...process.env, NODE_ENV: 'production' }, encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /tests only/);
  });
  test('its readings pass the same door', async () => {
    const { default: s } = await import('../fixtures/scan-radar-standin.mjs');
    const rows = [];
    await s.read({ zones: [{ id: 'z' }] }, (r) => { rows.push(r); });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].values[0].detail.origin, 'observed');
  });
});
