// Data credits on screen and in report source lines (docs/core/privacy-draft.md, "Credits shown on screen").
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as server from '../../api/v1/farm/copernicus-notice.mjs';
import * as screen from '../../src/crm/components/farm/credit-words.ts';
import { compose as executive } from '../../api/v1/farm/report-executive-rules.mjs';
import { compose as attention } from '../../api/v1/farm/features/attention/report.mjs';
import { compose as command } from '../../api/v1/farm/features/report-command/rules.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('the Copernicus notice: the years come from the readings', () => {
  for (const [name, m] of [['server', server], ['screen', screen]]) {
    test(`${name}: one year`, () => assert.equal(m.copernicusNotice(['2026-03-01', '2026-11-30T10:00:00Z']), 'Contains modified Copernicus Sentinel data 2026.'));
    test(`${name}: several years, oldest first, each once`, () => assert.equal(m.copernicusNotice(['2026-01-02', '2024-06-01', new Date(Date.UTC(2025, 0, 1)), '2026-02-02']), 'Contains modified Copernicus Sentinel data 2024, 2025, 2026.'));
    test(`${name}: the year is UTC`, () => assert.deepEqual(m.sentinelYears(['2025-12-31T23:30:00-05:00']), [2026]));
    test(`${name}: no readable date, no notice and no invented year`, () => {
      assert.equal(m.copernicusNotice([]), null);
      assert.equal(m.copernicusNotice([null, undefined, '', 'not a date']), null);
    });
  }
  test('the server adds it to the end of a source line, or leaves the line alone', () => {
    assert.equal(server.withNotice('Crop health: Sentinel-2.', ['2025-05-01']), 'Crop health: Sentinel-2. Contains modified Copernicus Sentinel data 2025.');
    assert.equal(server.withNotice('Crop health: Sentinel-2.', [null]), 'Crop health: Sentinel-2.');
  });
});

