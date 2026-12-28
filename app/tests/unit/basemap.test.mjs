// The satellite basemap: one tile address and credit for every map (docs/core/data-credits.md).
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as basemap from '../../src/crm/components/farm/basemap.ts';
import * as words from '../../src/crm/components/farm/credit-words.ts';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => readFileSync(join(APP, p), 'utf8');

describe('basemap.ts: the open imagery, in one place', () => {
  test('EOX 2016 layer, the only CC BY year EOX allows on its free endpoint for commercial apps', () => {
    assert.equal(basemap.IMAGERY_HOST, 'https://tiles.maps.eox.at');
    assert.equal(basemap.IMAGERY_LAYER, 's2cloudless_3857');
    assert.equal(basemap.IMAGERY_TILES, 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg');
    assert.doesNotMatch(basemap.IMAGERY_TILES, /s2cloudless-20(1[89]|2\d)/, 'later years are non-commercial');
  });
  test('the credit names the 2016 data, matching the layer', () => {
    assert.match(basemap.IMAGERY_CREDIT, /Copernicus Sentinel data 2016\), CC BY 4\.0$/);
    assert.equal(basemap.IMAGERY_ATTRIBUTION, words.IMAGERY_ATTRIBUTION);
  });
  test('a tile address: row is y, column is x', () => {
    assert.equal(basemap.imageryTileUrl(14, 8123, 5397), 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/14/5397/8123.jpg');
  });
  test('the MapLibre source carries the credit and stops at the sharp zoom', () => {
    const s = basemap.imageryRasterSource();
    assert.deepEqual(s, { type: 'raster', tiles: [basemap.IMAGERY_TILES], tileSize: 256, maxzoom: 15, attribution: words.IMAGERY_ATTRIBUTION });
    assert.notEqual(basemap.imageryRasterSource(), s, 'a fresh object each time (MapLibre may keep it)');
  });
});

describe('no Esri tiles left, and every imagery screen shows the credit', () => {
  const SKIP = new Set(['node_modules', 'dist', '_rwr_legacy', '.vite']);
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(m?js|tsx?|html|json|css)$/.test(name)) files.push(p);
    }
  };
  for (const d of ['src', 'api', 'public', 'scripts', 'services']) { try { walk(join(APP, d)); } catch { /* absent */ } }
  for (const name of readdirSync(APP)) if (name.endsWith('.html')) files.push(join(APP, name));
  test('no app file loads arcgisonline.com', () => {
    const hits = files.filter((p) => read(relative(APP, p)).includes('arcgisonline'));
    assert.deepEqual(hits.map((p) => relative(APP, p)), []);
  });
  test('the CSP allows the EOX tiles, not the Esri hosts', () => {
    const s = read('api/v1/lib/hardening.mjs');
    assert.match(s, /img-src[^"]*https:\/\/tiles\.maps\.eox\.at/);
    assert.match(s, /connect-src[^"]*https:\/\/tiles\.maps\.eox\.at/);
  });
  for (const f of ['src/crm/pages/CustomerDashboard.tsx', 'src/dashboard/panels/MapViewport.tsx', 'src/crm/lib/customer-scenes.ts']) {
    test(`${f.split('/').at(-1)}: imagery from basemap.ts, credit on`, () => {
      const s = read(f);
      assert.match(s, /imageryRasterSource\(\)/);
      assert.doesNotMatch(s, /attributionControl: false/);
    });
  }
  for (const f of ['src/engines/map-2d.js', 'src/engines/globe-maplibre.js']) {
    test(`${f.split('/').at(-1)}: imagery from basemap.ts, its own credit control not compact`, () => {
      const s = read(f);
      assert.match(s, /imageryRasterSource\(\)/);
      assert.match(s, /new maplibregl\.AttributionControl\(\)/);
      assert.doesNotMatch(s, /compact: true/);
    });
  }
  test('hd-3d.js (Cesium hides its own box): draws the imagery credit line itself', () => {
    const s = read('src/engines/hd-3d.js');
    assert.match(s, /url: IMAGERY_TILES/);
    assert.match(s, /satellite: IMAGERY_CREDIT/);
    assert.match(s, /host\.appendChild\(credit\)/);
  });
  test('dashboard.html fallback globe: tiles from basemap.ts and a credit line', () => {
    const s = read('dashboard.html');
    assert.match(s, /return imageryTileUrl\(z,x,y\)/);
    assert.match(s, /id="gcCredit" data-credit=""/);
    assert.match(s, /\$\{IMAGERY_CREDIT\}/);
  });
});
