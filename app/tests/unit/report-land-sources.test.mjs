// The land report from the maps' own answers: the real source readers, pointed at
// stand-ins, feeding the report. No database and no network beyond this machine.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeUsda } from '../fixtures/report-land-usda.mjs';
import * as sources from '../../api/v1/farm/land/sources.mjs';
import { checkOutline, compose } from '../../api/v1/farm/features/report-land/rules.mjs';

const MODE = join(tmpdir(), `report-land-unit-reader-${process.pid}`);
const ring = [[-93.503, 42.002], [-93.493, 42.002], [-93.493, 42.012], [-93.503, 42.012], [-93.503, 42.002]];
const WKT = `MULTIPOLYGON(((${ring.map((p) => p.join(' ')).join(',')})))`;
let usda;
const mode = (m) => writeFileSync(MODE, m);

// What feature.mjs does with each map, without the keeping.
async function ask() {
  const { geometry } = checkOutline({ type: 'Polygon', coordinates: [ring] });
  const at = '2026-12-18T15:00:00.000Z'; const parts = {};
  for (const [part, go] of [['soil', () => sources.soil(WKT)], ['crops', () => sources.crops(geometry)], ['terrain', () => sources.terrain(geometry)]]) {
    try { parts[part] = { ...(await go()), at }; } catch { parts[part] = { failed: true }; }
  }
  return compose({ name: 'Miller place', acres: 226.9, near: { lat: 42.01, lon: -93.5 }, shape: geometry, parts });
}

before(async () => {
  usda = await startFakeUsda(0);
  Object.assign(process.env, { SOIL_DATA_URL: `http://127.0.0.1:${usda.port}/soil`, CROP_MAP_URL: `http://127.0.0.1:${usda.port}/crops`, PYTHON_BIN: process.execPath,
    LAND_READER_SCRIPT: fileURLToPath(new URL('../fixtures/fake-land-reader.mjs', import.meta.url)), FAKE_LAND_MODE_FILE: MODE });
});
after(async () => { await usda.close(); rmSync(MODE, { force: true }); });
beforeEach(() => { usda.reset(); mode('ok'); });

test('what the three maps answer becomes the report, as they said it', async () => {
  const b = await ask();
  assert.deepEqual(b.soil.soils.map((s) => [s.name, s.share, s.drainage, s.flooding, s.clay_pct]), [['Clarion loam', 0.65, 'Well drained', null, 21], ['Coland clay loam', 0.3, 'Poorly drained', 'Occasional', null]]);
  assert.deepEqual(b.soil.drainage, [{ name: 'Well drained', share: 0.65 }, { name: 'Poorly drained', share: 0.3 }]);
  assert.deepEqual([b.crops.years.length, b.crops.years[0]], [10, { year: 2025, cover: [{ name: 'Soybeans', share: 0.9 }, { name: 'Grass or pasture', share: 0.1 }] }]);
  assert.deepEqual(b.terrain, { low_ft: 984, high_ft: 1017, slope_mean_pct: 3.1, slopes: [['Nearly level, under 2%', 0.4], ['Gentle, 2 to 5%', 0.4], ['Rolling, 5 to 9%', 0.2], ['Steep, 9 to 14%', 0], ['Very steep, over 14%', 0]].map(([label, share]) => ({ label, share })) });
  assert.deepEqual(b.missing, ['Soil: the survey covers 95% of this outline. The rest is not mapped.']);
  assert.deepEqual(b.highlights, ['Main soil: Clarion loam, 65% of the outline.', 'Most common drainage class: well drained, 65% of the outline.',
    '2025, the newest year mapped: Soybeans 90%, Grass or pasture 10%.', 'Average slope 3.1%, from 984 to 1,017 ft above sea level.']);
  assert.equal(b.sources.length, 3);
});

test('only the outline is sent, under the name ReportFarm', async () => {
  await ask();
  const sent = usda.bodies.join('\n');
  assert.ok(sent.includes(WKT), 'the soil survey gets the outline');
  assert.ok(!sent.includes('Miller'), 'never the name of the land');
  assert.deepEqual([...usda.agents], ['ReportFarm']);
  assert.equal(usda.calls.length, 14, 'soil 3, crop years 1 + 10');
});

test('a map that is down, does not cover the place, or finds the outline too small is left out and named', async () => {
  usda.soilDown = true; mode('nomap'); for (const y of usda.years) usda.counts[y] = { 1: 9 };
  usda.counts[2025] = undefined;   // one year is big enough
  const b = await ask();
  assert.deepEqual([b.soil, b.terrain, b.crops.years.map((y) => y.year)], [null, null, [2025]]);
  assert.deepEqual(b.missing, ['No soil and drainage: the USDA soil survey could not be reached when this report was made.', 'No slope and height: the USGS elevation map does not cover this place.',
    'Crop history: 1 of the last 10 mapped years could be read for this outline.']);
  assert.equal(b.charged, false, 'the soil survey could not be reached: not charged');
  assert.match(b.highlights.at(-1), /^Not charged: soil and drainage could not be reached/);
});

test('when no map has anything, or none can be reached, there is no report', async () => {
  usda.empty = true; mode('nomap');
  assert.equal(await ask(), null);
  usda.empty = false; usda.soilDown = true; usda.cropsDown = true; mode('fail');
  assert.equal(await ask(), null);
});