describe('the Gallipoli credit: only where its data is shown', () => {
  const gallipoli = {
    rf2_demo: 'gallipoli', origin: 'public_reference', licence: 'CC BY 4.0', licence_url: 'https://creativecommons.org/licenses/by/4.0/',
    citation: 'Bruni, M., … (2025). … Zenodo. https://doi.org/10.5281/zenodo.15745040. Later probe file: Selicato, L., Bruni, M., Vivaldi, G. A., Vincenzo, Vurro, M., & Berardi, M. (2026). …',
  };
  test('the demo farm with its data on screen: citation, licence link, changes and the ORCID', () => {
    const c = screen.researchCredit(gallipoli, true);
    assert.equal(c.citation, gallipoli.citation);
    assert.deepEqual([c.licence, c.licenceUrl], ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/']);
    assert.match(c.changes, /rain-free/); assert.match(c.changes, /do not endorse/);
    assert.deepEqual(c.orcid, { name: 'Vincenzo', id: '0000-0001-7486-4918', url: 'https://orcid.org/0000-0001-7486-4918' });
  });
  test('nothing while none of its rows is on screen', () => assert.equal(screen.researchCredit(gallipoli, false), null));
  test('nothing on any other farm: a customer, the simulated pivot, a public reference farm of the sales demo', () => {
    for (const cc of [null, undefined, {}, { rf2_demo: 'pivot', origin: 'simulated', citation: 'x' }, { origin: 'public_reference' }, { rf2_demo: 'gallipoli' }, { rf2_demo: 'gallipoli', citation: '  ' }]) {
      assert.equal(screen.researchCredit(cc, true), null, JSON.stringify(cc));
    }
  });
  test('a licence link that is not Creative Commons is not drawn; the CC BY 4.0 page is used', () => {
    assert.equal(screen.researchCredit({ ...gallipoli, licence_url: 'javascript:alert(1)' }, true).licenceUrl, 'https://creativecommons.org/licenses/by/4.0/');
  });
  test('rows of research data are the public_reference ones', () => {
    assert.equal(screen.showsResearchData(['observed', 'public_reference']), true);
    assert.equal(screen.showsResearchData(['observed', 'simulated', null]), false);
    assert.equal(screen.showsResearchData([]), false);
  });
  const panels = ['data-quality-watch', 'farm-instruments', 'irrigation-receipt', 'response-iq', 'water-iq', 'electrical-iq', 'ground-iq', 'thermal-iq', 'sensor-disagreement', 'review-drafts'];
  for (const p of panels) {
    test(`${p} draws the credit when it shows research rows`, () => assert.match(read(`src/crm/features/${p}/index.tsx`), /<ResearchDataCredit farmId=\{farmId\} shown=\{showsResearchData\(/));
  }
});

describe('OpenStreetMap and the satellite imagery', () => {
  test('an outline from OpenStreetMap: the browser fallback or the gateway land-use suggestion', () => {
    assert.equal(screen.fromOpenStreetMap({ source: 'osm' }), true);
    assert.equal(screen.fromOpenStreetMap({ source: 'gateway', osm: true }), true);
    assert.equal(screen.fromOpenStreetMap({ source: 'gateway', osm: false }), false);
    assert.equal(screen.fromOpenStreetMap(null), false);
  });
  test('the gateway marks its OpenStreetMap suggestion', () => assert.match(read('src/crm/lib/gateway-parcel.ts'), /osm: gwSource === 'osm_landuse'/));
  test('Find my farm credits OpenStreetMap with a link to its copyright page', () => {
    assert.equal(screen.OSM_COPYRIGHT_URL, 'https://www.openstreetmap.org/copyright');
    assert.match(read('src/crm/components/farm/FindMyFarm.tsx'), /fromOpenStreetMap\(found\) && <OpenStreetMapCredit/);
  });
  test('the staff 2D map credits OpenStreetMap while its Pipe Network layer draws OSM roads', () => {
    assert.equal(screen.OSM_ATTRIBUTION, '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>');
    const m = read('src/engines/map-2d.js');
    assert.match(m, /attribution: OSM_ATTRIBUTION/);
    assert.match(m, /osmRoadsDrawn = showPipes && pipeSource === osmPipesFC && osmPipesFC\.features\.length > 0/);
    assert.match(m, /'visibility', osmRoadsDrawn \? 'visible' : 'none'/);
  });
  test('the staff 2D map shows the whole terrain credit, wrapped and kept short', () => {
    const m = read('src/engines/map-2d.js');
    assert.match(m, /attribution: `<span class="rwr-terrain-credit">\$\{TERRAIN_CREDIT\}<\/span>`/);
    assert.match(m, /\.rwr-terrain-credit\{display:block;max-width:720px;[^}]*max-height:4\.2em;overflow-y:auto/);
  });
  test('the twin illustration carries the imagery credit, chosen by place like the farm map', () => {
    assert.match(read('src/crm/components/farm/FarmMap.tsx'), /imageryRasterSource\(\)/);
    assert.match(read('src/crm/components/farm/FarmMap.tsx'), /followUsImagery\(map\)/);
    assert.match(read('src/crm/components/farm/studio/ParcelCutaway.tsx'), /imageryCredit\(drawn\) : imageryAt\(center\[0\], center\[1\]\)\.credit\}/);
  });
  for (const f of ['src/crm/components/farm/CropHealthPanel.tsx', 'src/crm/features/field-watch/index.tsx', 'src/crm/features/livestock/PasturePanel.tsx', 'src/crm/features/stewardship/GreenCoverPanel.tsx']) {
    test(`${f.split('/').at(-2)}/${f.split('/').at(-1)} prints the Copernicus notice`, () => assert.match(read(f), /<CopernicusCredit dates=\{/));
  }
});

describe('report source lines carry the notice, so shared and printed reports do', () => {
  const tail = (y) => `Contains modified Copernicus Sentinel data ${y}.`;
  test('executive: the years of the passes in the period', () => {
    const at = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString();
    const b = executive({ farm: { name: 'Home', account: 'A', crops: ['corn'], acres: 10 }, alerts: [], peers: [], has: { 'crop-health': true },
      zones: [{ name: 'North', acres: 10, readings: [{ date: at(2025, 11, 20), value: 0.6 }, { date: at(2026, 0, 10), value: 0.62 }] }],
      start: at(2025, 11, 15), end: at(2026, 0, 14) });
    const line = b.sources.find((s) => /^Crop health/.test(s));
    assert.ok(line.endsWith(tail('2025, 2026')), line);
  });
  test('attention: the years of each field\'s newest reading', () => {
    const field = (name, date) => ({ name, acres: 10, level: 'steady', reasons: [], drop: null, alerts: 0, latest: date ? { date, value: 0.6 } : null });
    const b = attention({ asOf: '2026-12-20T00:00:00Z', account: 'A', capped: false, limit: 500,
      farms: [{ name: 'Home', cropOn: true, wide: [], warnings: 0, fields: [field('A', '2026-12-01'), field('B', '2025-12-28'), field('C', null)] }] });
    const line = b.sources.find((s) => /^Crop health/.test(s));
    assert.ok(line.endsWith(tail('2025, 2026')), line);
  });
  test('command: the years of each farm\'s newest reading', () => {
    const now = Date.parse('2026-12-19T13:30:00Z');
    const farm = (id, newest) => ({ id, name: id, tz: 'America/Chicago', forecastTz: null, zones: 1, newest, cropOn: true, alertsOn: true, weatherOn: true, forecast: 'fresh' });
    const b = command({ account: 'A', capped: false, limit: 500, farms: [farm('f1', '2026-12-16T00:00:00Z'), farm('f2', null)], alerts: [], scans: [] }, { now });
    const line = b.sources.find((s) => /^Satellite readings/.test(s));
    assert.ok(line.endsWith(tail('2026')), line);
  });
});
