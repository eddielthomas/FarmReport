// Studio sync (studio-sync-core.ts): how studio changes reach the server. Above all, a
// change made for one customer is never sent to another after a switch; and a change made
// while someone else changed the same twin is not saved over theirs without the person's say.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSyncCore, SAVE_FAILED_TEXT, VIEWER_TEXT, LOAD_FAILED_TEXT, CHANGED_ELSEWHERE_TEXT, KEEPALIVE_BUDGET, refusedText, conflictText,
} from '../../src/crm/lib/studio-sync-core.ts';

const A = { key: 'rf.studio.twins.v2:aaaa:u1', tenant: 'aaaa' };
const B = { key: 'rf.studio.twins.v2:bbbb:u1', tenant: 'bbbb' };
const tick = () => new Promise((r) => setImmediate(r));

function memoryStore(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

const refusal = (status, error) => Object.assign(new Error(error ?? `http_${status}`), { status });
// What api() throws for a 409 changed_elsewhere: the twin as it is now comes with it.
const changedElsewhere = (current) => Object.assign(new Error('changed_elsewhere'), {
  status: 409, body: { success: false, error: 'changed_elsewhere', current },
});

/**
 * A server that keeps twins with versions, as features/twin-store does: a change names the
 * version it was made on; changed since (and not the same), it is refused with theirs.
 * `change` and `remove` are someone else, elsewhere.
 */
function versionedServer(rows = []) {
  let n = 0;
  const v = () => `2026-12-26T10:00:00.${String(++n).padStart(6, '0')}Z`;
  const db = new Map(rows.map((r) => [r.id, { ...r, updatedAt: v() }]));
  const idOf = (path) => decodeURIComponent(path.split('?')[0].split('/')[3] ?? '');
  return {
    db,
    change(id, patch) { const r = { ...db.get(id), ...patch, updatedAt: v() }; db.set(id, r); return r; },
    remove(id) { db.delete(id); },
    answer(c) {
      if (c.method === 'GET') return { twins: [...db.values()] };
      if (c.path.endsWith('/import')) return { added: 0, already: 0, refused: [] };
      if (c.method === 'POST') {
        if (db.has(c.body.id)) throw refusal(409, 'twin_exists');
        const r = { id: c.body.id, name: c.body.name, updatedAt: v() }; db.set(r.id, r); return r;
      }
      const id = idOf(c.path);
      const now = db.get(id);
      if (!now) throw refusal(404, 'not_found');
      if (c.method === 'PUT') {
        if (now.name === c.body.name) return now;                       // already so
        if (c.body.updatedAt !== undefined && c.body.updatedAt !== now.updatedAt) throw changedElsewhere(now);
        const r = { id, name: c.body.name, updatedAt: v() }; db.set(id, r); return r;
      }
      const seen = new URL(c.path, 'http://x').searchParams.get('updatedAt');
      if (seen && seen !== now.updatedAt) throw changedElsewhere(now);
      db.delete(id);
      return { deleted: id };
    },
  };
}

/**
 * A list wired to a fake server. `answer(call)` decides each answer (a value, a promise,
 * or a thrown error); by default lists are empty and writes succeed.
 */
function setup({ writes = 'create', versioned = false, legacyKey, answer, store = null, server = {} } = {}) {
  const calls = [];
  const timers = [];
  const handlers = {};
  const env = { scope: A, canEdit: true, watchers: new Set() };
  const list = createSyncCore({
    base: '/farm/twins', field: 'twins', noun: 'twin', writes, versioned, legacyKey, saveDelayMs: 600, retryMs: 15_000,
    toWire: (t) => ({ id: t.id, name: t.name }),
    fromWire: (r) => (r && typeof r.id === 'string' ? { id: r.id, name: r.name } : null),
  }, {
    request: async (path, opts, tenant) => {
      const call = { path, method: opts.method ?? 'GET', tenant, body: opts.body, keepalive: opts.keepalive === true };
      calls.push(call);
      if (answer) { const out = answer(call); if (out !== undefined) return out; }
      if (call.method === 'GET') return { twins: server[tenant] ?? [] };
      if (path.endsWith('/import')) return { added: 0, already: 0, refused: [] };
      return {};
    },
    scope: () => env.scope,
    watch: (cb) => { env.watchers.add(cb); return () => env.watchers.delete(cb); },
    canEdit: () => env.canEdit,
    storage: () => store,
    setTimer: (fn, ms) => { const t = { fn, ms, done: false }; timers.push(t); return t; },
    clearTimer: (t) => { t.done = true; },
    window: { addEventListener: (type, fn) => { (handlers[type] ??= []).push(fn); } },
  });
  // A browser event (pagehide, beforeunload). → the event, to see whether leaving was questioned.
  const event = (type) => {
    const e = { asked: false, preventDefault() { this.asked = true; }, returnValue: undefined };
    for (const h of handlers[type] ?? []) h(e);
    return e;
  };
  // The page tells the list the person or customer may have changed (a store, another tab).
  const notify = () => { for (const w of [...env.watchers]) w(); };
  const pending = () => timers.filter((t) => !t.done);
  const fire = async () => {
    const due = pending();
    for (const t of due) { t.done = true; t.fn(); }
    await tick(); await tick();
    return due.length;
  };
  const writesSent = () => calls.filter((c) => c.method !== 'GET' && !c.path.endsWith('/import'));
  const gets = () => calls.filter((c) => c.method === 'GET').length;
  return { list, calls, env, pending, fire, writesSent, gets, event, notify, handlers };
}

describe('sending changes', () => {
  test('quick edits to one item go as one request, after the delay', async () => {
    const s = setup();
    assert.equal(await s.list.ready(), true);
    s.list.apply([{ id: 't1', name: 'a' }]);
    s.list.apply([{ id: 't1', name: 'ab' }]);
    s.list.apply([{ id: 't1', name: 'abc' }]);
    assert.equal(s.writesSent().length, 0, 'nothing sent before the delay');
    assert.equal(s.pending().length, 1, 'one timer');
    assert.equal(s.pending()[0].ms, 600);
    assert.equal(s.list.snapshot().unsaved, 1);
    await s.fire();
    assert.deepEqual(s.writesSent().map((c) => [c.method, c.path, c.tenant, c.body.name]), [['POST', '/farm/twins', 'aaaa', 'abc']]);
    assert.equal(s.list.snapshot().unsaved, 0);
    assert.equal(s.list.snapshot().saveError, null);
  });

  test('server not reached: said so, kept, and tried again on its own', async () => {
    let down = true;
    const s = setup({ answer: (c) => { if (c.method !== 'GET' && down) throw new TypeError('Failed to fetch'); } });
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'a' }]);
    await s.fire();
    assert.equal(s.list.snapshot().saveError, SAVE_FAILED_TEXT);
    assert.equal(s.list.snapshot().unsaved, 1);
    assert.equal(s.pending().length, 1);
    assert.equal(s.pending()[0].ms, 15_000, 'a retry is set');
    down = false;
    await s.fire();
    assert.equal(s.writesSent().length, 2);
    assert.equal(s.list.snapshot().unsaved, 0);
    assert.equal(s.list.snapshot().saveError, null);
  });

  test('a clear refusal is not retried on its own, and the item stays marked not saved', async () => {
    let no = true;
    const s = setup({ answer: (c) => { if (c.method === 'POST' && no) throw refusal(403, 'feature_not_available'); } });
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'a' }, { id: 't2', name: 'b' }]);
    s.list.apply([{ id: 't1', name: 'a' }, { id: 't2', name: 'b' }]);
    await s.fire();
    const v = s.list.snapshot();
    assert.deepEqual(v.refused.sort(), ['t1', 't2']);
    assert.equal(v.unsaved, 2, 'still counted as not saved');
    assert.match(v.saveError, /switched off/);
    assert.equal(s.pending().length, 0, 'no retry of a clear no');
    assert.equal(v.items.length, 2, 'nothing vanishes from the page');
    // Changing it again clears its mark and sends it again.
    no = false;
    s.list.apply([{ id: 't1', name: 'a2' }, v.items[1]]);
    assert.deepEqual(s.list.snapshot().refused, ['t2']);
    await s.fire();
    assert.deepEqual(s.list.snapshot().refused, ['t2']);
    // Try again sends what was refused, once more.
    assert.equal(await s.list.flush(), true);
    assert.deepEqual(s.list.snapshot().refused, []);
    assert.equal(s.list.snapshot().unsaved, 0);
  });

  test('the most twins an account may keep (422) is a refusal, not a clash: no PUT is tried', async () => {
    const s = setup({ answer: (c) => { if (c.method === 'POST') throw refusal(422, 'at_most_2000_twins'); } });
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'a' }]);
    await s.fire();
    assert.deepEqual(s.writesSent().map((c) => c.method), ['POST']);
    assert.deepEqual(s.list.snapshot().refused, ['t1']);
    assert.match(s.list.snapshot().saveError, /most twins one account can \(2000\)/);
  });

  test('a change while the list is loading, or by a viewer, is refused with words', async () => {
    let release;
    const s = setup({ answer: (c) => (c.method === 'GET' ? new Promise((r) => { release = r; }) : undefined) });
    s.list.subscribe(() => {});
    assert.equal(s.list.apply([{ id: 't1', name: 'a' }]), false);
    assert.match(s.list.snapshot().saveError, /Still loading/);
    release({ twins: [] });
    await tick();
    s.env.canEdit = false;
    assert.equal(s.list.apply([{ id: 't1', name: 'a' }]), false);
    assert.equal(s.list.snapshot().saveError, VIEWER_TEXT);
    assert.equal(s.writesSent().length, 0);
  });
});

