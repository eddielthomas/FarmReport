// Gateway relay rules: whose id goes out, which ids are accepted, and what the customer is told.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEADLINES, NOT_ANSWERING_MESSAGE, SCAN_UNKNOWN_MESSAGE, failureAnswer, idsIn, isStreamRefusal, plainSentence,
  refusalFrame, scanBody, unreachableAnswer, validId, withoutTenant, withoutTenantQuery,
} from '../../api/v1/farm/gateway/rules.mjs';

const ME = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';

test('every call has a deadline', () => {
  for (const k of ['callMs', 'streamConnectMs', 'streamIdleMs']) assert.ok(DEADLINES[k] > 0 && Number.isFinite(DEADLINES[k]), k);
});

test('the scan always carries the session customer, whatever the body says', () => {
  assert.deepEqual(scanBody({ aoi_id: 'a1', tenant_id: OTHER }, ME), { aoi_id: 'a1', tenant_id: ME });
  assert.deepEqual(scanBody({ tenantId: OTHER, 'tenant-id': OTHER, TENANT_ID: OTHER }, ME), { tenant_id: ME });
  assert.deepEqual(scanBody(null, ME), { tenant_id: ME });
  assert.deepEqual(scanBody([OTHER], ME), { tenant_id: ME });
});

test('customer keys are removed at any depth and under any common name', () => {
  const body = {
    aoi_id: 'a', signals: ['ndvi'], params: { tenant_id: OTHER, keep: 1 }, options: { tenantId: OTHER },
    tenant: OTHER, customer_id: OTHER, accountId: OTHER, org_id: OTHER, list: [{ Customer: OTHER, x: 2 }],
  };
  assert.deepEqual(scanBody(body, ME), { aoi_id: 'a', signals: ['ndvi'], params: { keep: 1 }, options: {}, list: [{ x: 2 }], tenant_id: ME });
  assert.doesNotMatch(JSON.stringify(scanBody(body, ME)), new RegExp(OTHER));
  // A __proto__ key in parsed JSON cannot smuggle anything through.
  const sneaky = JSON.parse(`{"__proto__":{"tenant_id":"${OTHER}"},"name":"x"}`);
  assert.deepEqual(scanBody(sneaky, ME), { name: 'x', tenant_id: ME });
});

test('other bodies lose any customer id and keep the rest', () => {
  assert.deepEqual(withoutTenant({ name: 'x', geom_geojson: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [0, 1], [0, 0]]] }, tenant_id: OTHER, tenantId: OTHER }),
    { name: 'x', geom_geojson: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [0, 1], [0, 0]]] } });
  assert.deepEqual(withoutTenant('text'), {});
  assert.deepEqual(withoutTenant({ meta: { tenant_id: OTHER } }), { meta: {} });
});

test('a query string loses any customer id', () => {
  assert.equal(withoutTenantQuery(`?bbox=1,2,3,4&tenant_id=${OTHER}&tenantId=${OTHER}&customer_id=${OTHER}&limit=5`), '?bbox=1%2C2%2C3%2C4&limit=5');
  assert.equal(withoutTenantQuery(`?tenant_id=${OTHER}`), '');
  assert.equal(withoutTenantQuery(''), '');
  assert.equal(withoutTenantQuery(undefined), '');
});

test('an AOI or job id must look like an id', () => {
  for (const ok of ['aoi-1', 'job_42', 'a.b:c', ME, 'x'.repeat(128)]) assert.ok(validId(ok), ok);
  for (const bad of ['', '.', '..', '../x', 'a/b', 'a\nevent: farm.complete', 'a b', 'x'.repeat(129), null, 5]) assert.ok(!validId(bad), String(bad));
});

test('the ids a gateway answer names are found, when they look like ids', () => {
  assert.deepEqual(idsIn(JSON.stringify({ aoi_id: 'a9' })), { aoi: 'a9', job: null });
  assert.deepEqual(idsIn(JSON.stringify({ jobId: 'j1', aoiId: 'a1' })), { aoi: 'a1', job: 'j1' });
  assert.deepEqual(idsIn(JSON.stringify({ job_id: 77 })), { aoi: null, job: '77' });
  assert.deepEqual(idsIn(JSON.stringify({ jobId: '../x' })), { aoi: null, job: null });
  assert.deepEqual(idsIn('not json'), { aoi: null, job: null });
});

test('a 4xx is passed on with its status and the gateway\'s own code', () => {
  assert.deepEqual(failureAnswer(422, JSON.stringify({ error: 'bbox_too_large', message: 'The area is over 0.25 degrees.' }), 'farm_signals'),
    { status: 422, body: { success: false, error: 'bbox_too_large', detail: 'The area is over 0.25 degrees.' } });
  assert.deepEqual(failureAnswer(404, JSON.stringify({ detail: 'unknown_aoi_or_no_bbox' }), 'farm_twins'),
    { status: 404, body: { success: false, error: 'unknown_aoi_or_no_bbox' } });
  assert.deepEqual(failureAnswer(429, 'slow down', 'farm_scan'), { status: 429, body: { success: false, error: 'farm_scan_rejected' } });
});

