// The home page's pricing section against the real server (docs/core/copy-pages.md).
// marketing/pricing.js shows plans only when /api/v1/catalogue/public returns approved
// ones; otherwise the page keeps "Prices are on the way". Nothing here changes a plan.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { start, stop, raw } from './harness.mjs';

const APP = fileURLToPath(new URL('../../', import.meta.url));

before(start);
after(stop);

test('with no approved plan, the public catalogue lists none, so the page keeps its plain text', async () => {
  const r = await raw('GET', '/catalogue/public');
  assert.equal(r.status, 200, r.text);
  assert.ok(Array.isArray(r.data?.plans), 'the shape pricing.js reads: data.plans');
  assert.deepEqual(r.data.plans, []);
  const home = readFileSync(APP + 'index.html', 'utf8');
  assert.match(home, /<h2 id="pricing-title">Prices are on the way\.<\/h2>/);
  assert.match(home, /<div class="grid" id="pricing-plans" hidden><\/div>/);
});

test('the pricing script reads only the fields the catalogue gives', () => {
  const js = readFileSync(APP + 'marketing/pricing.js', 'utf8');
  assert.match(js, /fetch\('\/api\/v1\/catalogue\/public'\)/);
  for (const f of ['p.includes', 'p.name', 'p.price', 'p.audience', 'f.name']) assert.ok(js.includes(f), f);
});
