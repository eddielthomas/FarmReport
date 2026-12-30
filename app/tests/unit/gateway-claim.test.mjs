// The signed customer claim the gateway checks on /api/farm/*. The expected values were
// made with the gateway's own Python reference (hmac + hashlib), not with this code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { claimHeaders, claimKey, signedPath, withoutProjectQuery } from '../../api/v1/farm/gateway/claim.mjs';

const T = '3f1c2e9a-0b7d-4c1e-9a55-1d2e3f4a5b6c';
const KEY = 'unit-claim-key-é';            // non-ASCII on purpose: the key is used as UTF-8 bytes
const NOW = 1766400000 * 1000 + 999;     // seconds are floored

test('matches the gateway reference for a scan', () => {
  assert.deepEqual(claimHeaders({ tenant: T, method: 'post', path: '/api/farm/scan', key: KEY, now: NOW }), {
    'x-farm-tenant': T,
    'x-farm-claim': 'v1:1766400000:87623c570059b9c594f9d25c751be02fae3aebe3ce63a1737628dcf6349b97b5',
  });
});

test('matches the gateway reference for the events stream', () => {
  const h = claimHeaders({ tenant: T, method: 'GET', path: '/api/farm/jobs/job-1/events', key: KEY, now: NOW });
  assert.equal(h['x-farm-claim'], 'v1:1766400000:3f4aa104734eb7d80ca836fa98abbcca007baee5a02e86ae101a62025d6dec66');
});

test('the query string is not signed', () => {
  assert.equal(signedPath('/api/farm/signals-by-bbox?bbox=1,2,3,4'), '/api/farm/signals-by-bbox');
  const a = claimHeaders({ tenant: T, method: 'GET', path: '/api/farm/signals-by-bbox?bbox=1,2,3,4', key: KEY, now: NOW });
  const b = claimHeaders({ tenant: T, method: 'GET', path: '/api/farm/signals-by-bbox', key: KEY, now: NOW });
  assert.deepEqual(a, b);
});

test('off without a key, and never on routes outside /api/farm/', () => {
  assert.deepEqual(claimHeaders({ tenant: T, method: 'GET', path: '/api/farm/twins/a', key: '', now: NOW }), {});
  assert.deepEqual(claimHeaders({ tenant: T, method: 'POST', path: '/api/gis/parcel', key: KEY, now: NOW }), {});
  assert.deepEqual(claimHeaders({ tenant: T, method: 'POST', path: '/api/aoi/from-geom', key: KEY, now: NOW }), {});
  assert.equal(claimKey({}), '');
});

test('refuses to sign without a valid customer id', () => {
  for (const tenant of [null, undefined, '', '-starts-badly', 'has space', 'x'.repeat(81)]) {
    assert.throws(() => claimHeaders({ tenant, method: 'GET', path: '/api/farm/jobs/j', key: KEY, now: NOW }), /no valid customer id/);
  }
});

test('project_id never reaches the gateway', () => {
  assert.equal(withoutProjectQuery('?bbox=1,2,3,4&project_id=farm:other&projectId=x&Project-Id=y&limit=5'), '?bbox=1%2C2%2C3%2C4&limit=5');
  assert.equal(withoutProjectQuery('?project_id=a'), '');
  assert.equal(withoutProjectQuery(''), '');
});
