// Map tile hosts we may not use (docs/core/map-tile-terms.md, 2026-12-29): CARTO now needs an API
// key (keyless tiles come back as an "API KEY REQUIRED" picture) and we have none; the
// OpenStreetMap tile server allows only https://tile.openstreetmap.org/{z}/{x}/{y}.png, never the
// old a/b/c names. Street maps come from OpenFreeMap (street-styles.ts).
// Label glyphs: OpenFreeMap's fonts (street-styles.ts MAP_GLYPHS), never the MapLibre demo server
// (demotiles.maplibre.org, not meant for production) or fonts.openmaptiles.org.
// Only the two docs that record the history may name them.
// Road directions (OSRM) and road lines (Overpass): the pages ask our API
// (api/v1/lib/osm-services.mjs), never the public servers, whose policies forbid commercial use.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const REPO = join(APP, '..');
const SELF = fileURLToPath(import.meta.url);

const FORBIDDEN = [
  ['CARTO tile host', /cartocdn/i],
  ['CARTO basemap address', /carto\.com\/(gl|basemaps?|[a-z_]*_all)|basemaps\.carto|cartodb-basemaps/i],
  ['old CARTO fastly host', /global\.ssl\.fastly\.net/i],
  ['OSM tile server a/b/c name', /(^|[^\w.-])(?:[abc]|\{s\}|\{[abc,]+\}|\*)\.tile\.openstreetmap\.org/i],
  ['MapLibre demo glyph server', /https?:\/\/demotiles\.maplibre\.org/i],
  ['OpenMapTiles font server', /https?:\/\/fonts\.openmaptiles\.org/i],
];
/** Public servers the browser must not call: only the API (osm-services.mjs) may name them. */
const NOT_FROM_PAGES = [
  ['public OSRM demo router', /https?:\/\/(?:router\.project-osrm\.org|routing\.openstreetmap\.de)/i],
  ['public Overpass API', /https?:\/\/overpass-api\.de/i],
];
const TEXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.html', '.css', '.json', '.md', '.sql', '.yml', '.yaml', '.txt', '.svg']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.vite', 'coverage']);
/** The docs that describe what was used before (relative to the repo root). */
const HISTORY = new Set(['docs/core/map-tile-terms.md', 'docs/core/data-credits.md']);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) yield* walk(p);
    else if (TEXT.has(extname(name).toLowerCase()) && st.size < 8_000_000) yield p;
  }
}

function hits(root, patterns = FORBIDDEN) {
  const out = [];
  const files = statSync(root).isDirectory() ? walk(root) : [root];
  for (const f of files) {
    if (f === SELF) continue;
    const rel = relative(REPO, f).replace(/\\/g, '/');
    if (HISTORY.has(rel)) continue;
    const text = readFileSync(f, 'utf8');
    for (const [what, re] of patterns) if (re.test(text)) out.push(`${rel}: ${what}`);
  }
  return out;
}
/** What the browser loads: the source, public files and the pages. */
const pageRoots = () => [join(APP, 'src'), join(APP, 'public'), ...readdirSync(APP).filter((n) => n.endsWith('.html')).map((n) => join(APP, n))];

describe('no CARTO, OSM a/b/c tile hosts or demo glyph servers', () => {
  test('app (source, pages, public, API, scripts, tests)', () => {
    assert.deepEqual(hits(APP), []);
  });
  test('docs, except the two that record the history', () => {
    assert.deepEqual(hits(join(REPO, 'docs')), []);
  });
  test('the patterns catch what they are meant to, and not the allowed address', () => {
    const bad = [
      'https://a.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png',
      'https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json',
      'https://cartodb-basemaps-a.global.ssl.fastly.net/dark_all/{z}/{x}/{y}.png',
      "'https://b.tile.openstreetmap.org/{z}/{x}/{y}.png'",
      'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      'img-src https://*.tile.openstreetmap.org',
      "glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf'",
      "glyphs: 'https://fonts.openmaptiles.org/{fontstack}/{range}.pbf'",
      'font-src https://fonts.openmaptiles.org',
    ];
    for (const s of bad) assert.ok(FORBIDDEN.some(([, re]) => re.test(s)), s);
    const good = [
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      'https://tiles.openfreemap.org/styles/positron',
      'https://www.openstreetmap.org/copyright',
      'https://nominatim.openstreetmap.org',
      'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      'not demotiles.maplibre.org or fonts.openmaptiles.org (a note in words)',
    ];
    for (const s of good) assert.ok(!FORBIDDEN.some(([, re]) => re.test(s)), s);
  });
  test('our own map styles use the OpenFreeMap glyphs, and a font OpenFreeMap serves', () => {
    const streets = readFileSync(join(APP, 'src/crm/components/farm/street-styles.ts'), 'utf8');
    assert.match(streets, /MAP_GLYPHS = `\$\{OPENFREEMAP_HOST\}\/fonts\/\{fontstack\}\/\{range\}\.pbf`/);
    // OpenFreeMap serves single fonts only (checked 2026-12-29): a two-font list answers 404.
    assert.match(streets, /LABEL_FONT = \['Noto Sans Regular'\]/);
    for (const rel of ['src/crm/components/farm/FarmMap.tsx', 'src/crm/pages/farm/studio/StudioMap.tsx']) {
      const text = readFileSync(join(APP, rel), 'utf8');
      assert.match(text, /glyphs: MAP_GLYPHS/, rel);
      // Every symbol layer names the font (MapLibre's default stack is not on OpenFreeMap).
      const symbols = text.match(/type: 'symbol'[^\n]*/g) ?? [];
      for (const line of symbols) assert.match(line, /'text-font': LABEL_FONT/, `${rel}: ${line.slice(0, 80)}`);
    }
  });
  test('the history docs exist (so the allow-list is not stale)', () => {
    for (const rel of HISTORY) assert.ok(statSync(join(REPO, rel)).isFile(), rel);
  });
});

describe('the pages never call the public OSRM or Overpass servers', () => {
  test('source, public files and pages', () => {
    assert.deepEqual(pageRoots().flatMap((r) => hits(r, NOT_FROM_PAGES)), []);
  });
  test('the patterns catch what they are meant to', () => {
    for (const s of ['https://router.project-osrm.org/route/v1/driving/1,2;3,4', 'https://overpass-api.de/api/interpreter?data=x', 'https://routing.openstreetmap.de/routed-car/']) {
      assert.ok(NOT_FROM_PAGES.some(([, re]) => re.test(s)), s);
    }
    assert.ok(!NOT_FROM_PAGES.some(([, re]) => re.test('/api/v1/field/route?from=1,2&to=3,4')));
  });
});

// maplibre-gl.css gives the map element `position: relative`, which beats Tailwind's `absolute`
// class: a map container sized with "absolute inset-0" collapses to its min-height (the field
// maps were 240 px tall on a phone, 2026-12-29). Size it with an inline style instead.
describe('MapLibre containers are positioned inline, not with a class', () => {
  test('no map element combines its ref with an "absolute" class', () => {
    const out = [];
    for (const f of walk(join(APP, 'src'))) {
      if (!/\.(tsx|jsx)$/.test(f)) continue;
      const text = readFileSync(f, 'utf8');
      if (!/from 'maplibre-gl'/.test(text)) continue;
      for (const m of text.matchAll(/<div ref=\{(?:containerRef|mapContainer|mapEl|elRef)\}[^>]*className="[^"]*\babsolute\b[^"]*"/g)) {
        out.push(`${relative(REPO, f).replace(/\\/g, '/')}: ${m[0].slice(0, 80)}`);
      }
    }
    assert.deepEqual(out, []);
  });
});
