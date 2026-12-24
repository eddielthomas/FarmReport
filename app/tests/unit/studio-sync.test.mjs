// Studio sync (studio-sync-core.ts): how studio changes reach the server. Above all, a
// change made for one customer is never sent to another after a switch.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createSyncCore, SAVE_FAILED_TEXT, VIEWER_TEXT, refusedText } from '../../src/crm/lib/studio-sync-core.ts';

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

/**
 * A list wired to a fake server. `answer(call)` decides each answer (a value, a promise,
 * or a thrown error); by default lists are empty and writes succeed.
 */
function setup({ writes = 'create', answer, store = null, server = {} } = {}) {
  const calls = [];
  const timers = [];
  const env = { scope: A, canEdit: true, watchers: new Set() };
  const list = createSyncCore({
    base: '/farm/twins', field: 'twins', noun: 'twin', writes, saveDelayMs: 600, retryMs: 15_000,
    toWire: (t) => ({ id: t.id, name: t.name }),
    fromWire: (r) => (r && typeof r.id === 'string' ? { id: r.id, name: r.name } : null),
  }, {
    request: async (path, opts, tenant) => {
      const call = { path, method: opts.method ?? 'GET', tenant, body: opts.body };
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
  });
  const pending = () => timers.filter((t) => !t.done);
  const fire = async () => {
    const due = pending();
    for (const t of due) { t.done = true; t.fn(); }
    await tick(); await tick();
    return due.length;
  };
  const writesSent = () => calls.filter((c) => c.method !== 'GET' && !c.path.endsWith('/import'));
  return { list, calls, env, pending, fire, writesSent };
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
