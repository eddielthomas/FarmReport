// RF2 gateway twin checks (farm/gateway/twins-check.mjs), ported from the kit's gateway.py.
// Made-up AOIs and projects only.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  TWIN_MAX_BYTES, TWIN_SCHEMA, REFUSALS, checkTwin, inventoryOf, isJsonType, validAoi, validProject,
} from '../../api/v1/farm/gateway/twins-check.mjs';

const AOI = 'aoi-test-1'; const PROJECT = 'farm:test-project';
const twin = (over = {}) => ({ schema: TWIN_SCHEMA, active: true, aoiId: AOI, projectId: PROJECT, signals: [{}, {}], rasters: [{ id: 'r1' }], orbiters: [], ...over });
const answer = (body, over = {}) => ({
  status: 200, contentType: 'application/json', aoiId: AOI, projectId: PROJECT,
  bytes: typeof body === 'string' ? body : JSON.stringify(body), ...over,
});
const reason = (a) => checkTwin(a).reason;

describe('a twin that passes', () => {
  test('gives inventory only: counts of signals, rasters and orbiters', () => {
    const r = checkTwin(answer(twin()));
    assert.deepEqual(r, { ok: true, aoiId: AOI, projectId: PROJECT, inventory: { signals: 2, rasters: 1, orbiters: 0, repeatedRasters: 0 } });
  });
  test('a Buffer body and a charset in the content type are fine', () => {
    assert.equal(checkTwin(answer(twin(), { bytes: Buffer.from(JSON.stringify(twin())), contentType: 'Application/JSON; charset=utf-8' })).ok, true);
  });
  test('a list the twin does not carry is null, never 0; an empty list is 0', () => {
    const r = checkTwin(answer(twin({ signals: undefined, rasters: [], orbiters: 'many' })));
    assert.deepEqual(r.inventory, { signals: null, rasters: 0, orbiters: null, repeatedRasters: 0 });
    assert.deepEqual(inventoryOf({}), { signals: null, rasters: null, orbiters: null, repeatedRasters: null });
  });
  test('a scene listed twice is counted as listed, and the repeat is said', () => {
    const r = checkTwin(answer(twin({ rasters: [{ id: 's1' }, { id: 's1' }, { sceneId: 's2' }, { id: 's3' }, {}] })));
    assert.deepEqual([r.inventory.rasters, r.inventory.repeatedRasters], [5, 1]);
  });
  test('a number project id from the gateway is compared as text, as the kit does', () => {
    assert.equal(checkTwin(answer(twin({ projectId: 42 }), { projectId: '42' })).ok, true);
  });
  test('nothing of the twin but the counts comes back', () => {
    const r = checkTwin(answer(twin({ geometry: { type: 'Polygon', coordinates: [[[1, 2]]] }, name: 'North' })));
    assert.deepEqual(Object.keys(r).sort(), ['aoiId', 'inventory', 'ok', 'projectId']);
    assert.doesNotMatch(JSON.stringify(r), /Polygon|North/);
  });
});

describe('what is refused', () => {
  test('a redirect, whether seen as a status or by the transport', () => {
    for (const s of [301, 302, 303, 307, 308]) assert.equal(reason(answer(twin(), { status: s })), 'redirect', String(s));
    assert.equal(reason(answer(twin(), { redirected: true })), 'redirect');
  });
  test('anything but 200', () => {
    assert.equal(reason(answer(twin(), { status: 404 })), 'not_found');
    for (const s of [201, 202, 204, 400, 401, 403, 422, 500, 503, 0, undefined]) assert.equal(reason(answer(twin(), { status: s })), 'upstream_refused', String(s));
  });
  test('a content type that is not JSON', () => {
    for (const ct of ['text/html', 'text/plain', 'application/json-seq', 'application/jsonp', '', null, undefined]) {
      assert.equal(reason(answer(twin(), { contentType: ct })), 'not_json', String(ct));
    }
    assert.equal(isJsonType('application/json'), true);
  });
  test('more than 4 MB, and exactly 4 MB is allowed', () => {
    const pad = (n) => { const base = JSON.stringify(twin({ pad: '' })); return JSON.stringify(twin({ pad: 'x'.repeat(n - base.length) })); };
    assert.equal(Buffer.byteLength(pad(TWIN_MAX_BYTES)), TWIN_MAX_BYTES);
    assert.equal(checkTwin(answer(pad(TWIN_MAX_BYTES))).ok, true);
    assert.equal(reason(answer(pad(TWIN_MAX_BYTES + 1))), 'too_large');
  });
  test('a malformed payload', () => {
    for (const b of ['{not json', '', '[]', 'null', '7', '"twin"', '[{"schema":"farm.twin.v1"}]']) assert.equal(reason(answer(b)), 'malformed', b);
  });
  test('the wrong schema, or a twin that is not active', () => {
    for (const s of ['farm.twin.v2', 'farm.signal.v1', undefined, null, 1]) assert.equal(reason(answer(twin({ schema: s }))), 'wrong_schema', String(s));
    for (const a of [false, 'true', 1, null, undefined]) assert.equal(reason(answer(twin({ active: a }))), 'inactive', String(a));
  });
  test('another AOI, or another project', () => {
    for (const a of ['aoi-test-2', 'AOI-TEST-1', '', null, undefined]) assert.equal(reason(answer(twin({ aoiId: a }))), 'wrong_aoi', String(a));
    for (const p of ['farm:other', '', null, undefined, ['farm:test-project'], { id: PROJECT }]) assert.equal(reason(answer(twin({ projectId: p }))), 'wrong_project', JSON.stringify(p));
  });
  test('an AOI or project asked for that is not an id is refused before anything else', () => {
    for (const a of ['', '..', 'a/b', 'a b', 'a.b', 'a:b', 'a\nb', null, 7, 'x'.repeat(129)]) assert.equal(reason(answer(twin(), { aoiId: a })), 'bad_request', String(a));
    for (const p of ['', ' farm', 'a\nb', null, 7]) assert.equal(reason(answer(twin(), { projectId: p })), 'bad_request', String(p));
    assert.equal(validAoi(AOI), true); assert.equal(validProject(PROJECT), true);
  });
  test('every reason has words', () => {
    for (const r of ['bad_request', 'redirect', 'not_found', 'upstream_refused', 'not_json', 'too_large', 'malformed', 'wrong_schema', 'inactive', 'wrong_aoi', 'wrong_project']) {
      assert.ok(Object.hasOwn(REFUSALS, r), r);
    }
  });
});
