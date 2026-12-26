// Twin store: the one-time upload of twins and builds a browser kept (studio-upload.ts),
// and the rules for what the server takes (features/twin-store/rules.mjs).
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  wireId, uploadBrowserCopy, uploadNotice, isRefusal, settleAlready, sameAsSaved,
} from '../../src/crm/lib/studio-upload.ts';
import { studioKey } from '../../src/crm/lib/studio-storage.ts';
import { cleanTwin, cleanJob, cleanGeometry, cleanList, cleanSeen, ID_RE } from '../../api/v1/farm/features/twin-store/rules.mjs';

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
const U1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KEY = studioKey('twins', T1, U1);
const toWire = (t) => (t && typeof t.id === 'string' ? { id: wireId(t.id), name: t.name } : null);
const ok = (over = {}) => async (items) => ({ added: items.length, already: 0, refused: [], ...over });
const fail = (status) => async () => { throw Object.assign(new Error('x'), { status }); };

describe('the one-time upload', () => {
  test('sends what the browser keeps, then clears it', async () => {
    const s = memoryStore({ [KEY]: JSON.stringify([{ id: 't1', name: 'Barn' }, { id: 't2', name: 'Silo' }]), other: 'x' });
    let sent = null;
    const o = await uploadBrowserCopy(s, KEY, toWire, async (items) => { sent = items; return { added: 2, already: 0, refused: [] }; });
    assert.deepEqual(sent, [{ id: 't1', name: 'Barn' }, { id: 't2', name: 'Silo' }]);
    assert.deepEqual(o, { kind: 'saved', added: 2, already: 0, kept: 0 });
    assert.deepEqual(s.dump(), { other: 'x' }, 'the browser copy is gone; nothing else is touched');
  });

  test('happens once: the second time there is nothing to send', async () => {
    const s = memoryStore({ [KEY]: JSON.stringify([{ id: 't1' }]) });
    await uploadBrowserCopy(s, KEY, toWire, ok());
    let called = false;
    const o = await uploadBrowserCopy(s, KEY, toWire, async () => { called = true; return { added: 0, already: 0, refused: [] }; });
    assert.equal(called, false);
    assert.deepEqual(o, { kind: 'nothing' });
  });

  test('nothing kept, or a damaged copy: nothing is sent, and the damaged copy is removed', async () => {
    for (const raw of [undefined, '[]', 'not json', '{"a":1}']) {
      const s = memoryStore(raw === undefined ? {} : { [KEY]: raw });
      let called = false;
      const o = await uploadBrowserCopy(s, KEY, toWire, async () => { called = true; return ok()([]); });
      assert.equal(called, false, String(raw));
      assert.deepEqual(o, { kind: 'nothing' });
      assert.equal(s.getItem(KEY), null);
    }
  });

  test('what the server already had counts as saved and is cleared too', async () => {
    const s = memoryStore({ [KEY]: JSON.stringify([{ id: 't1' }, { id: 't2' }]) });
    const o = await uploadBrowserCopy(s, KEY, toWire, async () => ({ added: 1, already: 1, refused: [] }));
    assert.deepEqual(o, { kind: 'saved', added: 1, already: 1, kept: 0 });
    assert.equal(s.getItem(KEY), null);
  });

  test('what the server already had stays until it is compared with the saved copy', async () => {
    const items = [{ id: 't1', name: 'same' }, { id: 't2', name: 'mine' }, { id: 't3', name: 'new' }];
    const s = memoryStore({ [KEY]: JSON.stringify(items) });
    const o = await uploadBrowserCopy(s, KEY, toWire, async () => ({ added: 1, already: 2, alreadyIds: ['t1', 't2'], refused: [] }));
    assert.deepEqual(o, { kind: 'saved', added: 1, already: 2, kept: 0, alreadyIds: ['t1', 't2'] });
    assert.deepEqual(JSON.parse(s.getItem(KEY)), items.slice(0, 2), 'the new one is cleared, the others wait');
    const saved = new Map([['t1', { id: 't1', name: 'same', createdAt: 'x' }], ['t2', { id: 't2', name: 'theirs' }]]);
    assert.equal(settleAlready(s, KEY, toWire, o.alreadyIds, saved), 1);
    assert.deepEqual(JSON.parse(s.getItem(KEY)), [items[1]], 'a different copy is kept, never deleted');
    assert.equal(settleAlready(s, KEY, toWire, ['t2'], new Map([['t2', { id: 't2', name: 'mine' }]])), 0);
    assert.equal(s.getItem(KEY), null);
  });

  test('an already-saved twin this person cannot see is kept', () => {
    const s = memoryStore({ [KEY]: JSON.stringify([{ id: 't1', name: 'a' }]) });
    assert.equal(settleAlready(s, KEY, toWire, ['t1'], new Map()), 1);
    assert.ok(s.getItem(KEY));
  });

  test('the same copy, whatever order the server keeps the keys in', () => {
    assert.equal(sameAsSaved({ id: 'a', data: { x: 1, y: { b: 2, a: 1 } } }, { id: 'a', data: { y: { a: 1, b: 2 }, x: 1 }, updatedAt: 'z' }), true);
    assert.equal(sameAsSaved({ id: 'a', data: { x: 1 } }, { id: 'a', data: { x: 2 } }), false);
    assert.equal(sameAsSaved({ id: 'a' }, null), false);
  });

  test('what the server refused stays in the browser, exactly as it was', async () => {
    const items = [{ id: 't1', name: 'a' }, { id: 't2', name: 'b', extra: [1, 2] }];
    const s = memoryStore({ [KEY]: JSON.stringify(items) });
    const o = await uploadBrowserCopy(s, KEY, toWire, async () => ({ added: 1, already: 0, refused: [{ id: 't2', reason: 'bad_geometry' }] }));
    assert.deepEqual(o, { kind: 'saved', added: 1, already: 0, kept: 1 });
    assert.deepEqual(JSON.parse(s.getItem(KEY)), [items[1]]);
  });

  test('an item that cannot be sent at all is kept, the rest go', async () => {
    const items = [{ id: 't1' }, { nope: true }, 42];
    const s = memoryStore({ [KEY]: JSON.stringify(items) });
    const o = await uploadBrowserCopy(s, KEY, toWire, ok());
    assert.equal(o.kind, 'saved');
    assert.equal(o.kept, 2);
    assert.deepEqual(JSON.parse(s.getItem(KEY)), [{ nope: true }, 42]);
  });

  test('server not reachable: everything stays, and it is said so', async () => {
    const raw = JSON.stringify([{ id: 't1' }, { id: 't2' }]);
    for (const err of [fail(undefined), fail(500), fail(502), fail(408), fail(429), async () => { throw new TypeError('Failed to fetch'); }]) {
      const s = memoryStore({ [KEY]: raw });
      const o = await uploadBrowserCopy(s, KEY, toWire, err);
      assert.deepEqual(o, { kind: 'unreachable', kept: 2 });
      assert.equal(s.getItem(KEY), raw, 'nothing lost');
    }
  });

  test('refused outright (a viewer, or not in the plan): everything stays', async () => {
    for (const status of [403, 402, 404, 400]) {
      const raw = JSON.stringify([{ id: 't1' }]);
      const s = memoryStore({ [KEY]: raw });
      const o = await uploadBrowserCopy(s, KEY, toWire, fail(status));
      assert.deepEqual(o, { kind: 'refused', status, error: 'x', kept: 1 });
      assert.equal(s.getItem(KEY), raw);
    }
  });

  test('blocked storage is nothing to upload, never an error', async () => {
    const s = { length: 0, key: () => null, getItem: () => { throw new Error('blocked'); }, setItem() {}, removeItem() {} };
    assert.deepEqual(await uploadBrowserCopy(s, KEY, toWire, ok()), { kind: 'nothing' });
  });
});

