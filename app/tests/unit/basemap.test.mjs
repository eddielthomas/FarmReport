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

describe('basemap.ts: USGS aerial imagery for US farms', () => {
  test('the USGS tile address: The National Map, row is y, column is x', () => {
    assert.equal(basemap.US_IMAGERY_HOST, 'https://basemap.nationalmap.gov');
    assert.equal(basemap.US_IMAGERY_TILES, 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}');
    assert.equal(basemap.usImageryTileUrl(16, 15723, 24320), 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/16/24320/15723');
    assert.equal(basemap.US_IMAGERY_MAXZOOM, 16, 'the cache stops at level 16; 17 answers 404');
    assert.equal(basemap.US_IMAGERY_MINZOOM, 11);
  });
  test('the USGS host is not an Esri host', () => {
    assert.doesNotMatch(basemap.US_IMAGERY_TILES, /arcgisonline|arcgis\.com/);
  });
  const IN = {
    'Ames, Iowa': [-93.63, 42.03], 'Central Valley, California': [-120.5, 36.8], 'Salinas Valley': [-121.6, 36.6],
    'Yakima, Washington': [-120.5, 46.6], 'Red River Valley, North Dakota': [-96.9, 47.9], 'Kansas wheat': [-98.0, 38.5],
    'Mississippi Delta': [-90.7, 33.4], 'Florida, Lake Okeechobee': [-80.9, 26.9], 'Imperial Valley (El Centro)': [-115.56, 32.79],
    'Lancaster County, Pennsylvania': [-76.3, 40.0], 'Aroostook, Maine': [-68.0, 46.7], 'Door County, Wisconsin': [-87.2, 45.0],
    'The Thumb, Michigan': [-83.1, 43.6], 'Maui': [-156.45, 20.85], 'Puerto Rico': [-66.5, 18.2], 'St Croix': [-64.75, 17.73],
    'Guam': [144.78, 13.45], 'Saipan': [145.74, 15.18], 'American Samoa': [-170.71, -14.3], 'Lubbock, Texas': [-101.85, 33.58],
  };
  const OUT = {
    'Leamington, Ontario': [-82.6, 42.05], 'Windsor, Ontario': [-83.03, 42.31], 'Toronto': [-79.4, 43.7], 'Niagara-on-the-Lake': [-79.07, 43.25],
    'Victoria, BC': [-123.37, 48.43], 'Saskatoon': [-106.6, 52.1], 'Cornwall, Ontario': [-74.73, 45.02], 'St Stephen, New Brunswick': [-67.27, 45.19],
    'Campobello Island': [-66.95, 44.87], 'Mexicali': [-115.45, 32.62], 'Tijuana': [-117.03, 32.52], 'Ciudad Juarez': [-106.45, 31.7],
    'Monterrey': [-100.3, 25.6], 'Reynosa': [-98.28, 26.08], 'Nogales, Sonora': [-110.94, 31.3], 'Grand Bahama': [-78.7, 26.6],
    'Tortola, BVI': [-64.62, 18.43], 'Havana': [-82.38, 23.13], 'Bermuda': [-64.78, 32.3], 'Anchorage, Alaska (10 m, licensed)': [-149.9, 61.2],
    "Chateau d'Yquem": [-0.33, 44.55], 'Gallipoli, Italy': [17.99, 40.06], 'Sydney': [151.2, -33.87], 'null island': [0, 0],
  };
  for (const [name, [lng, lat]] of Object.entries(IN)) test(`USGS for ${name}`, () => assert.ok(basemap.usImageryBoxAt(lng, lat), name));
  for (const [name, [lng, lat]] of Object.entries(OUT)) test(`EOX for ${name}`, () => assert.equal(basemap.usImageryBoxAt(lng, lat), null, name));
  // Farms right at the border, within a few km of it, on the US side: each was a gap when the
  // lower 48 was cut into boxes (2026-12-28) and gets USGS from the outline.
  const BORDER_IN = {
    'Lynden, Washington (Fraser lowland)': [-122.45, 48.99], 'Sumas, Washington': [-122.26, 48.995], 'Point Roberts': [-123.06, 48.98],
    'Oroville, Washington': [-119.43, 48.985], 'Sweetgrass, Montana': [-111.96, 48.99], 'Portal, North Dakota': [-102.55, 48.99],
    'Pembina, North Dakota': [-97.24, 48.99], 'Roseau, Minnesota': [-95.76, 48.98], 'Northwest Angle': [-95.07, 49.35],
    'Sault Ste Marie, Michigan': [-84.35, 46.49], 'Detroit riverfront': [-83.05, 42.335], 'Port Huron': [-82.43, 42.98],
    'Lewiston, New York (Niagara)': [-79.04, 43.17], 'Massena, New York': [-74.89, 44.99], 'Champlain, New York': [-73.45, 44.99],
    'Derby Line, Vermont': [-72.1, 44.995], 'Fort Kent, Maine': [-68.6, 47.25], 'Madawaska, Maine': [-68.33, 47.35],
    'Houlton, Maine': [-67.85, 46.13], 'Calais, Maine': [-67.28, 45.18], 'Eastport, Maine': [-66.99, 44.905],
    'San Ysidro, California': [-117.04, 32.55], 'Calexico, California': [-115.5, 32.675], 'San Luis, Arizona': [-114.78, 32.495],
    'Nogales, Arizona': [-110.94, 31.345], 'Douglas, Arizona': [-109.55, 31.35], 'Columbus, New Mexico': [-107.64, 31.79],
    'El Paso valley (Ysleta)': [-106.32, 31.69], 'Presidio, Texas': [-104.37, 29.565], 'Del Rio, Texas': [-100.9, 29.37],
    'Eagle Pass, Texas': [-100.49, 28.715], 'Laredo, Texas': [-99.5, 27.52], 'Hidalgo, Texas (Rio Grande Valley)': [-98.26, 26.11],
    'Brownsville, Texas': [-97.5, 25.91], 'Homestead, Florida': [-80.48, 25.47], 'Key West': [-81.78, 24.56],
  };
  // Just over the border: Canadian and Mexican towns a km or two from it.
  const BORDER_OUT = {
    'Abbotsford, BC': [-122.3, 49.03], 'White Rock, BC': [-122.8, 49.025], 'Emerson, Manitoba': [-97.21, 49.01],
    'Sault Ste Marie, Ontario': [-84.33, 46.52], 'Sarnia, Ontario': [-82.39, 42.97], 'Amherstburg, Ontario': [-83.11, 42.1],
    'Fort Erie, Ontario': [-78.93, 42.9], 'Stanstead, Quebec': [-72.1, 45.03], 'Edmundston, New Brunswick': [-68.33, 47.37],
    'San Luis Rio Colorado': [-114.78, 32.46], 'Ojinaga': [-104.41, 29.55], 'Piedras Negras': [-100.52, 28.69],
    'Nuevo Laredo': [-99.52, 27.48], 'Matamoros': [-97.5, 25.87],
  };
  for (const [name, [lng, lat]] of Object.entries(BORDER_IN)) test(`USGS at the border: ${name}`, () => assert.ok(basemap.usImageryBoxAt(lng, lat), name));
  for (const [name, [lng, lat]] of Object.entries(BORDER_OUT)) test(`EOX over the border: ${name}`, () => assert.equal(basemap.usImageryBoxAt(lng, lat), null, name));
  test('every area has a name and real bounds; an outline sits inside its bounds', () => {
    for (const a of basemap.US_IMAGERY_AREAS) {
      const b = a.bounds;
      assert.ok(typeof a.name === 'string' && a.name.length > 2);
      assert.ok(b[0] < b[2] && b[1] < b[3], a.name);
      assert.ok(b[0] >= -180 && b[2] <= 180 && b[1] >= -90 && b[3] <= 90, a.name);
      if (!a.ring) continue;
      assert.equal(a.ring.length % 2, 0, a.name);
      for (let i = 0; i < a.ring.length; i += 2) assert.ok(a.ring[i] >= b[0] && a.ring[i] <= b[2] && a.ring[i + 1] >= b[1] && a.ring[i + 1] <= b[3], `${a.name} point ${i / 2}`);
    }
  });
  test('the lower-48 outline stays small and fast', () => {
    const lower = basemap.US_IMAGERY_AREAS.find((a) => a.name === 'Lower 48');
    assert.ok(lower.ring.length / 2 < 1200, `${lower.ring.length / 2} points`);
    const t0 = performance.now();
    for (let i = 0; i < 2000; i++) basemap.usImageryBoxAt(-125 + (i % 60), 25 + (i % 25));
    assert.ok(performance.now() - t0 < 500, 'two thousand look-ups well under half a second');
  });
  test('inRing: the even-odd rule on a flat ring', () => {
    const sq = [0, 0, 2, 0, 2, 2, 0, 2];
    assert.equal(basemap.inRing(sq, 1, 1), true);
    assert.equal(basemap.inRing(sq, 3, 1), false);
    assert.equal(basemap.inRing(sq, 1, -0.1), false);
  });
  test('usesUsImagery takes a point, a {lng, lat} or a bbox (judged by its centre); nonsense is no', () => {
    assert.equal(basemap.usesUsImagery([-93.63, 42.03]), true);
    assert.equal(basemap.usesUsImagery({ lng: -93.63, lat: 42.03 }), true);
    assert.equal(basemap.usesUsImagery([-93.7, 42.0, -93.6, 42.1]), true);
    assert.equal(basemap.usesUsImagery([-0.34, 44.54, -0.32, 44.56]), false);
    assert.equal(basemap.usesUsImagery(null), false);
    assert.equal(basemap.usesUsImagery([]), false);
    assert.equal(basemap.usImageryBoxAt(NaN, 42), null);
  });
  test('the USGS MapLibre source: field zoom only, bounded to its box, USGS credit', () => {
    const box = basemap.usImageryBoxAt(-93.63, 42.03);
    assert.deepEqual(basemap.usImageryRasterSource(box), { type: 'raster', tiles: [basemap.US_IMAGERY_TILES], tileSize: 256, minzoom: 11, maxzoom: 16, attribution: words.US_IMAGERY_ATTRIBUTION, bounds: [...box] });
    assert.equal('bounds' in basemap.usImageryRasterSource(), false);
  });
  test('imageryAt: USGS z16 and its credit in the US, EOX z15 elsewhere', () => {
    const us = basemap.imageryAt(-93.63, 42.03);
    assert.equal(us.us, true); assert.equal(us.maxzoom, 16); assert.equal(us.credit, words.US_IMAGERY_CREDIT);
    assert.equal(us.tileUrl(16, 1, 2), basemap.usImageryTileUrl(16, 1, 2));
    const fr = basemap.imageryAt(-0.33, 44.55);
    assert.equal(fr.us, false); assert.equal(fr.maxzoom, 15); assert.equal(fr.credit, words.IMAGERY_CREDIT);
    assert.equal(fr.tileUrl(15, 1, 2), basemap.imageryTileUrl(15, 1, 2));
  });
  test('imageryCredit names what was drawn: USGS, EOX, or both', () => {
    assert.equal(basemap.imageryCredit({ us: true, eox: false }), words.US_IMAGERY_CREDIT);
    assert.equal(basemap.imageryCredit({ us: false, eox: true }), words.IMAGERY_CREDIT);
    assert.equal(basemap.imageryCredit({ us: true, eox: true }), `${words.US_IMAGERY_CREDIT}. ${words.IMAGERY_CREDIT}`);
    assert.equal(basemap.imageryCredit({ us: false, eox: false }), words.IMAGERY_CREDIT);
    assert.ok(basemap.imageryCredit({ us: true, eox: true }).includes(words.US_IMAGERY_ACK), 'the caption keeps the full USGS acknowledgement');
  });
});

// A stand-in for a MapLibre map: just the calls followUsImagery makes.
function fakeMap({ center = { lng: -93.63, lat: 42.03 }, baseId = 'imagery', baseSource = basemap.imageryRasterSource(), basePaint = {}, extraLayers = [] } = {}) {
  const sources = { [baseId]: baseSource };
  const layers = [{ id: 'bg', type: 'background' }, { id: baseId, type: 'raster', source: baseId, paint: { ...basePaint } }, ...extraLayers];
  const handlers = {};
  const calls = [];
  const map = {
    center, sources, layers, calls,
    getCenter: () => map.center,
    getStyle: () => ({ layers: layers.map((l) => ({ ...l })), sources: JSON.parse(JSON.stringify(sources)) }),
    getSource: (id) => sources[id],
    getLayer: (id) => layers.find((l) => l.id === id),
    addSource: (id, s) => { calls.push(['addSource', id]); sources[id] = s; },
    removeSource: (id) => { calls.push(['removeSource', id]); delete sources[id]; },
    addLayer: (l, before) => { calls.push(['addLayer', l.id, before]); const i = before ? layers.findIndex((x) => x.id === before) : -1; if (i < 0) layers.push({ ...l, paint: {} }); else layers.splice(i, 0, { ...l, paint: {} }); },
    removeLayer: (id) => { calls.push(['removeLayer', id]); layers.splice(layers.findIndex((l) => l.id === id), 1); },
    getPaintProperty: (id, p) => layers.find((l) => l.id === id)?.paint?.[p],
    setPaintProperty: (id, p, v) => { calls.push(['setPaint', id, p, v]); layers.find((l) => l.id === id).paint[p] = v; },
    on: (t, fn) => { (handlers[t] ??= []).push(fn); },
    off: (t, fn) => { handlers[t] = (handlers[t] ?? []).filter((f) => f !== fn); },
    fire: (t, e) => { for (const fn of handlers[t] ?? []) fn(e); },
    handlers,
  };
  return map;
}

describe('followUsImagery: the USGS layer follows the view', () => {
  test('a US farm: the USGS layer goes directly above the EOX layer, from z11, bounded to the box', () => {
    const m = fakeMap({ extraLayers: [{ id: 'zones', type: 'fill', source: 'zones' }] });
    basemap.followUsImagery(m);
    assert.deepEqual(m.layers.map((l) => l.id), ['bg', 'imagery', 'imagery-us', 'zones']);
    const l = m.layers[2];
    assert.equal(l.source, 'imagery-us'); assert.equal(l.minzoom, 11); assert.equal(l.type, 'raster');
    assert.deepEqual(m.sources['imagery-us'].bounds, [...basemap.usImageryBoxAt(-93.63, 42.03)]);
    assert.equal(m.sources['imagery-us'].attribution, words.US_IMAGERY_ATTRIBUTION);
    assert.ok(m.layers.find((x) => x.id === 'imagery'), 'EOX stays underneath: a failed USGS tile shows EOX');
  });
  test('a farm outside the US: nothing added, and no style read', () => {
    const m = fakeMap({ center: { lng: -0.33, lat: 44.55 } });
    let reads = 0; const g = m.getStyle; m.getStyle = () => { reads++; return g(); };
    basemap.followUsImagery(m);
    assert.equal(m.getLayer('imagery-us'), undefined);
    assert.equal(m.getSource('imagery-us'), undefined);
    assert.equal(reads, 0);
  });
  test('moving out of the US takes it off; moving into another box re-bounds it', () => {
    const m = fakeMap();
    basemap.followUsImagery(m);
    m.center = { lng: -156.45, lat: 20.85 }; m.fire('moveend');
    assert.deepEqual(m.sources['imagery-us'].bounds, [...basemap.usImageryBoxAt(-156.45, 20.85)], 'Hawaii box');
    m.center = { lng: -82.6, lat: 42.05 }; m.fire('moveend');
    assert.equal(m.getLayer('imagery-us'), undefined); assert.equal(m.getSource('imagery-us'), undefined);
  });
  test('idempotent: repeated events change nothing', () => {
    const m = fakeMap();
    basemap.followUsImagery(m);
    const n = m.calls.length;
    m.fire('moveend'); m.fire('styledata'); m.fire('sourcedata', { sourceDataType: 'metadata' }); m.fire('load');
    assert.equal(m.calls.length, n);
  });
  test('tile-by-tile sourcedata events are ignored', () => {
    const m = fakeMap();
    basemap.followUsImagery(m);
    let reads = 0; const g = m.getStyle; m.getStyle = () => { reads++; return g(); };
    m.fire('sourcedata', { sourceDataType: undefined }); m.fire('sourcedata', {});
    assert.equal(reads, 0);
  });
  test('streets or dark basemap, or the imagery hidden: no USGS layer', () => {
    const carto = { type: 'raster', tiles: ['https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png'], tileSize: 256 };
    const m = fakeMap({ baseId: 'base', baseSource: carto });
    basemap.followUsImagery(m);
    assert.equal(m.getLayer('imagery-us'), undefined);
    const h = fakeMap();
    basemap.followUsImagery(h);
    h.layers[1].layout = { visibility: 'none' }; h.fire('styledata');
    assert.equal(h.getLayer('imagery-us'), undefined, 'map-2d hides "satellite" for streets');
  });
  test('works whatever the screen called its EOX layer, and after a setStyle wiped it', () => {
    const m = fakeMap({ baseId: 'satellite' });
    basemap.followUsImagery(m);
    assert.ok(m.getLayer('imagery-us'));
    m.layers.splice(m.layers.findIndex((l) => l.id === 'imagery-us'), 1); delete m.sources['imagery-us'];
    m.fire('styledata');
    assert.ok(m.getLayer('imagery-us'));
  });
  test('copies the EOX layer paint (Studio dims and tints it); setImageryPaint sets both', () => {
    const m = fakeMap({ basePaint: { 'raster-saturation': -0.2, 'raster-opacity': 1 } });
    basemap.followUsImagery(m);
    assert.equal(m.getPaintProperty('imagery-us', 'raster-saturation'), -0.2);
    basemap.setImageryPaint(m, 'imagery', 'raster-opacity', 0.4);
    assert.equal(m.getPaintProperty('imagery', 'raster-opacity'), 0.4);
    assert.equal(m.getPaintProperty('imagery-us', 'raster-opacity'), 0.4);
  });
  test('the returned function stops following', () => {
    const m = fakeMap({ center: { lng: -0.33, lat: 44.55 } });
    const stop = basemap.followUsImagery(m);
    stop();
    m.center = { lng: -93.63, lat: 42.03 }; m.fire('moveend');
    assert.equal(m.getLayer('imagery-us'), undefined);
  });
  test('a map that throws is warned about, not crashed', () => {
    const m = fakeMap();
    m.addSource = () => { throw new Error('Style is not done loading'); };
    const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
    try { basemap.followUsImagery(m); } finally { console.warn = warn; }
    assert.equal(warned, 1);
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
  test('the CSP allows the EOX and USGS tiles, not the Esri hosts', () => {
    const s = read('api/v1/lib/hardening.mjs');
    assert.match(s, /img-src[^"]*https:\/\/tiles\.maps\.eox\.at/);
    assert.match(s, /connect-src[^"]*https:\/\/tiles\.maps\.eox\.at/);
    assert.match(s, /img-src[^"]*https:\/\/basemap\.nationalmap\.gov/);
    assert.match(s, /connect-src[^"]*https:\/\/basemap\.nationalmap\.gov/);
    assert.doesNotMatch(s, /arcgisonline/);
  });
  for (const f of ['src/crm/components/farm/FarmMap.tsx', 'src/crm/components/farm/BoundaryEditorMap.tsx', 'src/crm/components/farm/BoundaryImport.tsx',
    'src/crm/components/farm/FindMyFarm.tsx', 'src/crm/pages/farm/studio/StudioMap.tsx', 'src/crm/pages/CustomerDashboard.tsx',
    'src/dashboard/panels/MapViewport.tsx', 'src/engines/map-2d.js', 'src/engines/globe-maplibre.js']) {
    test(`${f.split('/').at(-1)}: follows the US imagery`, () => {
      const s = read(f);
      const maps = (s.match(/new maplibregl\.Map\(\{/g) ?? []).length;
      assert.ok(maps >= 1);
      assert.equal((s.match(/followUsImagery\(map\)/g) ?? []).length, maps, 'one call per map');
    });
  }
  test('StudioMap: the imagery opacity slider sets the US layer too', () => {
    assert.match(read('src/crm/pages/farm/studio/StudioMap.tsx'), /setImageryPaint\(map, 'imagery', 'raster-opacity', opacity\)/);
  });
  test('ParcelCutaway: imagery and credit by place', () => {
    const s = read('src/crm/components/farm/studio/ParcelCutaway.tsx');
    assert.match(s, /imageryAt\(lng, lat\)/);
    assert.match(s, /imageryCredit\(drawn\)/);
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