describe('switching customer', () => {
  test('a switch while a change is on its way drops the second try: it never reaches the other customer', async () => {
    let answerPost;
    const s = setup({ answer: (c) => (c.method === 'POST' ? new Promise((_r, rej) => { answerPost = rej; }) : undefined) });
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'a' }]);
    const fired = s.fire();
    await tick();
    assert.equal(s.writesSent().length, 1, 'the POST is on its way');
    s.env.scope = B;              // the person switches to customer B
    answerPost(refusal(409, 'twin_exists'));   // A answers: it exists, so the PUT would follow
    await fired; await tick();
    assert.deepEqual(s.writesSent().map((c) => [c.method, c.tenant]), [['POST', 'aaaa']], 'no PUT after the switch');
    assert.ok(s.calls.every((c) => c.method === 'GET' || c.tenant === 'aaaa'), 'nothing written for B');
    assert.equal(s.list.snapshot().unsaved, 0, "A's change is gone from B's page");
  });

  test('the same for the second try of a change to a saved twin (PUT, then POST)', async () => {
    let answerPut;
    const s = setup({
      server: { aaaa: [{ id: 't1', name: 'a' }] },
      answer: (c) => (c.method === 'PUT' ? new Promise((_r, rej) => { answerPut = rej; }) : undefined),
    });
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'changed' }]);
    const fired = s.fire();
    await tick();
    s.env.scope = B;
    answerPut(refusal(404, 'not_found'));
    await fired; await tick();
    assert.deepEqual(s.writesSent().map((c) => [c.method, c.tenant]), [['PUT', 'aaaa']]);
  });

  test("a timer that fires after a switch, with nothing listening, sends nothing at all", async () => {
    const s = setup();
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'a' }, { id: 't2', name: 'b' }]);
    s.list.apply([{ id: 't2', name: 'b' }]);   // and a delete
    s.env.scope = B;                             // switched; no subscriber tells the list
    await s.fire();
    assert.deepEqual(s.writesSent(), [], 'no change sent anywhere');
    assert.equal(s.list.snapshot().unsaved, 0);
    assert.deepEqual(s.list.snapshot().items, [], "B's list starts empty, not with A's twins");
    assert.ok(s.calls.some((c) => c.method === 'GET' && c.tenant === 'bbbb'), "B's list is loaded instead");
  });

  test('Try again after a switch sends nothing of the customer before', async () => {
    const s = setup({ answer: (c) => { if (c.method === 'POST') throw refusal(402, 'feature_not_in_plan'); } });
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'a' }]);
    await s.fire();
    assert.deepEqual(s.list.snapshot().refused, ['t1']);
    const before = s.writesSent().length;
    s.env.scope = B;
    await s.list.flush();
    assert.equal(s.writesSent().length, before);
    assert.deepEqual(s.list.snapshot().refused, []);
  });

  test('signed out: nothing is sent', async () => {
    const s = setup();
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'a' }]);
    s.env.scope = null;
    await s.fire();
    assert.deepEqual(s.writesSent(), []);
    assert.equal(s.list.snapshot().phase, 'signed-out');
  });

  test('every request names the customer the change was made for', async () => {
    const s = setup({ writes: 'upsert' });
    await s.list.ready();
    s.list.apply([{ id: 'j1', name: 'x' }]);
    await s.fire();
    assert.deepEqual(s.calls.map((c) => [c.method, c.tenant]), [['GET', 'aaaa'], ['PUT', 'aaaa']]);
  });
});

