// Who counts as signed in, and what an unsigned caller can reach.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, login, raw, passToken } from './harness.mjs';

let ops, admin, pass;
before(async () => {
  await start();
  pass = await passToken();
  ops = await login('ops', 'acme-produce');
  admin = await login('admin', 'acme-produce');
});
after(stop);

describe('the site access pass is not a sign-in', () => {
  for (const path of ['/tenants/me/users', '/reports', '/gis/layers', '/farm/farms']) {
    test(path, async () => {
      const r = await raw('GET', path, { token: pass, pass, tenant: ops.tenant });
      assert.equal(r.status, 401, r.text);
    });
  }
});

describe('a token must name its customer', () => {
  test('a token with no customer cannot pick one by header', async () => {
    const { sign } = await import('../../api/v1/middleware/auth.mjs');
    const token = sign({ sub: ops.id, email: 'x@y.z', roles: ['farm:view'] });
    assert.equal((await raw('GET', '/farm/farms', { token, pass, tenant: ops.tenant })).status, 403);
  });
  test('a token with no user is refused', async () => {
    const { sign } = await import('../../api/v1/middleware/auth.mjs');
    const token = sign({ tenant_id: ops.tenant, roles: ['farm:view'] });
    assert.equal((await raw('GET', '/farm/farms', { token, pass })).status, 401);
  });
  test('a normal sign-in still works', async () => assert.equal((await ops.get('/farm/farms')).status, 200));
});

describe('older /api routes need a platform administrator', () => {
  const routes = [
    ['GET', '/api/detections'], ['PATCH', '/api/detections/1/review'], ['POST', '/api/detections/1/notes'],
    ['POST', '/api/harvest/refresh'], ['GET', '/api/harvest/jobs/00000000-0000-4000-8000-000000000000/events'],
    ['GET', '/api/leaks/by-bbox?bbox=-95,29,-94,30'], ['GET', '/api/sub-projects'], ['GET', '/api/sub-projects/676251/metrics'],
  ];
  for (const [method, path] of routes) {
    test(`${method} ${path}`, async () => {
      const body = method === 'GET' ? undefined : {};
      assert.equal((await raw(method, path, { body, pass })).status, 401, 'anonymous');
      assert.equal((await raw(method, path, { body, token: pass, pass })).status, 401, 'access pass');
      assert.equal((await raw(method, path, { body, token: ops.token, pass })).status, 403, 'customer user');
    });
  }
  test('an administrator gets past the check', async () => {
    const r = await raw('GET', '/api/detections', { token: admin.token, pass });
    assert.ok(![401, 403].includes(r.status), String(r.status));
  });
  test('health checks stay open', async () => assert.equal((await raw('GET', '/healthz')).status, 200));
});