test('FastAPI validation messages are kept short and readable', () => {
  const r = failureAnswer(422, JSON.stringify({ detail: [{ loc: ['body', 'aoi_id'], msg: 'Field required' }, { msg: 'Input should be a valid list' }, { msg: 'x'.repeat(400) }] }), 'farm_scan');
  assert.equal(r.status, 422);
  assert.equal(r.body.error, 'farm_scan_rejected');
  assert.equal(r.body.detail, 'Field required; Input should be a valid list');
});

test('a 4xx that shows our insides is passed on without them', () => {
  const leaks = [
    'could not connect to server: Connection refused. Is the server running on host "10.0.0.5" and accepting TCP/IP connections on port 5432?',
    'could not connect to server at 10.1.2.3:5432 password=hunter2; Traceback (most recent call last): File "/srv/app/x.py"',
    'Job x not found in redis://:s3cret@10.0.0.9:6379/0 (tenant 11111111-aaaa)',
    `Tenant ${OTHER} has no such job`,
    'KeyError at line 12 of handler',
    'Not found at gateway-internal:8080',
    'Bearer token rejected',
    'two\nlines',
  ];
  for (const leak of leaks) {
    for (const key of ['detail', 'message', 'error']) {
      const r = failureAnswer(400, JSON.stringify({ [key]: leak }), 'farm_scan');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { success: false, error: 'farm_scan_rejected' }, `${key}: ${leak}`);
    }
  }
  // FastAPI msgs are checked one by one.
  const v = failureAnswer(422, JSON.stringify({ detail: [{ msg: 'Field required' }, { msg: 'value at /srv/app/x.py' }] }), 'farm_scan');
  assert.equal(v.body.detail, 'Field required');
});

test('only a short lower-case word passes as an error code', () => {
  for (const code of ['10.0.0.5:5432', 'Traceback', 'host.internal', 'a', 'x'.repeat(70)]) {
    assert.equal(failureAnswer(400, JSON.stringify({ error: code }), 'farm_job').body.error, 'farm_job_rejected', code);
  }
  assert.equal(failureAnswer(400, JSON.stringify({ code: 'job_expired' }), 'farm_job').body.error, 'job_expired');
});

test('a plain sentence is one line of plain words', () => {
  assert.equal(plainSentence('  The area is too large.  '), 'The area is too large.');
  assert.equal(plainSentence('bbox_too_large'), null); // a code, not a sentence
  assert.equal(plainSentence('<b>html</b>'), null);
  assert.equal(plainSentence(42), null);
});

test('a proxy\'s HTML page is not shown to the customer', () => {
  assert.deepEqual(failureAnswer(404, '<html><body>nginx</body></html>', 'vision_segment'),
    { status: 404, body: { success: false, error: 'vision_segment_rejected' } });
});

test('5xx and our own credential problems become a plain "not answering"', () => {
  for (const s of [500, 502, 503, 504, 401, 403, 407, 302, 0]) {
    const r = failureAnswer(s, JSON.stringify({ error: 'Traceback: psycopg2 at 10.0.0.5:5432' }), 'farm_scan');
    assert.equal(r.status, 502, String(s));
    assert.deepEqual(r.body, { success: false, error: 'gateway_not_answering', detail: NOT_ANSWERING_MESSAGE });
  }
});

test('unreachable and too slow say the same plain thing, except a scan that may have started', () => {
  assert.deepEqual(unreachableAnswer({ timedOut: true }), { status: 504, body: { success: false, error: 'gateway_not_answering', detail: NOT_ANSWERING_MESSAGE } });
  assert.equal(unreachableAnswer({ timedOut: false }).status, 502);
  assert.deepEqual(unreachableAnswer({ timedOut: true }, { scan: true }), { status: 504, body: { success: false, error: 'scan_status_unknown', detail: SCAN_UNKNOWN_MESSAGE } });
  // Never reached: it cannot have started, so "try again" is true.
  assert.equal(unreachableAnswer({ timedOut: false }, { scan: true }).body.error, 'gateway_not_answering');
});

test('a refused progress stream becomes one farm.error event; "later" answers do not', () => {
  for (const s of [400, 404, 410, 422]) assert.ok(isStreamRefusal(s), String(s));
  for (const s of [401, 403, 407, 408, 429, 500, 502, 200]) assert.ok(!isStreamRefusal(s), String(s));
  const f = refusalFrame(404, JSON.stringify({ error: 'unknown_job' }));
  assert.equal(f, `event: farm.error\ndata: ${JSON.stringify({ type: 'error', error: 'unknown_job', message: 'The scanning service has no record of this scan.', status: 404 })}\n\n`);
  const g = refusalFrame(422, JSON.stringify({ message: 'redis://10.0.0.9 down' }));
  assert.doesNotMatch(g, /redis|10\.0/);
  assert.match(g, /turned this scan down/);
});

test('a gateway code that reads as our insides is not passed on', async () => {
  const R = await import('../../api/v1/farm/gateway/rules.mjs');
  const a = R.failureAnswer(400, JSON.stringify({ error: 'postgres_password_authentication_failed_for_user_rwr' }), 'farm_scan');
  assert.equal(a.body.error, 'farm_scan_rejected');
  assert.equal(R.failureAnswer(422, JSON.stringify({ error: 'bbox_too_large' }), 'farm_scan').body.error, 'bbox_too_large');
  assert.match(R.refusalFrame(404, ''), /"status":404/);
});
