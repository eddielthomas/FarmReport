// The loader's rules for a feature's routes (api/v1/farm/features.mjs `check`), above all
// `portability`: a person's own data with no capability. It must not become a way round a
// paid capability, so the loader refuses it on anything but a route that only reads the
// caller's own data at /farm/<feature>/mine, with nothing in the address to choose.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

// Loading the platform builds a database pool. Nothing here uses it: these settings point nowhere.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const { check, run } = await import('../../api/v1/farm/features.mjs');

const handler = async () => {};
const feature = (...routes) => ({ name: 'my-feature', routes });
const own = (over = {}) => ({ method: 'GET', path: '/farm/my-feature/mine', portability: true, reading: true, needs: 'view', handler, ...over });
const refused = (route, why) => assert.throws(() => check('my-feature', feature(route)), why);

describe('portability routes: a person\'s own data, no capability', () => {
  test('allowed: GET, reading, no capability, at /farm/<feature>/mine or under it', () => {
    const f = check('my-feature', feature(own(), own({ path: '/farm/my-feature/mine/builds.csv' }), own({ needs: 'owner' })));
    assert.deepEqual(f.routes.map((r) => [r.path, r.capability, r.reading, r.portability]), [
      ['/farm/my-feature/mine', null, true, true], ['/farm/my-feature/mine/builds.csv', null, true, true], ['/farm/my-feature/mine', null, true, true]]);
  });
  test('refused on a route that changes anything', () => {
    for (const method of ['POST', 'PUT', 'DELETE']) refused(own({ method }), /only reads/);
  });
  test('refused unless marked as reading', () => {
    refused(own({ reading: false }), /only reads/);
    refused(own({ reading: undefined }), /only reads/);
  });
  test('refused with a capability: it is not a way to mark a paid route', () => {
    refused(own({ capability: 'twin-objects' }), /names no capability/);
  });
  test('refused for staff only: it is for people in the account', () => {
    refused(own({ needs: 'operator' }), /people in the account/);
  });
  test('refused anywhere but the feature\'s own /mine: not someone else\'s data, nothing to choose', () => {
    for (const path of [
      '/farm/my-feature', '/farm/my-feature/all', '/farm/my-feature/minefield', '/farm/my-feature/x/mine',
      '/farm/other-feature/mine', '/farm/farms/:farmId/my-feature/mine', '/farm/my-feature/mine/:id', '/farm/my-feature/mine/:file(slug)',
      '/farm/my-feature/mine/',
    ]) refused(own({ path }), /mine or under it/);
  });
  test('only `true`: a stray value is refused rather than read as yes', () => {
    for (const portability of ['yes', 1, {}]) refused(own({ portability }), /must be true/);
  });
  test('without portability, a route with no capability is still for owners and staff only', () => {
    refused(own({ portability: undefined }), /needs a capability/);
    refused(own({ portability: false }), /needs a capability/);
    assert.equal(check('my-feature', feature(own({ portability: undefined, needs: 'owner' }))).routes[0].portability, false);
  });
});

describe('a portability route needs a signed-in person', () => {
  const route = check('my-feature', feature(own({ handler: async (_q, res) => { res.ran = true; } }))).routes[0];
  const reply = () => {
    const res = { status: null, body: null };
    res.writeHead = (status) => { res.status = status; };
    res.setHeader = () => {};
    res.end = (body) => { res.body = body ? JSON.parse(String(body)) : null; };
    return res;
  };
  const tenant = { id: 'aaaaaaaa-0000-4000-8000-000000000001' };
  test('no person id in the sign-in: refused before the handler runs', async () => {
    for (const sub of [undefined, '', 'u-2', 'not-a-uuid']) {
      const res = reply();
      await run({ method: 'GET', url: '/farm/my-feature/mine', tenant, user: { sub, tenant_id: tenant.id, roles: ['farm:view'] } }, res, { route, params: {} });
      assert.deepEqual([res.status, res.body?.error, res.ran], [403, 'signed_in_person_required', undefined], String(sub));
    }
  });
  test('a person in the account: the handler runs', async () => {
    const res = reply();
    await run({ method: 'GET', url: '/farm/my-feature/mine', tenant, user: { sub: 'bbbbbbbb-0000-4000-8000-000000000002', tenant_id: tenant.id, roles: ['farm:view'] } }, res, { route, params: {} });
    assert.equal(res.ran, true);
  });
});