describe('words for a refusal', () => {
  test('a viewer, switched off, not in the plan, own farms only, and the most there can be are told apart', () => {
    const texts = [
      refusedText('twin', refusal(403, 'missing_permission:farm.zone.write')),
      refusedText('twin', refusal(403, 'feature_not_available')),
      refusedText('twin', refusal(402, 'feature_not_in_plan')),
      refusedText('twin', refusal(403, 'whole_account_only')),
      refusedText('twin', refusal(422, 'at_most_2000_twins')),
    ];
    assert.equal(texts[0], VIEWER_TEXT);
    assert.match(texts[1], /switched off/);
    assert.match(texts[2], /isn't part of your plan/);
    assert.match(texts[3], /only keep twins on the farms you look after/);
    assert.match(texts[4], /most twins one account can \(2000\)/);
    assert.equal(new Set(texts).size, texts.length);
  });
});

describe('the one-time upload, when the server already had some', () => {
  test('a browser copy that differs from the saved one is kept; the same one is cleared', async () => {
    const store = memoryStore({ [A.key]: JSON.stringify([{ id: 't1', name: 'same' }, { id: 't2', name: 'browser edit' }, { id: 't3', name: 'new' }]) });
    const s = setup({
      store,
      server: { aaaa: [{ id: 't1', name: 'same' }, { id: 't2', name: 'saved' }, { id: 't3', name: 'new' }] },
      answer: (c) => (c.path.endsWith('/import') ? { added: 1, already: 2, alreadyIds: ['t1', 't2'], refused: [] } : undefined),
    });
    await s.list.ready();
    assert.deepEqual(JSON.parse(store.getItem(A.key)), [{ id: 't2', name: 'browser edit' }]);
    const notice = s.list.snapshot().notice;
    assert.match(notice, /2 twins kept in this browser were already saved/);
    assert.match(notice, /1 twin in this browser is different from the saved copy/);
    assert.equal(s.calls.find((c) => c.path.endsWith('/import')).tenant, 'aaaa');
  });
});

describe('two people changing one twin', () => {
  test('a change names the version it was made on, and the next one the version the server gave back', async () => {
    const srv = versionedServer([{ id: 't1', name: 'a' }]);
    const s = setup({ versioned: true, answer: srv.answer });
    await s.list.ready();
    const v1 = srv.db.get('t1').updatedAt;
    s.list.apply([{ id: 't1', name: 'b' }]);
    await s.fire();
    const v2 = srv.db.get('t1').updatedAt;
    s.list.apply([{ id: 't1', name: 'c' }]);
    await s.fire();
    assert.deepEqual(s.writesSent().map((c) => [c.method, c.body.updatedAt]), [['PUT', v1], ['PUT', v2]]);
    assert.equal(srv.db.get('t1').name, 'c');
    assert.equal(s.list.snapshot().unsaved, 0);
  });

  test('changed elsewhere: theirs is kept, mine stays on the page marked, and is not sent again on its own', async () => {
    const srv = versionedServer([{ id: 't1', name: 'a' }]);
    const s = setup({ versioned: true, answer: srv.answer });
    await s.list.ready();
    srv.change('t1', { name: 'theirs' });                 // someone else, elsewhere
    s.list.apply([{ id: 't1', name: 'mine' }]);
    await s.fire();
    let v = s.list.snapshot();
    assert.equal(srv.db.get('t1').name, 'theirs', 'theirs is not overwritten');
    assert.deepEqual(v.conflicts, [{ id: 't1', theirs: { id: 't1', name: 'theirs' } }]);
    assert.deepEqual(v.items, [{ id: 't1', name: 'mine' }], 'mine stays on the page');
    assert.equal(v.unsaved, 1);
    assert.equal(v.saveError, CHANGED_ELSEWHERE_TEXT);
    assert.equal(s.pending().length, 0, 'not tried again on its own');
    // Try again does not send it either (it waits for the person), and says not everything is saved.
    const before = s.writesSent().length;
    assert.equal(await s.list.flush(), false);
    // Changing it again keeps it with the conflict, unsent.
    s.list.apply([{ id: 't1', name: 'mine, later' }]);
    await s.fire();
    v = s.list.snapshot();
    assert.equal(s.writesSent().length, before);
    assert.deepEqual(v.conflicts.map((c) => c.id), ['t1']);
    assert.deepEqual(v.items, [{ id: 't1', name: 'mine, later' }]);
    // Leaving the page asks first.
    assert.equal(s.event('beforeunload').asked, true);
  });

  test('use their version: the page shows theirs, nothing is sent, and the next change is made on theirs', async () => {
    const srv = versionedServer([{ id: 't1', name: 'a' }]);
    const s = setup({ versioned: true, answer: srv.answer });
    await s.list.ready();
    const theirs = srv.change('t1', { name: 'theirs' });
    s.list.apply([{ id: 't1', name: 'mine' }]);
    await s.fire();
    const sentBefore = s.writesSent().length;
    s.list.resolve('t1', 'theirs');
    let v = s.list.snapshot();
    assert.deepEqual(v.items, [{ id: 't1', name: 'theirs' }]);
    assert.deepEqual(v.conflicts, []);
    assert.equal(v.unsaved, 0);
    assert.equal(v.saveError, null);
    await s.fire();
    assert.equal(s.writesSent().length, sentBefore, 'nothing sent');
    s.list.apply([{ id: 't1', name: 'after' }]);
    await s.fire();
    assert.equal(s.writesSent().at(-1).body.updatedAt, theirs.updatedAt);
    assert.equal(srv.db.get('t1').name, 'after');
    v = s.list.snapshot();
    assert.equal(v.unsaved, 0);
  });

  test('keep mine: sent once more, over their version', async () => {
    const srv = versionedServer([{ id: 't1', name: 'a' }]);
    const s = setup({ versioned: true, answer: srv.answer });
    await s.list.ready();
    const theirs = srv.change('t1', { name: 'theirs' });
    s.list.apply([{ id: 't1', name: 'mine' }]);
    await s.fire();
    s.list.resolve('t1', 'mine');
    await s.fire();
    assert.equal(s.writesSent().at(-1).body.updatedAt, theirs.updatedAt);
    assert.equal(srv.db.get('t1').name, 'mine');
    assert.deepEqual(s.list.snapshot().conflicts, []);
    assert.equal(s.list.snapshot().unsaved, 0);
  });

  test('keep mine sends the latest edit made while the question was open, on their version', async () => {
    const srv = versionedServer([{ id: 't1', name: 'a' }]);
    const s = setup({ versioned: true, answer: srv.answer });
    await s.list.ready();
    const theirs = srv.change('t1', { name: 'theirs' });
    s.list.apply([{ id: 't1', name: 'mine' }]);
    await s.fire();
    s.list.apply([{ id: 't1', name: 'mine, later' }]);
    await s.fire();
    s.list.resolve('t1', 'mine');
    await s.fire();
    const last = s.writesSent().at(-1);
    assert.deepEqual([last.body.name, last.body.updatedAt], ['mine, later', theirs.updatedAt]);
    assert.equal(srv.db.get('t1').name, 'mine, later');
    assert.equal(s.list.snapshot().unsaved, 0);
  });

  test('keep mine, but someone changed it again meanwhile: asked again, nothing overwritten', async () => {
    const srv = versionedServer([{ id: 't1', name: 'a' }]);
    let third = null;
    let armed = false;
    // A third change lands just before "keep mine" reaches the server.
    const s = setup({
      versioned: true,
      answer: (c) => {
        if (armed && c.method === 'PUT' && !third) third = srv.change('t1', { name: 'third' });
        return srv.answer(c);
      },
    });
    await s.list.ready();
    srv.change('t1', { name: 'theirs' });
    s.list.apply([{ id: 't1', name: 'mine' }]);
    await s.fire();
    assert.equal(s.list.snapshot().conflicts.length, 1);
    armed = true;
    s.list.resolve('t1', 'mine');
    await s.fire();
    assert.ok(third, 'the third change happened');
    assert.equal(srv.db.get('t1').name, 'third', 'not overwritten');
    const v = s.list.snapshot();
    assert.deepEqual(v.conflicts, [{ id: 't1', theirs: { id: 't1', name: 'third' } }]);
    assert.deepEqual(v.items, [{ id: 't1', name: 'mine' }], 'mine is still on the page');
    assert.equal(v.unsaved, 1);
    // Keeping mine again goes on the newest version.
    s.list.resolve('t1', 'mine');
    await s.fire();
    assert.equal(s.writesSent().at(-1).body.updatedAt, third.updatedAt);
    assert.equal(srv.db.get('t1').name, 'mine');
  });

  test('deleted elsewhere: not added back on its own; the person removes it here or keeps theirs', async () => {
    for (const choice of ['theirs', 'mine']) {
      const srv = versionedServer([{ id: 't1', name: 'a' }]);
      const s = setup({ versioned: true, answer: srv.answer });
      await s.list.ready();
      srv.remove('t1');
      s.list.apply([{ id: 't1', name: 'mine' }]);
      await s.fire();
      assert.deepEqual(s.writesSent().map((c) => c.method), ['PUT'], 'no POST that would add it again');
      assert.deepEqual(s.list.snapshot().conflicts, [{ id: 't1', theirs: null }]);
      s.list.resolve('t1', choice);
      await s.fire();
      if (choice === 'theirs') {
        assert.deepEqual(s.list.snapshot().items, []);
        assert.equal(srv.db.has('t1'), false);
      } else {
        assert.deepEqual(s.writesSent().map((c) => c.method), ['PUT', 'POST']);
        assert.equal(srv.db.get('t1').name, 'mine');
      }
      assert.equal(s.list.snapshot().unsaved, 0);
    }
  });

  test('a farm that is gone is a plain refusal, not "deleted elsewhere"', async () => {
    const s = setup({
      versioned: true,
      server: { aaaa: [{ id: 't1', name: 'a', updatedAt: '2026-12-26T10:00:00.000001Z' }] },
      answer: (c) => { if (c.method === 'PUT') throw refusal(404, 'farm_not_found'); },
    });
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'b' }]);
    await s.fire();
    assert.deepEqual(s.list.snapshot().conflicts, []);
    assert.deepEqual(s.list.snapshot().refused, ['t1']);
    assert.match(s.list.snapshot().saveError, /no longer there/);
  });

  test('a delete names the version too: a twin changed elsewhere is not deleted, and comes back with their version', async () => {
    const srv = versionedServer([{ id: 't1', name: 'a' }]);
    const s = setup({ versioned: true, answer: srv.answer });
    await s.list.ready();
    const v1 = srv.db.get('t1').updatedAt;
    srv.change('t1', { name: 'theirs' });
    s.list.apply([]);
    await s.fire();
    assert.equal(s.writesSent()[0].path, `/farm/twins/t1?updatedAt=${encodeURIComponent(v1)}`);
    assert.equal(srv.db.get('t1').name, 'theirs', 'not deleted');
    assert.deepEqual(s.list.snapshot().conflicts, [{ id: 't1', theirs: { id: 't1', name: 'theirs' } }]);
    s.list.resolve('t1', 'theirs');
    assert.deepEqual(s.list.snapshot().items, [{ id: 't1', name: 'theirs' }]);
  });

  test('a new twin whose id the server already has: taken only if it is the same, else a conflict', async () => {
    const srv = versionedServer();
    const s = setup({ versioned: true, answer: srv.answer });
    await s.list.ready();
    srv.change('t9', { id: 't9', name: 'same' });        // sent before (or made elsewhere) with this id
    srv.change('t8', { id: 't8', name: 'theirs' });
    s.list.apply([{ id: 't9', name: 'same' }, { id: 't8', name: 'mine' }]);
    await s.fire();
    const puts = s.writesSent().filter((c) => c.method === 'PUT');
    assert.deepEqual(puts.map((c) => [c.path, c.body.updatedAt]), [['/farm/twins/t9', null], ['/farm/twins/t8', null]]);
    assert.equal(srv.db.get('t8').name, 'theirs');
    assert.deepEqual(s.list.snapshot().conflicts.map((c) => c.id), ['t8']);
    assert.equal(s.list.snapshot().unsaved, 1);
  });
});