describe('what the person is told', () => {
  test('saved, partly saved, not saved', () => {
    assert.equal(uploadNotice('twin', { kind: 'nothing' }), null);
    assert.equal(uploadNotice('twin', { kind: 'saved', added: 0, already: 0, kept: 0 }), null);
    assert.equal(uploadNotice('twin', { kind: 'saved', added: 0, already: 3, kept: 0 }), '3 twins kept in this browser were already saved for your team, so the saved copies were left as they were.');
    assert.match(uploadNotice('twin', { kind: 'saved', added: 0, already: 3, kept: 0, differs: 1 }), /already saved.*1 twin in this browser is different from the saved copy, so this browser's copy is kept too\. It stays in this browser/);
    assert.equal(uploadNotice('twin', { kind: 'saved', added: 1, already: 0, kept: 0 }), '1 twin kept in this browser was saved for your team.');
    assert.match(uploadNotice('twin', { kind: 'saved', added: 3, already: 0, kept: 2 }), /^3 twins kept in this browser were saved for your team\. 2 twins could not be saved\. They stay in this browser until you sign out\.$/);
    assert.match(uploadNotice('build', { kind: 'refused', status: 403, kept: 2 }), /only owners and managers can save builds/);
    assert.match(uploadNotice('build', { kind: 'refused', status: 403, error: 'missing_permission:farm.zone.write', kept: 2 }), /only owners and managers can save builds/);
    assert.match(uploadNotice('twin', { kind: 'refused', status: 403, error: 'feature_not_available', kept: 1 }), /switched off/);
    assert.match(uploadNotice('twin', { kind: 'refused', status: 402, error: 'feature_not_in_plan', kept: 1 }), /isn't part of your plan/);
    assert.match(uploadNotice('twin', { kind: 'unreachable', kept: 1 }), /server could not be reached.*reload the page/);
  });
});

describe('ids the server can keep', () => {
  test('ids the studio makes are kept as they are', () => {
    for (const id of ['t_1734567890123_ab12cd', 't_gw_aoi-1', 'sj_1734567890123_abc']) assert.equal(wireId(id), id);
  });
  test('others become a fitting id, the same every time, and different ids stay different', () => {
    const odd = ['t_gw_AOI_42', 'Has Spaces', '_leading', 'x'.repeat(120), 'T_GW_aoi_42'];
    const out = odd.map(wireId);
    for (const id of out) assert.match(id, ID_RE);
    assert.deepEqual(odd.map(wireId), out, 'deterministic, so links between twins still match');
    assert.equal(new Set(out).size, odd.length);
  });
  test('nothing usable is null', () => {
    for (const v of [null, undefined, '', 42, {}, 'x'.repeat(201)]) assert.equal(wireId(v), null);
  });
  test('a clear refusal is told apart from no answer', () => {
    assert.equal(isRefusal({ status: 403 }), 403);
    for (const e of [{ status: 500 }, { status: 408 }, { status: 429 }, {}, null, new TypeError('x')]) assert.equal(isRefusal(e), null);
  });
});

describe('what the server takes', () => {
  const base = { id: 't_1', farmId: null, kind: 'barn', name: ' Barn ', geometry: { type: 'circle', center: [-93, 42], radiusM: 6 }, data: {} };
  test('a good twin is taken, its name trimmed', () => {
    const { twin } = cleanTwin(base);
    assert.equal(twin.name, 'Barn');
    assert.deepEqual(twin.geometry, base.geometry);
  });
  test('the five shapes, and nothing else', () => {
    assert.ok(cleanGeometry({ type: 'point', lng: 1, lat: 2 }));
    assert.ok(cleanGeometry({ type: 'rect', center: [1, 2], widthM: 0, heightM: 5, rotation: 370 }), 'a box being typed into passes through 0');
    assert.ok(cleanGeometry({ type: 'polyline', points: [[1, 2], [3, 4]] }));
    assert.ok(cleanGeometry({ type: 'polygon', ring: [[1, 2], [3, 4], [5, 6]] }));
    for (const g of [null, {}, { type: 'point', lng: 'a', lat: 2 }, { type: 'circle', center: [1, 2], radiusM: -1 }, { type: 'polyline', points: [[1, 2]] }, { type: 'polygon', ring: [[1, 2], [3, 400], [5, 6]] }, { type: 'rect', center: [1, 2], widthM: NaN, heightM: 1 }]) {
      assert.equal(cleanGeometry(g), null, JSON.stringify(g));
    }
  });
  test('the id in the address must match the body', () => {
    assert.equal(cleanTwin({ ...base, id: 'other' }, 't_1').error, 'id_does_not_match');
    assert.ok(cleanTwin({ ...base, id: undefined }, 't_1').twin);
  });
  test('the character \\u0000 is refused anywhere: Postgres cannot keep it', () => {
    assert.equal(cleanTwin({ ...base, name: 'Ba\u0000rn' }).error, 'bad_character');
    assert.equal(cleanTwin({ ...base, data: { notes: [{ text: 'a\u0000' }] } }).error, 'bad_character');
    assert.equal(cleanTwin({ ...base, data: { ['k\u0000']: 1 } }).error, 'bad_character');
    assert.equal(cleanJob({ id: 'sj_1', data: { label: '\u0000' } }).error, 'bad_character');
    assert.equal(cleanTwin({ ...base, data: { notes: 'half a pair \ud800' } }).error, 'bad_character');
    assert.ok(cleanTwin({ ...base, name: 'Barn \u{1F404}' }).twin, 'a whole pair (an emoji) is fine');
    assert.ok(cleanTwin({ ...base, data: { notes: 'a backslash and u0000 typed: \\u0000' } }).twin, 'the typed text is fine');
  });
  test('jobs and lists', () => {
    assert.ok(cleanJob({ id: 'sj_1', data: { a: 1 } }).job);
    assert.equal(cleanJob({ id: 'sj_1', data: [] }).error, 'data_must_be_an_object');
    assert.equal(cleanList({ twins: {} }, 'twins').error, 'twins_must_be_a_list');
    assert.equal(cleanList({ twins: [1, 2, 3] }, 'twins', 2).error, 'at_most_2_at_once');
  });
  test('the version a change was made on: as the server sent it, never seen, or not sent; nothing else', () => {
    assert.deepEqual(cleanSeen('2026-12-26T10:00:00.123456Z'), { seen: '2026-12-26T10:00:00.123456Z' });
    assert.deepEqual(cleanSeen(null), { seen: null });
    assert.deepEqual(cleanSeen(undefined), { seen: undefined });
    for (const bad of ['', 'yesterday', '2026-12-26T10:00:00Z', '2026-12-26T10:00:00.123Z', '2026-12-26 10:00:00.123456Z',
      '2026-12-26T10:00:00.123456Z ', 42, {}, [], true]) {
      assert.deepEqual(cleanSeen(bad), { error: 'bad_version' }, JSON.stringify(bad));
    }
  });
  test('the version is not part of the twin', () => {
    const t = cleanTwin({ id: 't1', kind: 'barn', name: 'Barn', geometry: { type: 'point', lng: 1, lat: 2 }, updatedAt: '2026-12-26T10:00:00.123456Z' }).twin;
    assert.equal('updatedAt' in t, false);
    assert.equal('updatedAt' in t.data, false);
  });
});
