// A cut-short list whose items hold a form keeps the item being edited when "Show fewer" is
// pressed (ZoneListLimit.tsx `editing`). Found missing on "When to alert" (ZoneRules.tsx) in
// the browser check of 2026-12-26: a half-made rule change past the first ten was thrown away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../src/crm/', import.meta.url));
const walk = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(n) ? [p] : [];
});

const lists = walk(root)
  .filter((p) => !p.endsWith('ZoneListLimit.tsx'))
  .map((p) => ({ p, src: readFileSync(p, 'utf8') }))
  .filter(({ src }) => /\buse(Zone|List)Limit\(/.test(src));

test('there are cut-short lists to check', () => {
  assert.ok(lists.length >= 10, `found ${lists.length}`);
});

test('every cut-short list with a form in its items keeps the item being edited', () => {
  const missing = lists
    .filter(({ src }) => /<form\b/.test(src))
    .filter(({ src }) => !(/useEditing\(\)/.test(src) && /useMarkEditing\(/.test(src) && /\{\s*key:[\s\S]{0,120}?\bediting\s*\}\s*\)/.test(src)))
    .map(({ p }) => relative(root, p));
  assert.deepEqual(missing, []);
});
