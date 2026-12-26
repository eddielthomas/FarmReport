// The orchard module as the platform loads it: one route, and it only reads.
import test from 'node:test';
import assert from 'node:assert/strict';

// Loading the kit builds a database pool. Nothing here uses it: these settings point nowhere.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test', FARM_FEATURES_ONLY: 'orchard' });
const { load, find, alertKinds, reportKinds, subscribers } = await import('../../api/v1/farm/features.mjs');
const FARM = '3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b';

test('the platform loads it, with one route that only reads', async () => {
  const [f, ...rest] = await load();
  assert.deepEqual([f?.name, rest.length, f?.routes.length], ['orchard', 0, 1]);
  const [r] = f.routes;
  assert.deepEqual([r.method, r.path, r.capability, r.reading, r.needs], ['GET', '/farm/farms/:farmId/orchard', 'orchard', true, 'view']);
});

test('only GET with a real farm id reaches it', async () => {
  assert.deepEqual((await find('GET', `/farm/farms/${FARM}/orchard`))?.params, { farmId: FARM });
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal(await find(method, `/farm/farms/${FARM}/orchard`), null, method);
  for (const bad of ['not-an-id', `${FARM}x`, '', '..', "' OR 1=1"]) assert.equal(await find('GET', `/farm/farms/${bad}/orchard`), null, bad);
  assert.equal(await find('GET', `/farm/farms/${FARM}/orchard/more`), null);
});

test('it adds no workers, alerts, emails, events or reports', async () => {
  const [f] = await load();
  assert.deepEqual([f.workers, f.emails, f.on, f.alertKinds, f.reports], [undefined, undefined, undefined, undefined, undefined]);
  assert.deepEqual([await alertKinds(), await reportKinds(), await subscribers()], [{}, {}, []]);
});
