// Twin Studio browser storage: one customer and one person per key, the old unscoped keys
// moved once and deleted, everything gone on sign-out.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  studioKey, migrateLegacy, clearStudioStorage, readList, LEGACY_KEYS, STUDIO_PREFIX, persistedUserId,
} from '../../src/crm/lib/studio-storage.ts';

// A stand-in for window.localStorage.
function memoryStore(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    dump: () => Object.fromEntries(m),
  };
}

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const U1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const U2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('the key', () => {
  test('carries the customer and the person', () => {
    assert.equal(studioKey('twins', T1, U1), `rf.studio.twins.v2:${T1}:${U1}`);
    assert.equal(studioKey('scanjobs', T1, U1), `rf.studio.scanjobs.v2:${T1}:${U1}`);
    assert.ok(studioKey('twins', T1, U1).startsWith(STUDIO_PREFIX));
  });
  test('differs for another customer, another person, another kind', () => {
    const keys = [studioKey('twins', T1, U1), studioKey('twins', T2, U1), studioKey('twins', T1, U2), studioKey('scanjobs', T1, U1)];
    assert.equal(new Set(keys).size, 4);
  });
  test('is never the old unscoped key', () => {
    for (const k of ['twins', 'scanjobs']) assert.notEqual(studioKey(k, T1, U1), LEGACY_KEYS[k]);
  });
  test('is refused when either is unknown or odd, so nothing is kept under a shared key', () => {
    for (const [t, u] of [[null, U1], [T1, null], [undefined, undefined], ['', U1], [T1, ''], [T1, 'a:b'], ['x'.repeat(101), U1], [42, U1], [T1, { id: U1 }], ['../x', U1]]) {
      assert.equal(studioKey('twins', t, u), null, JSON.stringify([t, u]));
    }
  });
  test('is refused for a kind it does not know', () => {
    assert.equal(studioKey('toString', T1, U1), null);
    assert.equal(studioKey('scenes', T1, U1), null);
  });
});

describe('moving the old data', () => {
  test('goes to the person signed in, once, and the old key is deleted', () => {
    const s = memoryStore({ [LEGACY_KEYS.twins]: '[{"id":"t1"}]', [LEGACY_KEYS.scanjobs]: '[{"id":"j1"}]' });
    assert.equal(migrateLegacy(s, 'twins', T1, U1), true);
    assert.equal(migrateLegacy(s, 'scanjobs', T1, U1), true);
    assert.equal(s.getItem(studioKey('twins', T1, U1)), '[{"id":"t1"}]');
    assert.equal(s.getItem(studioKey('scanjobs', T1, U1)), '[{"id":"j1"}]');
    assert.equal(s.getItem(LEGACY_KEYS.twins), null);
    assert.equal(s.getItem(LEGACY_KEYS.scanjobs), null);
    // The next person finds nothing to take.
    assert.equal(migrateLegacy(s, 'twins', T1, U2), false);
    assert.equal(s.getItem(studioKey('twins', T1, U2)), null);
  });
  test('running it twice changes nothing', () => {
    const s = memoryStore({ [LEGACY_KEYS.twins]: '[1]' });
    migrateLegacy(s, 'twins', T1, U1);
    const after = s.dump();
    assert.equal(migrateLegacy(s, 'twins', T1, U1), false);
    assert.deepEqual(s.dump(), after);
  });
  test('never overwrites what the person already has, and still deletes the old key', () => {
    const mine = studioKey('twins', T1, U1);
    const s = memoryStore({ [LEGACY_KEYS.twins]: '["old"]', [mine]: '["mine"]' });
    assert.equal(migrateLegacy(s, 'twins', T1, U1), false);
    assert.equal(s.getItem(mine), '["mine"]');
    assert.equal(s.getItem(LEGACY_KEYS.twins), null);
  });
  test('does nothing while nobody is known: the old data waits for a real person', () => {
    const s = memoryStore({ [LEGACY_KEYS.twins]: '[1]' });
    assert.equal(migrateLegacy(s, 'twins', null, U1), false);
    assert.equal(migrateLegacy(s, 'twins', T1, undefined), false);
    assert.deepEqual(s.dump(), { [LEGACY_KEYS.twins]: '[1]' });
  });
  test('only moves its own kind', () => {
    const s = memoryStore({ [LEGACY_KEYS.twins]: '[1]', [LEGACY_KEYS.scanjobs]: '[2]' });
    migrateLegacy(s, 'twins', T1, U1);
    assert.equal(s.getItem(LEGACY_KEYS.scanjobs), '[2]');
    assert.equal(s.getItem(studioKey('scanjobs', T1, U1)), null);
  });
});

describe('signing out', () => {
  test('removes every studio key, old and new, of anyone, and the saved project', () => {
    const s = memoryStore({
      [LEGACY_KEYS.twins]: '[]',
      [studioKey('twins', T1, U1)]: '[]',
      [studioKey('scanjobs', T2, U2)]: '[]',
      'rwr.customer.active-project': 'p1',
      'rwr.surface-mode': '{"state":{"mode":"dark"}}',
      'rf.coachmark.seen.home': '1',
    });
    assert.equal(clearStudioStorage(s), 4);
    assert.deepEqual(Object.keys(s.dump()).sort(), ['rf.coachmark.seen.home', 'rwr.surface-mode']);
  });
  test('with nothing stored, removes nothing', () => {
    const s = memoryStore({ other: 'x' });
    assert.equal(clearStudioStorage(s), 0);
    assert.deepEqual(s.dump(), { other: 'x' });
  });
});

describe('reading a list back', () => {
  test('missing or damaged is empty, never an error', () => {
    assert.deepEqual(readList(null), []);
    assert.deepEqual(readList('not json'), []);
    assert.deepEqual(readList('{"a":1}'), []);
    assert.deepEqual(readList('null'), []);
    assert.deepEqual(readList('[{"id":"t1"}]'), [{ id: 't1' }]);
  });
});

describe('signed out in another tab', () => {
  test('the saved sign-in names the person, or nobody', () => {
    const saved = (user) => JSON.stringify({ state: { token: null, user, accounts: [] }, version: 0 });
    assert.equal(persistedUserId(saved({ id: U1, tenant_id: T1 })), U1);
    // What auth-store clear() leaves behind, a removed key, and anything damaged: nobody.
    for (const raw of [saved(null), null, '', '{', 'null', '[]', JSON.stringify({ state: { user: { id: 7 } } })]) {
      assert.equal(persistedUserId(raw), null, String(raw));
    }
  });

  test('the studio stops writing under the old key when the browser no longer has that person', () => {
    const src = readFileSync(new URL('../../src/crm/lib/studio-scope.ts', import.meta.url), 'utf8');
    assert.match(src, /persistedUserId\(window\.localStorage\.getItem\(AUTH_KEY\)\)/);
    assert.match(src, /if \(!user \|\| saved !== user\.id\) return null;/);
  });
});
