// card-gate (docs/core/card-gate.md): every piece of farm code that calls a service outside
// Report.Farm is listed here with the capabilities that guard it, and each of those is marked
// calls_outside in a migration, so a trial with no checked card cannot use it. A new file that
// calls out fails this test until someone decides which capability guards it and marks it:
// the gate fails closed for new code instead of open. Reads files only; nothing connects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('../..', import.meta.url));
const FARM = join(APP, 'api', 'v1', 'farm');
const SQL = join(APP, 'api', 'v1', 'db', 'sql');

// What counts as calling out: fetch, a raw http(s) request, or starting a reader program (the
// Python readers fetch satellite images and elevation). Comments are not looked at.
const CALLS_OUT = /\bfetch\s*\(|=\s*fetch\b|\bhttps?\.request\s*\(|from\s+'node:https?'|\bspawn\s*\(|\bexecFile\s*\(/;

// file (relative to api/v1/farm) -> the capabilities whose access() check runs before it is used.
const GUARDED = {
  'features/assistant/claude.mjs': ['assistant'],                         // Anthropic
  'features/eox-tiles/upstream.mjs': ['eox-tile-cache'],                  // EOX satellite tiles (switch checked in its feature.mjs)
  'features/regional-outlook/sources.mjs': ['scan.regional'],             // Drought Monitor, NOAA
  'features/scan-forecast/adapter.mjs': ['scan.forecast'],               // the AlphaGeo gateway (forecasts)
  'features/season-weather/power.mjs': ['weather-alerts'],                // NASA POWER
  'features/structures/sources.mjs': ['scan.structures'],                 // USGS, NOAA (buildings are our own copy)
  'features/water-map/sources.mjs': ['water-map'],                        // FEMA, USGS, USDA
  'features/webhooks/send.mjs': ['webhooks'],                             // the customer's own addresses
  'gateway.mjs': ['auto-trace', 'gateway-scan'],                          // the AlphaGeo gateway relay
  'geocoder.mjs': ['auto-trace'],                                         // our own Nominatim (Find my farm)
  'land/sources.mjs': ['land-profile', 'report.land'],                    // USDA SDA and CDL, USGS elevation
  'scans/adapters.mjs': ['scan.optical', 'land-profile', 'report.land'],  // the Python readers
  'weather/nws.mjs': ['weather-alerts'],                                  // National Weather Service
};
// Calls out, but no customer can reach it: each with the reason, checked by the test below.
const UNREACHABLE = {
  'meridian.mjs': 'imported by nothing',
};

async function* files(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (e.name.endsWith('.mjs')) yield p;
  }
}
// Whole comment lines only (// and the * lines of a block): stripping more risks eating code.
const code = (text) => text.split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n');
const rel = (p) => relative(FARM, p).split(sep).join('/');

async function callers() {
  const out = [];
  for await (const p of files(FARM)) if (CALLS_OUT.test(code(await readFile(p, 'utf8')))) out.push(rel(p));
  return out.sort();
}

// Every id a migration marks: UPDATE platform.capability SET calls_outside = true WHERE id IN (...).
async function marked() {
  const ids = new Set();
  for (const f of (await readdir(SQL)).filter((n) => n.endsWith('.sql'))) {
    const sql = await readFile(join(SQL, f), 'utf8');
    for (const m of sql.matchAll(/SET\s+calls_outside\s*=\s*true\s+WHERE\s+id\s+IN\s*\(([^)]*)\)/gi)) {
      for (const id of m[1].matchAll(/'([^']+)'/g)) ids.add(id[1]);
    }
  }
  return ids;
}

test('every farm file that calls an outside service is listed with the capabilities that guard it', async () => {
  const found = await callers();
  const unlisted = found.filter((f) => !(f in GUARDED) && !(f in UNREACHABLE));
  assert.deepEqual(unlisted, [], `new code calls an outside service: add it to GUARDED with its capability, and mark that capability calls_outside in its migration (docs/core/card-gate.md)`);
  const gone = Object.keys({ ...GUARDED, ...UNREACHABLE }).filter((f) => !found.includes(f));
  assert.deepEqual(gone, [], 'listed here but no longer calls out (or moved): update the list');
});

test('each guarding capability is marked calls_outside by a migration', async () => {
  const ids = await marked();
  assert.ok(ids.size > 0, 'found the migration that marks them');
  const missing = [...new Set(Object.values(GUARDED).flat())].filter((id) => !ids.has(id));
  assert.deepEqual(missing, [], 'a capability guards outside calls but is not marked calls_outside');
});

test('code listed as unreachable really is imported by nothing', async () => {
  for (const f of Object.keys(UNREACHABLE)) {
    const name = f.split('/').pop();
    const users = [];
    for await (const p of files(join(APP, 'api'))) {
      if (rel(p) === f) continue;
      if (new RegExp(`from\\s+'[^']*/${name.replace('.', '\\.')}'|import\\(\\s*'[^']*/${name.replace('.', '\\.')}'`).test(await readFile(p, 'utf8'))) users.push(relative(APP, p));
    }
    assert.deepEqual(users, [], `${f} is used now: guard it and move it to GUARDED`);
  }
});
