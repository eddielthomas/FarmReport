// The customer named on studio requests (api.ts and studio-sync.ts): a change made for one
// customer goes out as that customer (X-Tenant-Id), even when the tenant store names another
// by then, or none. tests/unit/studio-sync.test.mjs drives the sync engine with a stand-in
// request; this file checks the real request code underneath it, with fetch stubbed.
import test, { describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// The app's files import each other without the .ts ending (the bundler allows it); Node
// needs the ending, so it is added here for files under src/crm only.
registerHooks({
  resolve(specifier, context, next) {
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier) && context.parentURL?.includes('/src/crm/')) {
      try { return next(`${specifier}.ts`, context); } catch { /* not a .ts file: as it is */ }
    }
    return next(specifier, context);
  },
});

function memoryStore() {
  const m = new Map();
  return {
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

// The browser the stores and the studio expect: storage, events, an address.
const storage = memoryStore();
globalThis.localStorage = storage;
const win = Object.assign(new EventTarget(), { localStorage: storage, location: { pathname: '/studio.html', search: '', replace() {} } });
globalThis.window = win;

// Every request the code makes, and the answer: a list of none, or the twin sent back.
const sent = [];
globalThis.fetch = async (url, init = {}) => {
  const headers = new Headers(init.headers);
  const call = { url: String(url), method: init.method ?? 'GET', tenant: headers.get('x-tenant-id'), keepalive: init.keepalive === true, body: init.body ?? null };
  sent.push(call);
  const body = call.body ? JSON.parse(call.body) : null;
  const data = call.method === 'GET' ? { twins: [] } : { ...(body ?? {}), updatedAt: '2026-12-26T10:00:00.000001Z' };
  return new Response(JSON.stringify({ success: true, data }), { status: call.method === 'POST' ? 201 : 200, headers: { 'content-type': 'application/json' } });
};

const { api } = await import('../../src/crm/lib/api.ts');
const { useTenantStore } = await import('../../src/crm/lib/tenant-store.ts');
const { useAuthStore } = await import('../../src/crm/lib/auth-store.ts');
const { studioRequest, createSyncedList } = await import('../../src/crm/lib/studio-sync.ts');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

beforeEach(() => { sent.length = 0; });

describe('api()', () => {
  test('sends the customer it is given, not the one the tenant store holds', async () => {
    useTenantStore.getState().setTenant(B, 'b');
    await api('/farm/twins', { tenantId: A });
    assert.equal(sent.at(-1).tenant, A);
    // Without one, the tenant store decides (every other page), and skipTenant sends none.
    await api('/farm/twins');
    assert.equal(sent.at(-1).tenant, B);
    await api('/tenants', { skipTenant: true, tenantId: A });
    assert.equal(sent.at(-1).tenant, null);
  });

  test("a refusal carries the server's whole answer (the twin as it is now, with a 409)", async () => {
    const before = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ success: false, error: 'changed_elsewhere', current: { id: 't1', name: 'theirs' } }), { status: 409 });
    try {
      await assert.rejects(api('/farm/twins/t1', { method: 'PUT', body: { id: 't1' } }), (err) => {
        assert.equal(err.status, 409);
        assert.equal(err.message, 'changed_elsewhere');
        assert.deepEqual(err.body.current, { id: 't1', name: 'theirs' });
        return true;
      });
    } finally { globalThis.fetch = before; }
  });
});

describe('the studio request', () => {
  test('always passes the customer of the change, whatever the tenant store holds', async () => {
    useTenantStore.getState().setTenant(B, 'b');
    await studioRequest('/farm/twins/t1', { method: 'PUT', body: { id: 't1', name: 'Barn' } }, A);
    assert.deepEqual(sent.map((c) => [c.method, c.url, c.tenant]), [['PUT', '/api/v1/farm/twins/t1', A]]);
    assert.deepEqual(JSON.parse(sent[0].body), { id: 't1', name: 'Barn' });
    // The last try on the way out keeps its keepalive, and its customer.
    await studioRequest('/farm/twins/t2', { method: 'DELETE', keepalive: true }, A);
    assert.equal(sent[1].keepalive, true);
    assert.equal(sent[1].tenant, A);
  });

  test("a studio list names its customer on every request, even when the tenant store names none", async () => {
    // Signed in, with no customer picked in the tenant store: the studio is the person's own
    // customer. api()'s own fallback would send no X-Tenant-Id at all here.
    useTenantStore.getState().clear();
    useAuthStore.getState().setSession(null, { id: PERSON, tenant_id: A, roles: ['farm:onboard'], email: 'm@example.test' });
    await api('/farm/anything');
    assert.equal(sent.at(-1).tenant, null, 'without the studio, no customer is named');
    sent.length = 0;
    const list = createSyncedList({
      kind: 'twins', base: '/farm/twins', field: 'twins', noun: 'twin', writes: 'create', versioned: true, saveDelayMs: 0,
      toWire: (t) => ({ id: t.id, name: t.name }),
      fromWire: (r) => (r && typeof r.id === 'string' ? { id: r.id, name: r.name } : null),
    });
    assert.equal(await list.ready(), true);
    assert.equal(list.apply([{ id: 't1', name: 'Barn' }]), true);
    assert.equal(await list.flush(), true);
    list.apply([{ id: 't1', name: 'Big barn' }]);
    assert.equal(await list.flush(), true);
    assert.deepEqual(sent.map((c) => [c.method, c.url]), [['GET', '/api/v1/farm/twins'], ['POST', '/api/v1/farm/twins'], ['PUT', '/api/v1/farm/twins/t1']]);
    assert.ok(sent.every((c) => c.tenant === A), JSON.stringify(sent.map((c) => c.tenant)));
    // The change names the version the server gave back for the first one.
    assert.equal(JSON.parse(sent[2].body).updatedAt, '2026-12-26T10:00:00.000001Z');
  });
});
