// Customer portal scenes after the switch from CARTO to OpenFreeMap (docs/core/map-tile-terms.md):
// which style each scene draws, how older saved scenes map, and the thumbnails.
// customer-scenes.ts imports React-side modules, so its marked pure part is cut out and loaded
// on its own (as in join-screens.test.mjs); the rest is checked by reading the source.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as street from '../../src/crm/components/farm/street-styles.ts';
import * as basemap from '../../src/crm/components/farm/basemap.ts';

const read = (rel) => readFileSync(new URL(`../../src/crm/${rel}`, import.meta.url), 'utf8');
const SRC = read('lib/customer-scenes.ts');
const m = /\/\/ --- pure:[^\n]*\n([\s\S]*?)\/\/ --- end pure ---/.exec(SRC);
assert.ok(m, 'customer-scenes.ts has a marked pure part');
assert.doesNotMatch(m[1], /^\s*import\s/m);
const pure = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(m[1])).toString('base64')}`);

describe('scene styles: OpenFreeMap', () => {
  test('streets → positron, dark → dark, the same addresses as street-styles.ts', () => {
    assert.equal(pure.SCENE_STREET_STYLE.streets, street.STREET_STYLES.positron);
    assert.equal(pure.SCENE_STREET_STYLE.dark, street.STREET_STYLES.dark);
  });
  test('baseStyleFor hands MapLibre those addresses; satellite stays the EOX imagery', () => {
    assert.match(SRC, /if \(tile === 'dark'\) return SCENE_STREET_STYLE\.dark;/);
    assert.match(SRC, /if \(tile === 'streets'\) return SCENE_STREET_STYLE\.streets;/);
    assert.match(SRC, /base: imageryRasterSource\(\)/);
  });
  test('the portal opens on positron and applyBrandStyle reads older ids', () => {
    const page = read('pages/CustomerConsole.tsx');
    assert.match(page, /style: SCENE_STREET_STYLE\.streets,/);
    assert.match(SRC, /const want = normalizeBasemapId\(brandId\);/);
    assert.match(page, /normalizeBasemapId\(activeScene\.basemap_id\)/);
  });
});

describe('normalizeBasemapId: older saved scenes', () => {
  test('brand ids pass through', () => {
    for (const id of ['satellite', 'hydrovision', 'thermsight', 'pressurepulse', 'nightwatch', 'echoscan', 'coherencemap', 'greenline', 'deepgrid', 'riskatlas']) {
      assert.equal(pure.normalizeBasemapId(id), id);
    }
  });
  test("the API's legacy 'streets' and 'dark' map to the brand basemaps on positron and dark", () => {
    assert.equal(pure.normalizeBasemapId('streets'), 'deepgrid');
    assert.equal(pure.normalizeBasemapId('dark'), 'nightwatch');
  });
  test('CARTO style names map to the same looks', () => {
    for (const id of ['light_all', 'positron', 'voyager', 'carto-light', 'carto-voyager', 'light']) assert.equal(pure.normalizeBasemapId(id), 'deepgrid', id);
    for (const id of ['dark_all', 'dark-matter', 'carto-dark', 'DARK_ALL']) assert.equal(pure.normalizeBasemapId(id), 'nightwatch', id);
  });
  test('unknown, empty or not a string → the portal default', () => {
    for (const v of ['', 'nope', null, undefined, 42, {}]) assert.equal(pure.normalizeBasemapId(v), 'deepgrid');
  });
  test('every legacy name lands on a brand id', () => {
    for (const v of Object.values(pure.LEGACY_BASEMAP_IDS)) assert.equal(pure.normalizeBasemapId(v), v);
  });
  test('the API accepts the same legacy names this maps', () => {
    const api = readFileSync(new URL('../../api/v1/crm/scenes.mjs', import.meta.url), 'utf8');
    for (const id of ['streets', 'dark']) assert.match(api, new RegExp(`'${id}'`));
  });
});

describe('scene thumbnails: an EOX tile, never CARTO', () => {
  test('tileAt: the slippy tile covering a point', () => {
    assert.deepEqual(pure.tileAt(0, 0, 1), { z: 1, x: 1, y: 1 });
    assert.deepEqual(pure.tileAt(51.5, -0.12, 10), { z: 10, x: 511, y: 340 });
    assert.equal(pure.tileAt(NaN, 0, 3), null);
    assert.equal(pure.tileAt(89, 0, 3), null, 'past Web Mercator');
    assert.deepEqual(pure.tileAt(0, 180, 2), { z: 2, x: 3, y: 2 }, 'clamped to the last column');
  });
  test('sceneThumbUrl uses the imagery tile, zoom capped at the imagery maxzoom', () => {
    assert.match(SRC, /export function sceneThumbUrl/);
    assert.match(SRC, /Math\.min\(IMAGERY_MAXZOOM, Math\.round\(Number\(s\.zoom \?\? 12\) - 2\)\)/);
    assert.match(SRC, /imageryTileUrl\(t\.z, t\.x, t\.y\)/);
    assert.equal(basemap.IMAGERY_MAXZOOM, 15);
    const page = read('pages/CustomerConsole.tsx');
    assert.doesNotMatch(page, /function sceneThumbUrl/, 'the old CARTO thumbnail helper is gone');
    assert.match(page, /const thumb = sceneThumbUrl\(s\);/);
    assert.match(page, /backgroundColor: '#1a1f2e'/, 'a plain background when the tile is missing');
  });
  test('the imagery tile for a scene, worked through', () => {
    const t = pure.tileAt(42.03, -93.63, 10);
    assert.equal(basemap.imageryTileUrl(t.z, t.x, t.y), `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/10/${t.y}/${t.x}.jpg`);
  });
});
