// Bringing in the experimenter's zone estimates: staff only, checked, mapped to this
// farm's zones, stored once. All data is made up (tests/fixtures/science-estimates-doc.mjs).
process.env.FARM_RF2 = '1';   // the RF2 family is off without it; the API process inherits this

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { zone as docZone, doc } from '../fixtures/science-estimates-doc.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { digestOf } = await import('../../api/v1/farm/features/science-estimates/contract.mjs');

let owner; let manager; let viewer; let admin; let rival; let rivalAdmin;
let farm; let z1; let z2; let otherFarm; let otherZone; let rivalFarm; let rivalZone;
const path = (f = farm) => `/farm/farms/${f}/science-estimates`;
const body = (over = {}) => ({ document: doc(), zone_map: { 'Zone 01': z1, 'Zone 02': z2 }, origin: 'observed', ...over });
const send = (b = body(), who = admin, f = farm) => who.post(path(f), b);
const estimates = () => all('SELECT * FROM farm.science_estimate ORDER BY zone_id, kind');
const imports = () => all('SELECT * FROM farm.science_import ORDER BY created_at');

before(async () => {
  await start();
  [owner, manager, viewer, admin, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  rivalAdmin = await login('admin', 'acme-produce').catch(() => null);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  [{ id: z1 }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  const zoneOn = async (tenant, f, name, lon) => (await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, 'field', ST_GeomFromGeoJSON($4)::geography) RETURNING id`,
    [tenant, f, name, JSON.stringify(square(lon, 42))]))[0].id;
  const farmOf = async (tenant, name) => (await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [tenant, name]))[0].id;
  z2 = await zoneOn(manager.tenant, farm, 'North block', -93.5);
  otherFarm = await farmOf(manager.tenant, 'Second farm');
  otherZone = await zoneOn(manager.tenant, otherFarm, 'Second farm zone', -93.6);
  rivalFarm = await farmOf(rival.tenant, 'Rival farm');
  rivalZone = await zoneOn(rival.tenant, rivalFarm, 'Rival zone', -93.7);
});
after(stop);
beforeEach(async () => {
  await db.query('DELETE FROM farm.science_estimate');
  await db.query('DELETE FROM farm.science_import');
});

describe('importing', () => {
  test('staff import a document: one row per zone and kind, missing kept missing with its reason', async () => {
    const r = await send();
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.contract, r.data.contract_version, r.data.generated, r.data.origin, r.data.zone_count, r.data.rows, r.data.already],
      ['zone_science', '1.0.0', '2026-12-20', 'observed', 2, 4, false]);
    assert.equal(r.data.source_digest, digestOf(doc()));
    const rows = await estimates();
    assert.equal(rows.length, 4);
    for (const e of rows) {
      assert.deepEqual([e.tenant_id, e.farm_id, e.value, e.uncertainty, e.maturity, e.contract_version, e.origin, e.source_digest],
        [manager.tenant, farm, null, null, 'DEVELOPMENT_UNVALIDATED', '1.0.0', 'observed', digestOf(doc())]);
      assert.ok(['NO_THERMAL', 'NO_MOISTURE'].includes(e.null_reason));
    }
    assert.deepEqual(new Set(rows.map((e) => e.zone_id)), new Set([z1, z2]));
    const [i] = await imports();
    assert.deepEqual([i.zone_map, i.reason_codes, i.imported_by], [{ 'Zone 01': z1, 'Zone 02': z2 }, { NO_THERMAL: 'made-up words' }, admin.id]);
    const list = await admin.get(path());
    assert.deepEqual([list.status, list.data.imports.length, list.data.imports[0].rows], [200, 1, 4]);
  });
  test('a value is stored as given, and a zero stays a zero', async () => {
    const d = doc({}, [docZone('Zone 01', { thermal_contrast_k: 0, null_reasons: { surface_class: 'A', moisture_indicator: 'B', drydown_days: 'C', persistence_score: 'D' } }), docZone('Zone 02')]);
    assert.equal((await send(body({ document: d }))).status, 201);
    const [t] = await all(`SELECT value, null_reason FROM farm.science_estimate WHERE zone_id = $1 AND kind = 'thermal_contrast_k'`, [z1]);
    assert.deepEqual([t.value, t.null_reason], [0, null]);
  });
  test('the same document again changes nothing; with another mapping or origin it is refused', async () => {
    const first = await send();
    const again = await send(body({ document: JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(doc()).reverse()))) }));
    assert.deepEqual([again.status, again.data.id, again.data.already], [200, first.data.id, true]);
    const both = await Promise.all([send(body({ document: doc({ generated: '2026-12-21' }) })), send(body({ document: doc({ generated: '2026-12-21' }) }))]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 201]);
    assert.equal((await send(body({ zone_map: { 'Zone 01': z2, 'Zone 02': z1 } }))).status, 409);
    assert.equal((await send(body({ origin: 'simulated' }))).json.error, 'already_imported');
    assert.deepEqual([(await imports()).length, (await estimates()).length], [2, 8]);
  });
  test('only Report.Farm staff may import or list; the account\'s own people are refused', async () => {
    for (const who of [owner, manager, viewer]) {
      assert.equal((await send(body(), who)).status, 403);
      assert.equal((await who.get(path())).status, 403);
    }
    assert.equal((await imports()).length, 0);
  });
  test('another customer\'s farm or zone is as if it were not there', async () => {
    assert.equal((await send(body(), admin, rivalFarm)).status, 404);
    assert.equal((await admin.get(path(rivalFarm))).status, 404);
    assert.equal((await send(body(), admin, randomUUID())).status, 404);
    for (const z of [rivalZone, otherZone, randomUUID()]) assert.equal((await send(body({ zone_map: { 'Zone 01': z1, 'Zone 02': z } }))).status, 404, z);
    assert.equal((await send(body(), rival, rivalFarm)).status, 403, 'a customer is never staff');
    if (rivalAdmin) assert.equal((await send(body(), rivalAdmin, farm)).status, 404, 'staff working in another account');
    assert.equal((await imports()).length, 0);
  });
  test('a tenant id in the body is ignored', async () => {
    assert.equal((await send({ ...body(), tenant_id: rival.tenant, farm_id: rivalFarm })).status, 201);
    assert.deepEqual((await imports()).map((i) => [i.tenant_id, i.farm_id]), [[manager.tenant, farm]]);
  });
  test('bad input is refused and nothing is stored', async () => {
    for (const [b, error, at] of [
      [body({ origin: 'real' }), 'invalid_origin', 'origin'], [body({ origin: undefined }), 'invalid_origin', 'origin'],
      [body({ document: doc({ contract: 'x' }) }), 'wrong_contract', '$.contract'],
      [body({ document: doc({ version: '2.0.0' }) }), 'unsupported_version', '$.version'],
      [body({ document: doc({}, [docZone('Zone 01', { validation_status: 'QUALIFIED' }), docZone('Zone 02')]) }), 'invalid_value', '$.zones[0].validation_status'],
      [body({ document: doc({}, [docZone('Zone 01', { null_reasons: {} }), docZone('Zone 02')]) }), 'missing_null_reason', null],
      [body({ document: doc({}, [docZone('Zone 01', { thermal_contrast_k: '2' }), docZone('Zone 02')]) }), 'invalid_value', '$.zones[0].thermal_contrast_k'],
      [body({ document: null }), 'invalid_document', '$'],
      [body({ zone_map: { 'Zone 01': z1 } }), 'unmapped_zone', 'zone_map.Zone 02'],
      [body({ zone_map: { 'Zone 01': z1, 'Zone 02': z1 } }), 'zone_mapped_twice', 'zone_map.Zone 02'],
      [body({ zone_map: { 'Zone 01': z1, 'Zone 02': 'north' } }), 'invalid_zone_id', 'zone_map.Zone 02'],
      [body({ zone_map: [] }), 'invalid_zone_map', 'zone_map'],
    ]) {
      const r = await send(b);
      assert.equal(r.status, 400, `${error}: ${r.text}`);
      assert.equal(r.json.error, error);
      if (at) assert.equal(r.json.at, at);
    }
    for (const b of [[], 'text', null]) assert.equal((await admin.post(path(), b)).status, 400, JSON.stringify(b));
    assert.equal((await admin.post(path())).status, 400, 'no body at all');
    assert.deepEqual([(await imports()).length, (await estimates()).length], [0, 0]);
  });
});
