// The RF2 demo loader against the throwaway harness database only: where it refuses to
// write, what it writes, that running it twice changes nothing, and that only a demo
// account ever sees the rows.
//
// The made-up files below run always. With RF2_KIT_DIR set to the RF2 kit folder, the
// kit's own gallipoli.csv and fixture.csv are also loaded (read from there, never copied
// into the repo) and the board's Gallipoli figures are reproduced from the loaded rows.
process.env.FARM_RF2 = '1';

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadRf2Demo, removeRf2Demo, KIT_SHA256 } from '../../scripts/demo/load-rf2-demo.mjs';
import { CONSENT_VERSION } from '../../api/v1/farm/features/_rf2/shared.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const CAPS = ['sensor-disagreement', 'electrical-iq', 'farm-instruments', 'farm-consent', 'response-iq'];
const ENV = { DEMO_PORTFOLIO: '1' };
const KIT = process.env.RF2_KIT_DIR ?? '';
const hasKit = !!KIT && existsSync(join(KIT, 'gallipoli.csv')) && existsSync(join(KIT, 'fixture.csv'));

// Made up, in the two files' formats.
const G_HEAD = 'day,cls,t0,rain_mm,supply_l,day_volume_l,Port1,Port3,Port5,Port2,Port4,Port6,Port1_onset_h,Port3_onset_h,Port5_onset_h,Port2_onset_h,Port4_onset_h,Port6_onset_h';
const GALLIPOLI = [G_HEAD,
  '2031-05-01,control,2031-05-01 08:00:00,0.0,0.0,0.0,0.0,0.001,0.0,0.0,0.0,0.0,,,,,,',
  '2031-05-02,event,2031-05-02 07:15:00,0.0,10000.0,10000.0,0.01,0.02,0.0,0.004,0.0,0.0,2.0,1.0,,3.0,,',
  '2031-05-04,event,2031-05-04 07:15:00,0.0,4000.0,4000.0,0.0,0.01,0.0,0.0,0.0,0.0,,1.0,,,,'].join('\n');
const P_HEAD = 'tenant,farm,zone,origin,day,optical_ok,ndvi,peer_ndvi,lst_c,peer_c,thermal_ok,rho25_ohmm,calibration,electrical_ok,rho_min,rho_max,intercept,slope,litres,rain_mm,theta_pre,theta_post,probe_ok,los_mm,sigma_mm,reference_ok,matched';
const PIVOT = [P_HEAD,
  'lab,Test pivot,West,synthetic,2031-07-01,1,0.6,0.7,25,24,1,50,made-up,1,10,100,0.5,-0.05,2000,0,0.2,0.30,1,1,2,1,1',
  'lab,Test pivot,West,synthetic,2031-07-02,1,0.6,0.7,25,24,1,50,made-up,1,10,100,0.5,-0.05,2000,0,0.2,0.21,1,1,2,1,1'].join('\n');
const MADE_UP = { gallipoli: { text: GALLIPOLI }, pivot: { text: PIVOT } };

let owner; let viewer; let other; let tenant;
const demo = (on) => (on
  ? harness.db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'pro_160') ON CONFLICT DO NOTHING`, [tenant])
  : harness.db.query('DELETE FROM platform.demo_account WHERE tenant_id = $1', [tenant]));
const farmOf = async (key) => (await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND custom_context->>'rf2_demo' = $2`, [tenant, key]))[0]?.id;
const snapshot = async () => {
  const out = {};
  for (const t of ['farm.farm_profile', 'farm.zone', 'farm.instrument', 'farm.instrument_reading', 'farm.irrigation_window', 'farm.irrigation_window_probe',
    'farm.science_import', 'farm.science_estimate', 'farm.sensor_pair', 'farm.farm_consent']) {
    out[t] = (await all(`SELECT count(*)::int AS n FROM ${t}`))[0].n;
  }
  return out;
};