describe('words for two people changing one twin', () => {
  test('changed elsewhere: says so plainly, and the two choices are Load their version and Keep mine', () => {
    const w = conflictText('Big barn', true);
    assert.match(w.text, /^Someone else changed "Big barn" since you opened it/);
    assert.match(w.text, /not saved yet/);
    assert.deepEqual([w.theirs, w.mine], ['Load their version', 'Keep mine']);
  });
  test('deleted elsewhere: Remove it here or Keep mine', () => {
    const w = conflictText('Big barn', false);
    assert.match(w.text, /"Big barn" is no longer there/);
    assert.deepEqual([w.theirs, w.mine], ['Remove it here', 'Keep mine']);
  });
  test('a twin with no name is called this twin', () => {
    assert.match(conflictText('  ', true).text, /^Someone else changed This twin since/i);
    assert.match(conflictText(null, false).text, /^This twin is no longer there/);
  });
  test('the banner says a twin was changed since it was opened, and that the change is kept', () => {
    assert.match(CHANGED_ELSEWHERE_TEXT, /since you opened it/);
    assert.match(CHANGED_ELSEWHERE_TEXT, /kept on this page/);
  });
});

describe('a change is never sent twice', () => {
  test('the last try on the way out skips a change already on its way', async () => {
    let release;
    const s = setup({ answer: (c) => (c.method === 'POST' ? new Promise((r) => { release = r; }) : undefined) });
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'a' }]);
    const fired = s.fire();
    await tick();
    assert.equal(s.writesSent().length, 1, 'on its way');
    s.event('pagehide');
    assert.equal(s.writesSent().length, 1, 'not sent again on the way out');
    release({});
    await fired; await tick();
    assert.equal(s.writesSent().length, 1);
    assert.equal(s.list.snapshot().unsaved, 0);
  });

  test('sent on the way out, it is not sent again by a later flush, nor by a second pagehide', async () => {
    let release;
    const s = setup({ answer: (c) => (c.method === 'POST' ? new Promise((r) => { release = r; }) : undefined) });
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'a' }]);
    s.event('pagehide');
    s.event('pagehide');               // a page put away and shown again fires it again
    assert.deepEqual(s.writesSent().map((c) => [c.method, c.keepalive]), [['POST', true]]);
    await s.fire();                    // the save timer: the change is on its way, so it waits
    assert.equal(s.writesSent().length, 1);
    release({});
    await tick(); await tick();
    assert.equal(s.list.snapshot().unsaved, 0, 'the way-out send counts as saved');
    await s.fire();
    assert.equal(s.writesSent().length, 1);
  });
});

