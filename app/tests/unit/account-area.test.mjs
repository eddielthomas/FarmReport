// The address rule (owner, 2026-12-29: address data only inside the area the account is set
// up for): the pure parts of api/v1/farm/account-area.mjs, and the places that must hold no
// address at all. The database part (pointInAccountArea) is in
// tests/integration/address-rule.test.mjs.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ADDRESS_KEY, hasAddress, middleOf, placePoint, withoutAddresses } from '../../api/v1/farm/account-area.mjs';
import { FIELDS as FEMA_FIELDS } from '../../scripts/data/fema-structures.mjs';
import { readFile as readSupplierFile } from '../../api/v1/farm/features/supplier-import/rules.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('address fields', () => {
  test('every way a lookup names an address is caught', () => {
    for (const k of ['address', 'addressAtPoint', 'display_name', 'ADDR', 'site_addr', 'SITUS_ADDR', 'street', 'postcode', 'postal_code',
      'zip', 'zip_code', 'zipcode', 'housenumber', 'house_number', 'PROP_ADDR', 'PROP_CITY', 'PROP_ZIP', 'PROP_ST']) {
      assert.ok(ADDRESS_KEY.test(k.toLowerCase()), k);
    }
  });
  test('what a farm needs is kept: outline, area, source, tier, state and county names', () => {
    for (const k of ['geometry', 'geojson', 'boundingbox', 'lat', 'lon', 'area_ha', 'source', 'tier', 'state', 'county', 'parcel', 'twinSeed', 'config', 'properties']) {
      assert.ok(!ADDRESS_KEY.test(k.toLowerCase()), k);
    }
  });
  test('removed at any depth, the rest left as it was', () => {
    const answer = {
      ok: true, source: 'cadastral', area_ha: 12,
      parcel: { type: 'Feature', geometry: { type: 'Point', coordinates: [-96.7, 40.8] }, properties: { area_ha: 12, SITUS_ADDR: '9 Other Road', PROP_ZIP: '68508' } },
      twinSeed: { geom: null, config: { address: '9 Other Road, Lincoln', area_ha: 12 } },
      addressAtPoint: { address: '9 Other Road, Lincoln' },
      list: [{ display_name: '9 Other Road' }, { name: 'North' }],
    };
    const kept = withoutAddresses(answer);
    assert.equal(hasAddress(answer), true);
    assert.equal(hasAddress(kept), false);
    assert.doesNotMatch(JSON.stringify(kept), /Other Road|Lincoln|68508/);
    assert.deepEqual(kept.parcel.geometry, answer.parcel.geometry);
    assert.deepEqual(kept.twinSeed.config, { area_ha: 12 });
    assert.deepEqual(kept.list, [{}, { name: 'North' }]);
    assert.equal(kept.source, 'cadastral');
    assert.equal(answer.addressAtPoint.address, '9 Other Road, Lincoln', 'the original is not changed');
  });
});

describe('where an answer is', () => {
  test('the middle of an outline\'s box', () => {
    assert.deepEqual(middleOf({ type: 'Polygon', coordinates: [[[-94, 41], [-93, 41], [-93, 42], [-94, 41]]] }), { lat: 41.5, lon: -93.5 });
    assert.deepEqual(middleOf({ type: 'Point', coordinates: [-93.6, 42] }), { lat: 42, lon: -93.6 });
    assert.equal(middleOf(null), null);
    assert.equal(middleOf({ type: 'Polygon', coordinates: [[['x', 1]]] }), null);
    assert.equal(middleOf({ type: 'Point', coordinates: [500, 42] }), null, 'not a place on Earth');
  });
  test('a Nominatim place: its own point, else its outline\'s middle', () => {
    assert.deepEqual(placePoint({ lat: '42.03', lon: '-93.62' }), { lat: 42.03, lon: -93.62 });
    assert.deepEqual(placePoint({ geojson: { type: 'Point', coordinates: [-93.6, 42] } }), { lat: 42, lon: -93.6 });
    assert.equal(placePoint({ lat: '95', lon: '0' }), null);
    assert.equal(placePoint(null), null);
  });
});

describe('places that keep no address at all', () => {
  test('our copy of FEMA USA Structures keeps no address field (PROP_*) and no population (POP_*)', () => {
    assert.deepEqual(FEMA_FIELDS, ['OCC_CLS', 'PRIM_OCC', 'SQFEET', 'IMAGE_DATE', 'LATITUDE', 'LONGITUDE']);
    const sql = read('api/v1/db/sql/673_feat_structures__fema-buildings.sql');
    const table = sql.slice(sql.indexOf('CREATE TABLE IF NOT EXISTS platform.fema_structure ('), sql.indexOf(') PARTITION BY'));
    assert.doesNotMatch(table, /prop_|addr|street|zip|city|pop_/i);
    assert.match(read('scripts/data/fema-convert.py'), /FIELDS = \["OCC_CLS", "PRIM_OCC", "SQFEET", "IMAGE_DATE", "LATITUDE", "LONGITUDE"\]/);
  });
  test('the supplier import leaves address columns behind: only their names are said to be unused', () => {
    const r = readSupplierFile('supplier,farm name,address,zip\nPrairie,North Field,12 Elm Street Ames,50010\n');
    assert.deepEqual(r.ignored, ['address', 'zip']);
    assert.doesNotMatch(JSON.stringify(r), /Elm Street|50010/);
  });
  test('the land report sends only the outline and says where by coordinates, never an address', () => {
    const src = read('api/v1/farm/features/report-land/feature.mjs') + read('api/v1/farm/features/report-land/rules.mjs');
    assert.doesNotMatch(src, /geocod|nominatim|display_name|address/i);
  });
});

describe('Find my farm asks only as someone setting up a farm', () => {
  test('address lookup and parcel lookup need farm.profile.write or farm:onboard', () => {
    assert.match(read('api/v1/farm/geocoder.mjs'), /farmGate\(req, res, 'farm\.profile\.write', 'farm:onboard'\)/);
    const gw = read('api/v1/farm/gateway.mjs');
    const parcel = gw.slice(gw.indexOf('async function parcelPost'), gw.indexOf('export async function parcel('));
    assert.match(parcel, /farmGate\(req, res, 'farm\.profile\.write', 'farm:onboard'\)/);
    assert.match(parcel, /withoutAddresses\(parsed\)/);
  });
});