before(async () => {
  await start();
  [owner, viewer, other] = await Promise.all([login('owner', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  tenant = owner.tenant;
  await all(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [CAPS]);
  await all('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
});
after(stop);
beforeEach(async () => {
  await demo(true);
  await all(`DELETE FROM farm.farm_profile WHERE custom_context ? 'rf2_demo'`);
});

describe('where it refuses to write', () => {
  test('without the demo switch, on a database not named farm_demo_test, or into a customer account: nothing is written', async () => {
    const before = await snapshot();
    await assert.rejects(loadRf2Demo(harness.db, { tenantId: tenant, sources: MADE_UP, env: ENV }), /only into farm_demo_test/, 'the harness database is not farm_demo_test');
    await assert.rejects(loadRf2Demo(harness.db, { tenantId: tenant, sources: MADE_UP, env: {}, byTests: true }), /demo switch is off/);
    await assert.rejects(loadRf2Demo(harness.db, { tenantId: other.tenant, sources: MADE_UP, env: ENV, byTests: true }), /not a demo account/);
    await assert.rejects(loadRf2Demo(harness.db, { tenantId: tenant, sources: MADE_UP, env: ENV, byTests: true, pinned: true }), /not the RF2 kit's/, 'only the kit files from the command line');
    await assert.rejects(removeRf2Demo(harness.db, { tenantId: other.tenant, env: ENV, byTests: true }), /not a demo account/);
    await assert.rejects(loadRf2Demo(harness.db, { tenantId: tenant, sources: { gallipoli: { text: GALLIPOLI.replace(',0.0,10000.0', ',3.0,10000.0') } }, env: ENV, byTests: true }), /rain-free/);
    assert.deepEqual(await snapshot(), before);
  });
});

describe('loading the made-up files', () => {
  test('Gallipoli-format windows: public reference, imported, ports at 30 and 60 cm, onset kept, missing onset empty', async () => {
    const out = await loadRf2Demo(harness.db, { tenantId: tenant, sources: { gallipoli: MADE_UP.gallipoli }, env: ENV, byTests: true });
    assert.deepEqual([out.gallipoli.windows_added, out.gallipoli.probes_added], [3, 18]);
    const farm = await farmOf('gallipoli');
    const w = await all(`SELECT kind, local_day::text AS day, litres, rain_mm, origin, derived_from, zone_id, to_char(starts_at AT TIME ZONE 'UTC', 'HH24:MI') AS utc
                           FROM farm.irrigation_window WHERE farm_id = $1 ORDER BY local_day`, [farm]);
    assert.deepEqual(w.map((x) => [x.kind, x.day, x.litres, x.origin, x.derived_from, x.zone_id]), [
      ['control', '2031-05-01', 0, 'public_reference', 'imported', null],
      ['event', '2031-05-02', 10000, 'public_reference', 'imported', null],
      ['event', '2031-05-04', 4000, 'public_reference', 'imported', null]]);
    assert.equal(w[1].utc, '05:15', '07:15 in Italy in May is 05:15 UTC');
    const p = await all(`SELECT probe_label, depth_cm, rise, onset_h FROM farm.irrigation_window_probe wp JOIN farm.irrigation_window w ON w.id = wp.window_id
                          WHERE w.farm_id = $1 AND w.local_day = '2031-05-02' ORDER BY probe_label`, [farm]);
    assert.deepEqual(p.map((x) => [x.probe_label, x.depth_cm, x.rise, x.onset_h]), [
      ['Port1', 30, 0.01, 2], ['Port2', 60, 0.004, 3], ['Port3', 30, 0.02, 1], ['Port4', 60, 0, null], ['Port5', 30, 0, null], ['Port6', 60, 0, null]]);
    const [f] = await all('SELECT timezone, custom_context FROM farm.farm_profile WHERE id = $1', [farm]);
    assert.equal(f.timezone, 'Europe/Rome');
    assert.match(f.custom_context.citation, /zenodo\.15745040/);
    assert.equal(f.custom_context.licence, 'CC BY 4.0');
  });
  test('Pivot-format example: simulated readings, estimates, pairing and agreement; NDVI not stored', async () => {
    const out = await loadRf2Demo(harness.db, { tenantId: tenant, sources: { pivot: MADE_UP.pivot }, env: ENV, byTests: true });
    assert.deepEqual([out.pivot.readings_added, out.pivot.windows_added, out.pivot.estimates_added, out.pivot.pairs_added, out.pivot.ndvi_skipped], [8, 2, 6, 1, 2]);
    const farm = await farmOf('pivot');
    const origins = await all(`SELECT DISTINCT origin FROM (SELECT origin FROM farm.instrument_reading WHERE farm_id = $1 UNION ALL SELECT origin FROM farm.science_estimate WHERE farm_id = $1
                                UNION ALL SELECT origin FROM farm.irrigation_window WHERE farm_id = $1 UNION ALL SELECT origin FROM farm.sensor_pair WHERE farm_id = $1) x`, [farm]);
    assert.deepEqual(origins, [{ origin: 'simulated' }]);
    assert.deepEqual(await all(`SELECT count(*)::int AS n FROM farm.observation WHERE farm_id = $1`, [farm]), [{ n: 0 }], 'no greenness readings');
    const [m] = await all(`SELECT value FROM farm.science_estimate WHERE farm_id = $1 AND kind = 'moisture_theta' AND local_day = '2031-07-02'`, [farm]);
    assert.equal(m.value, Math.round((0.5 - 0.05 * Math.log(50)) * 1e6) / 1e6);
    const [pp] = await all(`SELECT post_minus_pre, rise FROM farm.irrigation_window_probe wp JOIN farm.irrigation_window w ON w.id = wp.window_id WHERE w.farm_id = $1 AND w.local_day = '2031-07-01'`, [farm]);
    assert.deepEqual([pp.post_minus_pre, pp.rise], [0.1, null]);
    assert.equal(out.pivot.consent, 'given');
    assert.deepEqual(await all('SELECT version, revoked_at FROM farm.farm_consent WHERE farm_id = $1', [farm]), [{ version: CONSENT_VERSION, revoked_at: null }]);
  });
  test('the agreement is to the current words: an older one is withdrawn and replaced once; the account\'s own farm is not touched', async () => {
    await loadRf2Demo(harness.db, { tenantId: tenant, sources: { pivot: MADE_UP.pivot }, env: ENV, byTests: true });
    const farm = await farmOf('pivot');
    const agreements = (f) => all(`SELECT version, revoked_at IS NOT NULL AS withdrawn FROM farm.farm_consent WHERE farm_id = $1 ORDER BY given_at, version`, [f]);
    // As if the words had changed since the example was loaded: its agreement is to older words.
    await all(`UPDATE farm.farm_consent SET version = 'v0', given_at = now() - interval '1 day' WHERE farm_id = $1`, [farm]);
    const [own] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [tenant]);
    await all(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v0')`, [tenant, own.id]);
    try {
      let r = await viewer.get(`/farm/farms/${farm}/consent`);
      assert.equal(r.status, 200, r.text);
      assert.equal(r.data.state, 'outdated');
      const again = await loadRf2Demo(harness.db, { tenantId: tenant, sources: { pivot: MADE_UP.pivot }, env: ENV, byTests: true });
      assert.deepEqual([again.pivot.consent, again.pivot.readings_added], ['replaced', 0]);
      assert.deepEqual(await agreements(farm), [{ version: 'v0', withdrawn: true }, { version: CONSENT_VERSION, withdrawn: false }]);
      r = await viewer.get(`/farm/farms/${farm}/consent`);
      assert.deepEqual([r.data.state, r.data.live.version], ['given', CONSENT_VERSION]);
      // A third run changes nothing.
      const once = await snapshot();
      const third = await loadRf2Demo(harness.db, { tenantId: tenant, sources: { pivot: MADE_UP.pivot }, env: ENV, byTests: true });
      assert.equal(third.pivot.consent, 'kept');
      assert.deepEqual(await snapshot(), once);
      assert.deepEqual(await agreements(farm), [{ version: 'v0', withdrawn: true }, { version: CONSENT_VERSION, withdrawn: false }]);
      assert.deepEqual(await agreements(own.id), [{ version: 'v0', withdrawn: false }], 'only the example farm\'s agreement is the loader\'s');
    } finally {
      await all('DELETE FROM farm.farm_consent WHERE farm_id = $1', [own.id]);
    }
  });
  test('running it twice changes nothing; a changed file is refused; remove takes only the RF2 demo farms', async () => {
    await loadRf2Demo(harness.db, { tenantId: tenant, sources: MADE_UP, env: ENV, byTests: true });
    const once = await snapshot();
    const again = await loadRf2Demo(harness.db, { tenantId: tenant, sources: MADE_UP, env: ENV, byTests: true });
    assert.deepEqual([again.gallipoli.windows_added, again.pivot.readings_added, again.pivot.estimates_added, again.pivot.pairs_added], [0, 0, 0, 0]);
    assert.deepEqual(await snapshot(), once);
    await assert.rejects(loadRf2Demo(harness.db, { tenantId: tenant, sources: { pivot: { text: `${PIVOT}\n` + PIVOT.split('\n')[1].replace('2031-07-01', '2031-07-03') } }, env: ENV, byTests: true }), /another file/);
    assert.deepEqual(await snapshot(), once);
    const [{ n: farmsBefore }] = await all('SELECT count(*)::int AS n FROM farm.farm_profile WHERE tenant_id = $1', [tenant]);
    assert.deepEqual(await removeRf2Demo(harness.db, { tenantId: tenant, env: ENV, byTests: true }), { farms: 2 });
    assert.deepEqual(await all('SELECT count(*)::int AS n FROM farm.farm_profile WHERE tenant_id = $1', [tenant]), [{ n: farmsBefore - 2 }]);
    assert.ok(await all(`SELECT 1 FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [tenant]).then((r) => r.length === 1), 'the account\'s own farm stays');
  });
  test('the views: a demo account sees the example labelled; the same account, no longer demo, sees none of it', async () => {
    await loadRf2Demo(harness.db, { tenantId: tenant, sources: MADE_UP, env: ENV, byTests: true });
    const pivot = await farmOf('pivot'); const gal = await farmOf('gallipoli');
    let r = await viewer.get(`/farm/farms/${pivot}/sensor-disagreement`);
    assert.equal(r.status, 200, r.text);
    const [z] = r.data.zones;
    // The kit's made-up estimates carry no uncertainty, so they are held back like any other (not_qualified).
    assert.deepEqual([r.data.demo, z.zone_name, z.state, z.reason, z.pair.origin], [true, 'West', 'unavailable', 'not_qualified', 'simulated']);
    assert.ok(z.comparisons.every((x) => x.state === 'unavailable' && x.reason === 'not_qualified'));
    r = await viewer.get(`/farm/farms/${gal}/response-iq`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.windows.length, new Set(r.data.windows.map((w) => w.origin)).size, r.data.windows[0].origin], [3, 1, 'public_reference']);
    await demo(false);
    r = await viewer.get(`/farm/farms/${pivot}/sensor-disagreement`);
    assert.deepEqual([r.data.demo, r.data.zones[0].detail, r.data.probes.length], [false, 'no_pair', 0]);
    assert.ok(!JSON.stringify(r.data).includes('simulated'));
    r = await viewer.get(`/farm/farms/${gal}/response-iq`);
    assert.equal(r.status, 200);
    assert.equal(r.data.windows.length, 0);
    assert.ok(!JSON.stringify(r.data).includes('public_reference'));
    assert.equal((await other.get(`/farm/farms/${pivot}/sensor-disagreement`)).status, 404, 'another customer');
  });
});

describe('the RF2 kit files', { skip: hasKit ? false : 'set RF2_KIT_DIR to the RF2 kit folder to load its own files' }, () => {
  const kitText = (n) => readFileSync(join(KIT, n), 'utf8');
  test('the board\'s Gallipoli figures reproduce from the loaded rows', async () => {
    await loadRf2Demo(harness.db, { tenantId: tenant, sources: { gallipoli: { text: kitText('gallipoli.csv') }, pivot: { text: kitText('fixture.csv') } }, env: ENV, byTests: true, pinned: true });
    const farm = await farmOf('gallipoli');
    const [{ sha }] = await all(`SELECT custom_context->>'source_sha256' AS sha FROM farm.farm_profile WHERE id = $1`, [farm]);
    assert.equal(sha, KIT_SHA256.gallipoli);
    // The kit's orchard rule (farm.py `hit`), applied to the stored rows: a depth responds
    // when at least 2 of its 3 probes rose by 0.003 or more.
    const rows = await all(
      `SELECT w.kind, w.litres, w.local_day::text AS day,
              (SELECT count(*) FILTER (WHERE p.rise >= 0.003) >= 2 FROM farm.irrigation_window_probe p WHERE p.window_id = w.id AND p.depth_cm = 30) AS shallow,
              (SELECT count(*) FILTER (WHERE p.rise >= 0.003) >= 2 FROM farm.irrigation_window_probe p WHERE p.window_id = w.id AND p.depth_cm = 60) AS deep,
              (SELECT count(*)::int FROM farm.irrigation_window_probe p WHERE p.window_id = w.id) AS probes
         FROM farm.irrigation_window w WHERE w.farm_id = $1 AND w.origin = 'public_reference' AND w.derived_from = 'imported'`, [farm]);
    const events = rows.filter((r) => r.kind === 'event'); const controls = rows.filter((r) => r.kind === 'control');
    const review = events.filter((r) => !r.shallow);
    const sum = (xs) => xs.reduce((s, r) => s + r.litres, 0);
    assert.ok(rows.every((r) => r.probes === 6));
    assert.deepEqual({
      events: events.length, controls: controls.length,
      shallow: events.filter((r) => r.shallow).length, deep: events.filter((r) => r.deep).length,
      controlShallow: controls.filter((r) => r.shallow).length, controlDeep: controls.filter((r) => r.deep).length,
      review: review.length, litres: sum(events), reviewLitres: sum(review),
    }, { events: 20, controls: 9, shallow: 12, deep: 6, controlShallow: 0, controlDeep: 0, review: 8, litres: 565_731, reviewLitres: 156_636 });
    const sept7 = events.find((r) => r.day === '2022-09-07');
    assert.deepEqual([sept7.litres, sept7.shallow, sept7.deep], [53_091, false, false], 'the board\'s 7 September case: no majority rise');
    // Pivot 07: the kit flags only its last day ("Check calibration mismatch").
    const pivot = await farmOf('pivot');
    const r = await viewer.get(`/farm/farms/${pivot}/sensor-disagreement`);
    const [z] = r.data.zones;
    // The kit flags it, but its made-up estimate has no uncertainty, so it is held back here.
    assert.deepEqual([z.zone_name, z.local_day, z.state, z.reason], ['East', '2026-08-30', 'unavailable', 'not_qualified']);
    assert.ok(z.comparisons.every((x) => x.state === 'unavailable' && x.reason === 'not_qualified'));
  });
});
