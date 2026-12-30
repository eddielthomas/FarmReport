// Provider terms checked against their own pages (docs/core/data-credits.md).
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as words from '../../src/crm/components/farm/credit-words.ts';
import { politeFetcher } from '../../src/crm/lib/nominatim-polite.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('USGS The National Map imagery (US farms): the service\'s credit and USGS\'s acknowledgement', () => {
  test('the source is the service\'s own credit text, without the refresh date', () => {
    assert.equal(words.US_IMAGERY_SOURCE, 'USDA, USGS The National Map: Orthoimagery');
  });
  test('the acknowledgement is the one USGS\'s terms FAQ requests, word for word', () => {
    assert.equal(words.US_IMAGERY_ACK, 'Map services and data available from U.S. Geological Survey, National Geospatial Program');
    assert.equal(words.US_IMAGERY_CREDIT, 'USDA, USGS The National Map: Orthoimagery. Map services and data available from U.S. Geological Survey, National Geospatial Program');
  });
  test('map attribution: the short form, The National Map linked (owner decision 2026-12-28)', () => {
    assert.equal(words.US_IMAGERY_SHORT, 'USDA, USGS The National Map');
    assert.equal(words.US_IMAGERY_ATTRIBUTION.replace(/<[^>]+>/g, ''), words.US_IMAGERY_SHORT);
    assert.ok(words.US_IMAGERY_CREDIT.startsWith(words.US_IMAGERY_SHORT));
    assert.ok(!words.US_IMAGERY_ATTRIBUTION.includes('Geospatial Program'), 'the full acknowledgement stays out of the map control');
    assert.match(words.US_IMAGERY_ATTRIBUTION, /<a href="https:\/\/www\.usgs\.gov\/programs\/national-geospatial-program\/national-map" target="_blank" rel="noreferrer">USGS The National Map<\/a>/);
  });
  test('the full acknowledgement stays in the twin caption and in the credits doc', () => {
    assert.ok(words.US_IMAGERY_CREDIT.includes(words.US_IMAGERY_ACK));
    const doc = readFileSync(new URL('../../../docs/core/data-credits.md', import.meta.url), 'utf8');
    assert.ok(doc.includes(`"${words.US_IMAGERY_SHORT}"`), 'doc names the short form');
    assert.ok(doc.includes(`${words.US_IMAGERY_ACK}.`), 'doc keeps the full acknowledgement');
    assert.match(doc, /only requests the acknowledgement/);
  });
  test('the two imagery credits never contain each other (MapLibre drops a credit that is part of another)', () => {
    assert.ok(!words.IMAGERY_ATTRIBUTION.includes(words.US_IMAGERY_ATTRIBUTION));
    assert.ok(!words.US_IMAGERY_ATTRIBUTION.includes(words.IMAGERY_ATTRIBUTION));
  });
});

describe('EOxCloudless 2016 imagery: the layer\'s own credit and its CC BY 4.0 licence', () => {
  test('the source line is the layer\'s attribution in EOX\'s capabilities, word for word', () => {
    assert.equal(words.IMAGERY_SOURCE, 'EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)');
  });
  test('plain text credit adds the licence', () => {
    assert.equal(words.IMAGERY_CREDIT, 'EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016), CC BY 4.0');
  });
  test('map attribution: the same words, the site and the licence linked', () => {
    assert.equal(words.IMAGERY_ATTRIBUTION.replace(/<[^>]+>/g, ''), words.IMAGERY_CREDIT);
    assert.match(words.IMAGERY_ATTRIBUTION, /<a href="https:\/\/cloudless\.eox\.at" target="_blank" rel="noreferrer">/);
    assert.match(words.IMAGERY_ATTRIBUTION, /<a href="https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/" target="_blank" rel="noreferrer">CC BY 4\.0<\/a>/);
  });
  const maps = ['src/crm/components/farm/FarmMap.tsx', 'src/crm/components/farm/BoundaryEditorMap.tsx', 'src/crm/components/farm/BoundaryImport.tsx',
    'src/crm/components/farm/FindMyFarm.tsx', 'src/crm/pages/farm/studio/StudioMap.tsx'];
  for (const f of maps) {
    test(`${f.split('/').at(-1)}: imagery from basemap.ts (credit included), not collapsed on wide maps, no old Maxar line`, () => {
      const s = read(f);
      assert.match(s, /imageryRasterSource\(\)/);
      assert.doesNotMatch(s, /compact: true/);
      assert.doesNotMatch(s, /Maxar/);
    });
  }
});

describe('OpenStreetMap: credit wording', () => {
  test('the accepted short form, linked to the copyright page (which names the ODbL)', () => {
    assert.equal(words.OSM_CREDIT, '© OpenStreetMap contributors');
    assert.equal(words.OSM_COPYRIGHT_URL, 'https://www.openstreetmap.org/copyright');
  });
});

describe('Nominatim usage policy: one request a second, answers cached', () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms) => { t += ms; }, waits: [] };
  };
  test('requests are spaced at least one second apart', async () => {
    const c = clock(); const at = [];
    const get = politeFetcher(async (u) => { at.push([u, c.now()]); return u; }, { now: c.now, sleep: c.sleep });
    await Promise.all([get('a'), get('b'), get('c')]);
    assert.deepEqual(at.map(([, t]) => t), [0, 1000, 2000]);
  });
  test('the same lookup is answered from the cache, not sent again', async () => {
    const c = clock(); let sent = 0;
    const get = politeFetcher(async (u) => { sent++; return { u }; }, { now: c.now, sleep: c.sleep });
    const a = await get('x'); const b = await get('x');
    assert.equal(sent, 1); assert.equal(a, b);
  });
  test('a failed answer is not kept, so a retry is sent', async () => {
    const c = clock(); let sent = 0;
    const get = politeFetcher(async () => { sent++; return { ok: sent > 1 }; }, { now: c.now, sleep: c.sleep, keep: (r) => r.ok });
    assert.equal((await get('x')).ok, false);
    assert.equal((await get('x')).ok, true);
    assert.equal(sent, 2);
  });
  test('a thrown error is not kept and does not block the next request', async () => {
    const c = clock(); let sent = 0;
    const get = politeFetcher(async () => { sent++; if (sent === 1) throw new Error('offline'); return 'ok'; }, { now: c.now, sleep: c.sleep });
    await assert.rejects(get('x'));
    assert.equal(await get('x'), 'ok');
  });
  test('the cache is bounded, oldest out first', async () => {
    const c = clock(); let sent = 0;
    const get = politeFetcher(async (u) => { sent++; return u; }, { now: c.now, sleep: c.sleep, max: 2 });
    await get('a'); await get('b'); await get('c'); await get('a');
    assert.equal(sent, 4);
  });
  test('Find my farm sends its Nominatim lookups through the polite fetcher', () => {
    const s = read('src/crm/lib/gateway-parcel.ts');
    assert.match(s, /politeFetcher\(/);
    assert.doesNotMatch(s, /fetch\(`\$\{NOMINATIM\}/);
  });
  test('the browser never calls a Nominatim server: lookups go through our own API', () => {
    const s = read('src/crm/lib/gateway-parcel.ts');
    assert.doesNotMatch(s, /nominatim\.openstreetmap\.org/);
    assert.match(s, /'\/farm\/geo\/search'/);
    assert.match(s, /'\/farm\/geo\/reverse'/);
    assert.match(s, /apiGet</);
  });
});