describe('the last try on the way out', () => {
  test('only small changes go with keepalive; a large one is left to the question before leaving', async () => {
    const s = setup();
    await s.list.ready();
    s.list.apply([{ id: 'small', name: 'a' }, { id: 'large', name: 'x'.repeat(70_000) }]);
    s.event('pagehide');
    assert.deepEqual(s.writesSent().map((c) => [c.body.id, c.keepalive]), [['small', true]]);
    assert.equal(s.event('beforeunload').asked, true, 'the large one still asks before leaving');
  });

  test(`what goes on the way out stays under ${KEEPALIVE_BUDGET} bytes in all`, async () => {
    const s = setup();
    await s.list.ready();
    s.list.apply([{ id: 'one', name: 'x'.repeat(35_000) }, { id: 'two', name: 'y'.repeat(35_000) }, { id: 'three', name: 'z' }]);
    s.event('pagehide');
    assert.deepEqual(s.writesSent().map((c) => c.body.id), ['one', 'three']);
  });

  test('the twins and the builds lists share one budget on the same way out', async () => {
    const twins = setup(); const builds = setup();
    await twins.list.ready(); await builds.list.ready();
    twins.list.apply([{ id: 't', name: 'x'.repeat(35_000) }]);
    builds.list.apply([{ id: 'b', name: 'y'.repeat(35_000) }]);
    // One page leaving: both lists hear the same pagehide event.
    const e = { asked: false, preventDefault() {}, returnValue: undefined };
    for (const s of [twins, builds]) s.handlers.pagehide.forEach((h) => h(e));
    assert.deepEqual([twins.writesSent().length, builds.writesSent().length], [1, 0], 'the second would go over the shared cap');
    // A later way out starts a fresh budget.
    builds.handlers.pagehide.forEach((h) => h({ ...e }));
    assert.equal(builds.writesSent().length, 1);
  });
});

