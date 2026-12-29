// Map tile hosts we may not use (docs/core/map-tile-terms.md, 2026-12-29): CARTO now needs an API
// key (keyless tiles come back as an "API KEY REQUIRED" picture) and we have none; the
// OpenStreetMap tile server allows only https://tile.openstreetmap.org/{z}/{x}/{y}.png, never the
// old a/b/c names. Street maps come from OpenFreeMap (street-styles.ts).
// Only the two docs that record the history may name them.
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

function hits(root) {
  const out = [];
  for (const f of walk(root)) {
    if (f === SELF) continue;
    const rel = relative(REPO, f).replace(/\\/g, '/');
    if (HISTORY.has(rel)) continue;
    const text = readFileSync(f, 'utf8');
    for (const [what, re] of FORBIDDEN) if (re.test(text)) out.push(`${rel}: ${what}`);
  }
  return out;
}

describe('no CARTO or OSM a/b/c tile hosts', () => {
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
    ];
    for (const s of bad) assert.ok(FORBIDDEN.some(([, re]) => re.test(s)), s);
    const good = [
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      'https://tiles.openfreemap.org/styles/positron',
      'https://www.openstreetmap.org/copyright',
      'https://nominatim.openstreetmap.org',
    ];
    for (const s of good) assert.ok(!FORBIDDEN.some(([, re]) => re.test(s)), s);
  });
  test('the history docs exist (so the allow-list is not stale)', () => {
    for (const rel of HISTORY) assert.ok(statSync(join(REPO, rel)).isFile(), rel);
  });
});
