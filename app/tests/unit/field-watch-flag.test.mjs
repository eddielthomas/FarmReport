// With FARM_RF2 off, FieldWatch and PersistenceIQ add no route, and their handlers
// answer 404 without touching the database.
import test from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
// The kit opens no connection on import, but wants settings; these point nowhere.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGPASSWORD: 'none', PGDATABASE: 'nothing_test' });
const fw = await import('../../api/v1/farm/features/field-watch/feature.mjs');
const pi = await import('../../api/v1/farm/features/persistence-iq/feature.mjs');

const fakeRes = () => {
  const r = { status: null, body: '', headers: {} };
  r.writeHead = (s, h) => { r.status = s; Object.assign(r.headers, h ?? {}); return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.end = (b) => { r.body += b ?? ''; r.ended = true; };
  r.write = (b) => { r.body += b; };
  Object.defineProperty(r, 'statusCode', { set(v) { r.status = v; }, get() { return r.status; } });
  return r;
};
// Any use of the database would fail loudly.
const req = { url: '/x', tenant: { get id() { throw new Error('the database was asked'); } } };

test('no routes are added while FARM_RF2 is off', () => {
  assert.deepEqual([fw.default.name, fw.default.routes.length], ['field-watch', 0]);
  assert.deepEqual([pi.default.name, pi.default.routes.length], ['persistence-iq', 0]);
  assert.equal(fw.routes.length, 2);
  assert.equal(pi.routes.length, 1);
});

test('every handler answers 404 while FARM_RF2 is off', async () => {
  for (const r of [...fw.routes, ...pi.routes]) {
    const res = fakeRes();
    await r.handler(req, res, { farmId: '00000000-0000-4000-8000-000000000001', zoneId: '00000000-0000-4000-8000-000000000002' });
    assert.equal(res.status, 404, r.path);
  }
});

test('the routes only read, and anyone in the account may read them', () => {
  for (const r of [...fw.routes, ...pi.routes]) assert.deepEqual([r.method, r.reading, r.needs], ['GET', true, 'view'], r.path);
});