describe('reloading, and signing out in another tab', () => {
  test('reload while the list is loaded throws nothing away and loads nothing again', async () => {
    const s = setup({ answer: (c) => { if (c.method === 'POST' && c.body.id === 'no') throw refusal(403, 'feature_not_available'); } });
    await s.list.ready();
    s.list.apply([{ id: 'no', name: 'a' }]);
    await s.fire();
    const [no] = s.list.snapshot().items;
    s.list.apply([no, { id: 't2', name: 'b' }]);
    const gets = s.gets();
    s.list.reload();
    assert.equal(s.gets(), gets, 'not loaded again');
    assert.equal(s.list.snapshot().unsaved, 2, 'the refused one and the waiting one are both kept');
    assert.deepEqual(s.list.snapshot().refused, ['no']);
    await s.fire();
    assert.ok(s.writesSent().some((c) => c.body?.id === 't2'), 'the waiting one is still sent');
  });

  test('reload after a failed load loads again', async () => {
    let down = true;
    const s = setup({ answer: (c) => { if (c.method === 'GET' && down) throw new TypeError('Failed to fetch'); } });
    assert.equal(await s.list.ready(), false);
    assert.equal(s.list.snapshot().loadError, LOAD_FAILED_TEXT);
    down = false;
    s.list.reload();
    assert.equal(await s.list.ready(), true);
  });

  test('signed out: changes are held, leaving asks first, and they are sent when the same person is back', async () => {
    const s = setup();
    s.list.subscribe(() => {});
    await s.list.ready();
    s.list.apply([{ id: 't1', name: 'a' }]);
    s.env.scope = null;                 // signed out in another tab
    s.notify();
    assert.equal(s.list.snapshot().phase, 'signed-out');
    assert.equal(s.list.snapshot().unsaved, 1, 'held, and counted');
    assert.equal(s.event('beforeunload').asked, true);
    await s.fire();
    s.event('pagehide');
    assert.deepEqual(s.writesSent(), [], 'nothing is sent while signed out');
    s.env.scope = { ...A };             // the same person, the same customer, signed in again
    s.notify();
    assert.equal(await s.list.ready(), true);
    assert.deepEqual(s.list.snapshot().items, [{ id: 't1', name: 'a' }]);
    await s.fire();
    assert.deepEqual(s.writesSent().map((c) => [c.method, c.tenant, c.body.name]), [['POST', 'aaaa', 'a']]);
    assert.equal(s.list.snapshot().unsaved, 0);
  });

  test('held changes are never sent for anyone else, and are gone after them', async () => {
    const OTHER = { key: 'rf.studio.twins.v2:aaaa:u2', tenant: 'aaaa' };   // another person, same customer
    for (const next of [OTHER, B]) {
      const s = setup();
      s.list.subscribe(() => {});
      await s.list.ready();
      s.list.apply([{ id: 't1', name: 'a' }]);
      s.env.scope = null; s.notify();
      s.env.scope = next; s.notify();
      await s.list.ready();
      assert.deepEqual(s.list.snapshot().items, []);
      await s.fire();
      s.env.scope = A; s.notify();
      await s.list.ready();
      await s.fire();
      assert.deepEqual(s.writesSent(), [], 'never sent, not even after the first person is back');
      assert.equal(s.list.snapshot().unsaved, 0);
    }
  });

  test('a held change keeps the version it was made on: a change made elsewhere meanwhile is not overwritten', async () => {
    const srv = versionedServer([{ id: 't1', name: 'a' }]);
    const s = setup({ versioned: true, answer: srv.answer });
    s.list.subscribe(() => {});
    await s.list.ready();
    const v1 = srv.db.get('t1').updatedAt;
    s.list.apply([{ id: 't1', name: 'mine' }]);
    s.env.scope = null; s.notify();
    srv.change('t1', { name: 'theirs' });
    s.env.scope = { ...A }; s.notify();
    await s.list.ready();
    await s.fire();
    assert.equal(s.writesSent()[0].body.updatedAt, v1);
    assert.equal(srv.db.get('t1').name, 'theirs');
    assert.deepEqual(s.list.snapshot().conflicts.map((c) => c.id), ['t1']);
  });
});

