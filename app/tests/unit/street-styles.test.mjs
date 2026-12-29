// Street maps from OpenFreeMap (docs/core/map-tile-terms.md): the style addresses, and the street
// layers copied in under the satellite imagery on the dashboard 2D map and globe.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import * as street from '../../src/crm/components/farm/street-styles.ts';
import * as words from '../../src/crm/components/farm/credit-words.ts';

describe('street-styles.ts: OpenFreeMap, in one place', () => {
  test('the four styles, on the one host', () => {
    assert.deepEqual(street.STREET_STYLES, {
      positron: 'https://tiles.openfreemap.org/styles/positron',
      dark: 'https://tiles.openfreemap.org/styles/dark',
      liberty: 'https://tiles.openfreemap.org/styles/liberty',
      bright: 'https://tiles.openfreemap.org/styles/bright',
    });
  });
  test('the credit, word for word from OpenFreeMap', () => {
    assert.equal(words.OPENFREEMAP_CREDIT, 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap');
    assert.equal(street.OPENFREEMAP_CREDIT, words.OPENFREEMAP_CREDIT);
  });
});

// A cut-down OpenFreeMap style, shaped like the real one.
const STYLE = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sprite: 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm',
  sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' }, ne2_shaded: { type: 'raster', tiles: ['x'] } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#eee' } },
    { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water' },
    { id: 'poi', type: 'symbol', source: 'openmaptiles', layout: { visibility: 'none', 'text-field': '{name}' } },
  ],
};

describe('prefixStreetStyle', () => {
  test('renames layers and sources, starts every layer hidden, remembers its own visibility', () => {
    const p = street.prefixStreetStyle(STYLE);
    assert.deepEqual(Object.keys(p.sources), ['street-openmaptiles', 'street-ne2_shaded']);
    assert.deepEqual(p.layers.map((l) => l.id), ['street-background', 'street-water', 'street-poi']);
    assert.equal(p.layers[1].source, 'street-openmaptiles');
    assert.equal(p.layers[0].source, undefined, 'a background layer has no source');
    assert.ok(p.layers.every((l) => l.layout.visibility === 'none'));
    assert.deepEqual(p.visibility, { 'street-background': 'visible', 'street-water': 'visible', 'street-poi': 'none' });
    assert.equal(p.layers[2].layout['text-field'], '{name}', 'the rest of the layout is kept');
    assert.equal(p.glyphs, STYLE.glyphs);
    assert.equal(STYLE.layers[2].id, 'poi', 'the fetched style is not changed');
  });
});

function fakeMap(ids = ['bg', 'satellite']) {
  const layers = ids.map((id) => ({ id, layout: {} }));
  const sources = {};
  const calls = [];
  return {
    layers, sources, calls,
    getLayer: (id) => layers.find((l) => l.id === id),
    getSource: (id) => sources[id],
    addSource: (id, s) => { sources[id] = s; },
    addLayer: (l, before) => { const i = layers.findIndex((x) => x.id === before); layers.splice(i < 0 ? layers.length : i, 0, { ...l, layout: { ...l.layout } }); },
    setLayoutProperty: (id, p, v) => { layers.find((l) => l.id === id).layout[p] = v; },
    getStyle: () => ({ layers }),
    setGlyphs: (u) => calls.push(['glyphs', u]),
    setSprite: (u) => calls.push(['sprite', u]),
  };
}

describe('addStreetLayers / setStreetLayersVisible', () => {
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async (url) => { fetched++; assert.equal(url, street.STREET_STYLES.positron); return { ok: true, json: async () => structuredClone(STYLE) }; };

  test('puts the street layers directly under the satellite layer, hidden by default', async () => {
    const m = fakeMap();
    assert.equal(await street.addStreetLayers(m, { beforeId: 'satellite' }), true);
    assert.deepEqual(m.layers.map((l) => l.id), ['bg', 'street-background', 'street-water', 'street-poi', 'satellite']);
    assert.ok(m.layers.filter((l) => l.id.startsWith('street-')).every((l) => l.layout.visibility === 'none'));
    assert.ok(m.sources['street-openmaptiles']);
    assert.deepEqual(m.calls, [['glyphs', STYLE.glyphs], ['sprite', STYLE.sprite]]);
  });
  test('showing them restores each layer\'s own visibility; hiding hides all', async () => {
    const m = fakeMap();
    await street.addStreetLayers(m, { beforeId: 'satellite' });
    street.setStreetLayersVisible(m, true);
    assert.equal(m.getLayer('street-water').layout.visibility, 'visible');
    assert.equal(m.getLayer('street-poi').layout.visibility, 'none', 'hidden in the style itself');
    street.setStreetLayersVisible(m, false);
    assert.equal(m.getLayer('street-water').layout.visibility, 'none');
  });
  test('a toggle made before the style arrives wins', async () => {
    const m = fakeMap();
    street.setStreetLayersVisible(m, true);
    await street.addStreetLayers(m, { beforeId: 'satellite' });
    assert.equal(m.getLayer('street-water').layout.visibility, 'visible');
  });
  test('again after a setStyle wiped them: added back once, nothing doubled', async () => {
    const m = fakeMap();
    await street.addStreetLayers(m, { beforeId: 'satellite' });
    await street.addStreetLayers(m, { beforeId: 'satellite' });
    assert.equal(m.layers.filter((l) => l.id === 'street-water').length, 1);
  });
  test('skips quietly when the satellite layer is gone (the screen moved to another style)', async () => {
    const m = fakeMap(['background', 'water']);
    assert.equal(await street.addStreetLayers(m, { beforeId: 'satellite' }), false);
    assert.equal(m.layers.length, 2);
  });
  test('the style is fetched once for the page', () => {
    assert.equal(fetched, 1);
    globalThis.fetch = realFetch;
  });
});
