// Certainty labels as the platform loads them: one reading route, and an access check
// that cannot be asked is an error to retry, never "not in your plan".
import test from 'node:test';
import assert from 'node:assert/strict';

// Loading the kit builds a database pool. These settings point nowhere, so the access
// check fails exactly as it does when the database cannot be reached.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test', FARM_FEATURES_ONLY: 'certainty-labels' });
const { load, find, alertKinds, reportKinds, subscribers } = await import('../../api/v1/farm/features.mjs');
const FARM = '3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b';
const TENANT = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

const answer = () => {
  const res = { status: null, body: null };
  res.writeHead = (code) => { res.status = code; return res; };
  res.setHeader = () => {};
  res.end = (b) => { res.body = b ? JSON.parse(String(b)) : null; };
  return res;
};

test('the platform loads it: one route, for everyone in the account, that keeps reading while paused', async () => {
  const [f, ...rest] = await load();
  assert.deepEqual([f?.name, rest.length], ['certainty-labels', 0]);
  assert.deepEqual(f.routes.map((r) => [r.method, r.path, r.capability, r.reading, r.needs]),
    [['GET', '/farm/farms/:farmId/certainty-labels/:kind(slug)', 'certainty-labels', true, 'view']]);
  assert.deepEqual([f.workers ?? [], f.emails ?? {}, await alertKinds(), await reportKinds(), await subscribers()], [[], {}, {}, {}, []]);
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal(await find(method, `/farm/farms/${FARM}/certainty-labels/greenness`), null, method);
});

test('when the access check cannot be asked, every kind answers 503 so the panel says to reload', async () => {
  for (const kind of ['greenness', 'forecast', 'land']) {
    const hit = await find('GET', `/farm/farms/${FARM}/certainty-labels/${kind}`);
    assert.ok(hit, kind);
    const res = answer();
    await hit.route.handler({ tenant: { id: TENANT }, user: { sub: null, roles: [] } }, res, hit.params);
    assert.deepEqual([res.status, res.body?.error, res.body?.available], [503, 'check_failed', undefined], kind);
  }
});

test('an unknown kind is refused before anything is asked', async () => {
  const hit = await find('GET', `/farm/farms/${FARM}/certainty-labels/soil`);
  const res = answer();
  await hit.route.handler({ tenant: { id: TENANT }, user: { sub: null, roles: [] } }, res, hit.params);
  assert.deepEqual([res.status, res.body?.error], [400, 'unknown_kind']);
});
