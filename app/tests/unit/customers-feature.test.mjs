// The customers module as the platform loads it: five routes, every one for staff only.
import test from 'node:test';
import assert from 'node:assert/strict';

// Loading the kit builds a database pool. Nothing here uses it: these settings point nowhere.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test', FARM_FEATURES_ONLY: 'customers' });
const { load, find, alertKinds, reportKinds, subscribers } = await import('../../api/v1/farm/features.mjs');
const ID = '3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b';

test('the platform loads it, and every route is for Report.Farm staff', async () => {
  const [f, ...rest] = await load();
  assert.deepEqual([f?.name, rest.length], ['customers', 0]);
  assert.deepEqual(f.routes.map((r) => `${r.method} ${r.path}`), [
    'GET /farm/customers', 'POST /farm/customers', 'POST /farm/customers/:accountId/setup-email',
    'POST /farm/customers/:accountId/suspend', 'POST /farm/customers/:accountId/reactivate']);
  for (const r of f.routes) assert.deepEqual([r.needs, r.capability], ['operator', null], r.path);
});

test('only a real account id reaches a route, and nothing deletes or rewrites an account', async () => {
  for (const what of ['setup-email', 'suspend', 'reactivate']) {
    assert.deepEqual((await find('POST', `/farm/customers/${ID}/${what}`))?.params, { accountId: ID }, what);
    for (const bad of ['not-an-id', 'demo-buyer', `${ID}x`, '', '..', "' OR 1=1"]) assert.equal(await find('POST', `/farm/customers/${bad}/${what}`), null, `${what} ${bad}`);
    for (const method of ['GET', 'PUT', 'DELETE']) assert.equal(await find(method, `/farm/customers/${ID}/${what}`), null, `${method} ${what}`);
  }
  for (const method of ['PUT', 'DELETE']) {
    assert.equal(await find(method, '/farm/customers'), null, method);
    assert.equal(await find(method, `/farm/customers/${ID}`), null, method);
  }
  assert.equal(await find('POST', `/farm/customers/${ID}/delete`), null);
});

test('it adds no workers, alerts, emails, events or reports', async () => {
  const [f] = await load();
  assert.deepEqual([f.workers ?? [], f.emails ?? {}, await alertKinds(), await reportKinds(), await subscribers()], [[], {}, {}, {}, []]);
});