describe('a plan without twins', () => {
  test('the list refused for the plan says so plainly, and changes are refused with the same words', async () => {
    const s = setup({ answer: (c) => { if (c.method === 'GET') throw refusal(402, 'feature_not_in_plan'); } });
    assert.equal(await s.list.ready(), false);
    const v = s.list.snapshot();
    assert.equal(v.loadRefusal, 'feature_not_in_plan');
    assert.match(v.loadError, /^Twins .* aren't part of your plan/);
    assert.equal(s.list.apply([{ id: 't1', name: 'a' }]), false);
    assert.equal(s.list.snapshot().saveError, v.loadError);
  });

  test('not available yet, not in the plan, and not reached are told apart', async () => {
    const texts = [];
    for (const err of [refusal(403, 'feature_not_available'), refusal(402, 'feature_not_in_plan'), new TypeError('Failed to fetch')]) {
      const s = setup({ answer: (c) => { if (c.method === 'GET') throw err; } });
      await s.list.ready();
      texts.push([s.list.snapshot().loadRefusal, s.list.snapshot().loadError]);
    }
    assert.match(texts[0][1], /aren't available for your account yet/);
    assert.match(texts[1][1], /aren't part of your plan/);
    assert.deepEqual(texts[2], [null, LOAD_FAILED_TEXT]);
  });
});

describe('old browser data that records no customer', () => {
  test('is left in place, never uploaded, and the page says so', async () => {
    const OLD = 'rf.studio.twins.v1';
    const store = memoryStore({ [OLD]: JSON.stringify([{ id: 't1', name: 'old' }, { id: 't2', name: 'older' }]) });
    const s = setup({ store, legacyKey: OLD });
    await s.list.ready();
    assert.ok(store.getItem(OLD), 'left in place, not deleted');
    assert.equal(store.getItem(A.key), null, 'not moved to this customer either');
    assert.ok(!s.calls.some((c) => c.path.endsWith('/import')), 'nothing uploaded');
    assert.deepEqual(s.list.snapshot().items, []);
    assert.match(s.list.snapshot().notice, /^2 twins kept in this browser by an older version of the studio were not saved: .* They stay in this browser until you sign out\./);
  });
});
