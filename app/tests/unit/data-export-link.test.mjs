// Whether the "Your data" top-bar link shows (src/crm/features/data-export/index.tsx,
// owner decision 2026-12-26 "Hide when nothing to show"): owners and staff always; anyone
// else only when they have at least one satellite build of their own to download.
// The rule sits in a screen file Node cannot load; its marked pure part is cut out and loaded.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const src = readFileSync(new URL('../../src/crm/features/data-export/index.tsx', import.meta.url), 'utf8');
const m = /\/\/ --- pure:[^\n]*\n([\s\S]*?)\/\/ --- end pure ---/.exec(src);
assert.ok(m, 'index.tsx has no marked pure part');
assert.doesNotMatch(m[1], /^\s*import\s/m);
const { showYourDataLink: show } = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(m[1])).toString('base64')}`);

describe('the "Your data" link', () => {
  test('owners and staff always see it, whatever the count', () => {
    for (const x of [{}, { total: 0 }, { failed: true }, { total: 3 }]) assert.equal(show({ owner: true, ...x }), true, JSON.stringify(x));
  });
  test('anyone else: shown with one build or more', () => {
    assert.equal(show({ owner: false, total: 1 }), true);
    assert.equal(show({ owner: false, total: 250 }), true);
  });
  test('anyone else: hidden at 0, while the count loads, and when it fails', () => {
    assert.equal(show({ owner: false, total: 0 }), false);
    assert.equal(show({ owner: false }), false);
    assert.equal(show({ owner: false, total: null }), false);
    assert.equal(show({ owner: false, failed: true }), false);
    assert.equal(show({ owner: false, failed: true, total: 4 }), false, 'a failed refetch hides it rather than trusting an old count');
  });
});

test('the link counts again when the studio says a new build was saved: both sides use one event name', () => {
  const jobs = readFileSync(new URL('../../src/crm/lib/scan-jobs.ts', import.meta.url), 'utf8');
  const name = /export const BUILD_SAVED = '([^']+)'/.exec(jobs)?.[1];
  assert.ok(name, 'scan-jobs.ts names BUILD_SAVED');
  assert.match(jobs, /dispatchEvent\(new Event\(BUILD_SAVED\)\)/);
  assert.ok(src.includes(`addEventListener('${name}'`), 'the link listens for it');
  assert.ok(src.includes(`removeEventListener('${name}'`), 'and stops listening');
});
