// Find my farm's address lookup (api/v1/farm/geocoder.mjs): where lookups go, what input is
// accepted, the per-account limit, the short cache, and the public server's one a second.
// No network: every call goes to a stand-in fetch.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  geocoderMode, geocoderBase, geocoderStartupProblems, publicUserAgent, checkQuery, checkPoint, upstreamUrl,
  trimPlace, makeCache, makeLimiter, makeSpacer, makeGeocoder, addressRule, PUBLIC_NOMINATIM, LIMITS, UNCONFIGURED_MESSAGE,
} from '../../api/v1/farm/geocoder.mjs';
import { startupProblems, DEV_ONLY } from '../../api/v1/lib/hardening.mjs';

const clock = () => { let t = 1_000_000; return { now: () => t, sleep: async (ms) => { t += ms; }, tick: (ms) => { t += ms; } }; };
const PLACE = [{ display_name: 'Farm Lane, Ames, Iowa', lat: '42.03', lon: '-93.62', boundingbox: ['42.02', '42.04', '-93.63', '-93.61'],
  geojson: { type: 'Polygon', coordinates: [[[-93.63, 42.02], [-93.61, 42.02], [-93.61, 42.04], [-93.63, 42.02]]] }, osm_id: 1, licence: 'x', extratags: { a: 1 } }];
function stand(answer = () => ({ status: 200, body: PLACE })) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: new URL(url), init });
    const a = answer(url);
    if (a instanceof Error) throw a;
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status });
  };
  return { calls, fetchImpl };
}

describe('where lookups go', () => {
  test('our own server whenever NOMINATIM_URL is set, in every environment', () => {
    for (const NODE_ENV of ['production', 'development', 'test', undefined]) {
      const m = geocoderMode({ NODE_ENV, NOMINATIM_URL: 'http://nominatim:8080/', NOMINATIM_PUBLIC_FALLBACK: '1' });
      assert.deepEqual([m.mode, m.base], ['own', 'http://nominatim:8080'], String(NODE_ENV));
    }
    assert.equal(geocoderBase('https://geo.internal/nominatim/'), 'https://geo.internal/nominatim');
  });
  test('the public server only in development, and only when asked for', () => {
    assert.equal(geocoderMode({ NODE_ENV: 'development', NOMINATIM_PUBLIC_FALLBACK: '1' }).base, PUBLIC_NOMINATIM);
    assert.equal(geocoderMode({ NODE_ENV: 'development' }).mode, 'off');
    assert.equal(geocoderMode({ NODE_ENV: 'development', NOMINATIM_PUBLIC_FALLBACK: '0' }).mode, 'off');
    for (const NODE_ENV of ['production', 'test', 'staging', undefined]) {
      assert.equal(geocoderMode({ NODE_ENV, NOMINATIM_PUBLIC_FALLBACK: '1' }).mode, 'off', String(NODE_ENV));
    }
  });
  test('a bad address is not used', () => {
    for (const v of ['nominatim:8080', 'ftp://x', 'http://x/?a=1', 'http://u:p@x', '', '  ']) assert.equal(geocoderBase(v), null, v);
    assert.equal(geocoderMode({ NODE_ENV: 'production', NOMINATIM_URL: 'nominatim' }).mode, 'off');
  });
  test('the public server is told who we are, from a setting; no contact is written in code', () => {
    assert.equal(publicUserAgent({}), 'Report.Farm development');
    assert.equal(publicUserAgent({ NOMINATIM_CONTACT: 'https://report.farm/contact' }), 'Report.Farm development (https://report.farm/contact)');
    assert.doesNotMatch(publicUserAgent({ NOMINATIM_CONTACT: 'a\nb' }), /\n/);
  });
});

describe('at start', () => {
  test('production: the public fallback switch stops the server', () => {
    assert.ok(Object.hasOwn(DEV_ONLY, 'NOMINATIM_PUBLIC_FALLBACK'));
    const env = { NODE_ENV: 'production', APP_ORIGIN: 'https://a.farm', OIDC_ISSUER_URL: 'https://auth.a.farm/realms/x', NOMINATIM_PUBLIC_FALLBACK: '1' };
    assert.match(startupProblems(env).errors.join(), /development-only settings.*NOMINATIM_PUBLIC_FALLBACK/);
    assert.doesNotMatch(startupProblems({ ...env, NOMINATIM_PUBLIC_FALLBACK: '0' }).errors.join(), /NOMINATIM/);
  });
  test('production: pointing NOMINATIM_URL at the public server is refused, a bad address too', () => {
    assert.match(geocoderStartupProblems({ NODE_ENV: 'production', NOMINATIM_URL: 'https://nominatim.openstreetmap.org' }).errors.join(), /public server/);
    assert.match(geocoderStartupProblems({ NODE_ENV: 'production', NOMINATIM_URL: 'nominatim:8080' }).errors.join(), /NOMINATIM_URL must be/);
    assert.deepEqual(geocoderStartupProblems({ NODE_ENV: 'production', NOMINATIM_URL: 'http://nominatim:8080' }), { errors: [], warnings: [] });
  });
  test('production without a geocoder starts, and says what is off', () => {
    const p = geocoderStartupProblems({ NODE_ENV: 'production' });
    assert.deepEqual(p.errors, []);
    assert.match(p.warnings.join(), /NOMINATIM_URL is not set: .*address search is off.*pin/);
  });
  test('development with the public server and no contact: a warning, never a value', () => {
    const p = geocoderStartupProblems({ NODE_ENV: 'development', NOMINATIM_PUBLIC_FALLBACK: '1' });
    assert.match(p.warnings.join(), /set NOMINATIM_CONTACT/);
    assert.deepEqual(geocoderStartupProblems({ NODE_ENV: 'development', NOMINATIM_PUBLIC_FALLBACK: '1', NOMINATIM_CONTACT: 'x@y.z' }).warnings, []);
    assert.deepEqual(geocoderStartupProblems({ NODE_ENV: 'development' }), { errors: [], warnings: [] });
  });
});

describe('what is accepted', () => {
  test('an address: trimmed, spaces folded, 2 to 200 characters, no control characters', () => {
    assert.deepEqual(checkQuery('  1200  County Road 14,\tFresno '), { ok: true, q: '1200 County Road 14, Fresno' });
    for (const [v, e] of [[null, 'geo_missing_q'], ['', 'geo_missing_q'], [' a ', 'geo_missing_q'], ['x'.repeat(201), 'geo_q_too_long'], ['farm\u0000road', 'geo_bad_q'], ['a\u007fb', 'geo_bad_q']]) {
      assert.equal(checkQuery(v).error, e, JSON.stringify(v));
    }
    assert.equal(checkQuery('x'.repeat(200)).ok, true);
  });
  test('a point: plain decimal numbers in range, rounded to six places', () => {
    assert.deepEqual(checkPoint('41.6000004', '-93.6'), { ok: true, lat: 41.6, lon: -93.6 });
    assert.deepEqual(checkPoint(' 90 ', '-180'), { ok: true, lat: 90, lon: -180 });
    for (const [a, b] of [['91', '0'], ['0', '180.5'], ['1e1', '0'], ['0x10', '0'], ['', '1'], [null, null], ['NaN', '0'], ['Infinity', '0'], ['4,5', '0'], ['1', '2&format=xml']]) {
      assert.equal(checkPoint(a, b).ok, false, `${a},${b}`);
    }
  });
  test('only fixed parameters and the checked input go to the geocoder', () => {
    const s = new URL(upstreamUrl('http://n:8080', { kind: 'search', q: 'Ames & co?format=xml' }));
    assert.equal(s.pathname, '/search');
    assert.deepEqual([...s.searchParams.keys()].sort(), ['addressdetails', 'format', 'limit', 'polygon_geojson', 'q']);
    assert.equal(s.searchParams.get('q'), 'Ames & co?format=xml');
    assert.equal(s.searchParams.get('format'), 'jsonv2');
    const r = new URL(upstreamUrl('http://n:8080/base', { kind: 'reverse', lat: 41.6, lon: -93.6 }));
    assert.equal(r.pathname, '/base/reverse');
    assert.deepEqual([r.searchParams.get('lat'), r.searchParams.get('lon')], ['41.6', '-93.6']);
  });
  test('only what Find my farm uses comes back', () => {
    const p = trimPlace(PLACE, 'search');
    assert.deepEqual(Object.keys(p).sort(), ['boundingbox', 'display_name', 'geojson', 'lat', 'lon']);
    assert.equal(trimPlace([], 'search'), null);
    assert.equal(trimPlace({ error: 'Unable to geocode' }, 'reverse'), null);
    assert.equal(trimPlace({ display_name: 'x' }, 'reverse'), null, 'no point and no outline is no place');
    assert.equal(trimPlace({ lat: 'x', lon: '1' }, 'reverse'), null);
  });
});

describe('the cache, the limit and the spacing', () => {
  test('the cache forgets after its time, and the oldest goes first when full', () => {
    const c = clock(); const cache = makeCache({ ttlMs: 1000, max: 2, now: c.now });
    cache.set('a', 1); cache.set('b', 2); cache.set('c', 3);
    assert.equal(cache.get('a'), undefined);
    assert.equal(cache.get('c'), 3);
    c.tick(1000);
    assert.equal(cache.get('c'), undefined);
    cache.set('n', null);
    assert.equal(cache.get('n'), null, 'no place is an answer too');
  });
  test('each account gets its own lookups a minute', () => {
    const c = clock(); const lim = makeLimiter({ perMinute: 3, now: c.now });
    for (let i = 0; i < 3; i++) assert.equal(lim('a').ok, true);
    const r = lim('a');
    assert.equal(r.ok, false);
    assert.ok(r.retryAfter >= 1 && r.retryAfter <= 60);
    assert.equal(lim('b').ok, true, 'another account is not held up');
    c.tick(60_001);
    assert.equal(lim('a').ok, true);
  });
  test('the public server: one call a second for the whole app; a long queue is refused', async () => {
    const c = clock(); const space = makeSpacer({ gapMs: 1000, maxWaitMs: 2500, now: c.now, sleep: c.sleep });
    const at = [];
    for (let i = 0; i < 3; i++) { assert.equal(await space(), true); at.push(c.now()); }
    assert.deepEqual(at.map((t) => t - at[0]), [0, 1000, 2000]);
    // Several at once: the ones that would wait too long are refused, not queued.
    const q = clock(); const s2 = makeSpacer({ gapMs: 1000, maxWaitMs: 2500, now: q.now, sleep: async () => {} });
    const results = await Promise.all([s2(), s2(), s2(), s2(), s2()]);
    assert.deepEqual(results, [true, true, true, false, false]);
  });
});

describe('a lookup', () => {
  const own = { NODE_ENV: 'production', NOMINATIM_URL: 'http://nominatim:8080' };
  const IN = { area: async () => true };   // every point inside the account's area
  test('off: a 503 with words for people, and nothing is sent', async () => {
    const s = stand(); const g = makeGeocoder({ env: { NODE_ENV: 'production' }, fetchImpl: s.fetchImpl });
    const r = await g.lookup('t1', { kind: 'search', q: 'Ames' });
    assert.equal(r.status, 503);
    assert.equal(r.body.error, 'geocoder_unconfigured');
    assert.equal(r.body.message, UNCONFIGURED_MESSAGE);
    assert.match(r.body.message, /Drop a pin/);
    assert.equal(s.calls.length, 0);
  });
  test('own server: asked once, the answer trimmed and kept for the same account', async () => {
    const s = stand(); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    const a = await g.lookup('t1', { kind: 'search', q: 'Ames Iowa' }, IN);
    assert.equal(a.status, 200);
    assert.equal(a.body.data.place.display_name, 'Farm Lane, Ames, Iowa');
    assert.equal(a.body.data.place.osm_id, undefined);
    const b = await g.lookup('t1', { kind: 'search', q: 'AMES IOWA' }, IN);
    assert.equal(b.body.data.cached, true);
    assert.equal(s.calls.length, 1);
    assert.equal(s.calls[0].url.origin, 'http://nominatim:8080');
    assert.equal(s.calls[0].init.headers['user-agent'], 'Report.Farm');
    await g.lookup('t2', { kind: 'search', q: 'Ames Iowa' });
    assert.equal(s.calls.length, 2, 'another account does not see this account\'s cache');
  });
  test('nothing about the visitor goes out: no cookie, no sign-in, no address', async () => {
    const s = stand(); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    await g.lookup('t1', { kind: 'reverse', lat: 41.6, lon: -93.6 }, IN);
    assert.deepEqual(Object.keys(s.calls[0].init.headers).sort(), ['accept', 'user-agent']);
  });
  test('over the limit: 429 with when to try again, and nothing is sent', async () => {
    const s = stand(); const g = makeGeocoder({ env: { ...own, NOMINATIM_PER_MINUTE: '2' }, fetchImpl: s.fetchImpl });
    await g.lookup('t1', { kind: 'search', q: 'one' });
    await g.lookup('t1', { kind: 'search', q: 'two' });
    const r = await g.lookup('t1', { kind: 'search', q: 'three' });
    assert.equal(r.status, 429);
    assert.equal(r.body.error, 'geo_rate_limited');
    assert.ok(r.body.retry_after >= 1);
    assert.equal(s.calls.length, 2);
    assert.equal((await g.lookup('t1', { kind: 'search', q: 'one' })).status, 200, 'a cached answer costs nothing');
  });
  test('the geocoder failing, slow, too large or not JSON: 502, not kept, nothing internal said', async () => {
    for (const bad of [{ status: 500, body: 'boom at /var/lib' }, { status: 200, body: 'not json' }, new Error('ECONNREFUSED 10.0.0.5'),
      { status: 200, body: 'x'.repeat(LIMITS.bodyMax + 10) }]) {
      const s = stand(() => bad); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
      const r = await g.lookup('t1', { kind: 'search', q: 'Ames' });
      assert.equal(r.status, 502);
      assert.equal(r.body.error, 'geocoder_unavailable');
      assert.doesNotMatch(JSON.stringify(r.body), /var\/lib|10\.0\.0\.5|boom/);
      assert.equal(g.cache.size, 0);
    }
  });
  test('no place found is an answer (null), and is kept', async () => {
    const s = stand(() => ({ status: 200, body: { error: 'Unable to geocode' } })); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    const r = await g.lookup('t1', { kind: 'reverse', lat: 0, lon: 0 }, IN);
    assert.deepEqual([r.status, r.body.data.place], [200, null]);
    await g.lookup('t1', { kind: 'reverse', lat: 0, lon: 0 }, IN);
    assert.equal(s.calls.length, 1);
  });
  test('development on the public server: spaced one a second, identified, its own address', async () => {
    const c = clock(); const s = stand();
    const g = makeGeocoder({ env: { NODE_ENV: 'development', NOMINATIM_PUBLIC_FALLBACK: '1', NOMINATIM_CONTACT: 'ops@report.farm' }, fetchImpl: s.fetchImpl, now: c.now, sleep: c.sleep });
    const at = [];
    for (const q of ['a1', 'a2', 'a3']) { await g.lookup('t1', { kind: 'search', q }); at.push(c.now()); }
    assert.deepEqual(at.map((t) => t - at[0]), [0, 1000, 2000]);
    assert.equal(s.calls[0].url.origin, PUBLIC_NOMINATIM);
    assert.equal(s.calls[0].init.headers['user-agent'], 'Report.Farm development (ops@report.farm)');
  });
});

// The owner's rule (2026-12-29): address data only inside the area the account is set up
// for. The area itself is read from the database (farm/account-area.mjs); here it is a box.
describe('the address rule', () => {
  const own = { NODE_ENV: 'production', NOMINATIM_URL: 'http://nominatim:8080' };
  // The account's area: a box around central Iowa (the demo farm's), nothing else.
  const box = { w: -93.75, s: 41.95, e: -93.55, n: 42.10 };
  const area = async (lat, lon) => lon >= box.w && lon <= box.e && lat >= box.s && lat <= box.n;
  const OUTSIDE = [{ display_name: '9 Other Road, Lincoln, Nebraska', lat: '40.81', lon: '-96.70', boundingbox: ['40.80', '40.82', '-96.71', '-96.69'],
    geojson: { type: 'Polygon', coordinates: [[[-96.71, 40.80], [-96.69, 40.80], [-96.69, 40.82], [-96.71, 40.80]]] } }];

  test('a pin outside the area is not sent to the geocoder, and no address comes back', async () => {
    const s = stand(); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    const r = await g.lookup('t1', { kind: 'reverse', lat: 40.81, lon: -96.7 }, { area });
    assert.deepEqual([r.status, r.body.data.place, r.body.data.withheld], [200, null, 'outside_account_area']);
    assert.equal(s.calls.length, 0);
  });
  test('an account with no area yet: a pin is never looked up', async () => {
    const s = stand(); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    const r = await g.lookup('t1', { kind: 'reverse', lat: 42.03, lon: -93.62 });
    assert.equal(r.body.data.place, null);
    assert.equal(s.calls.length, 0);
  });
  test('a pin inside whose answer names a place outside: the answer is dropped', async () => {
    const s = stand(() => ({ status: 200, body: OUTSIDE[0] })); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    const r = await g.lookup('t1', { kind: 'reverse', lat: 42.0, lon: -93.6 }, { area });
    assert.equal(s.calls.length, 1);
    assert.deepEqual([r.body.data.place, r.body.data.withheld], [null, 'outside_account_area']);
    assert.doesNotMatch(JSON.stringify(r.body), /Other Road|Lincoln/);
  });
  test('a pin inside, a place inside: the address is shown', async () => {
    const s = stand(() => ({ status: 200, body: PLACE[0] })); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    const r = await g.lookup('t1', { kind: 'reverse', lat: 42.03, lon: -93.62 }, { area });
    assert.equal(r.body.data.place.display_name, 'Farm Lane, Ames, Iowa');
    assert.equal(r.body.data.withheld, undefined);
  });
  test('a search finding a place outside: where it is, but never its address', async () => {
    const s = stand(() => ({ status: 200, body: OUTSIDE })); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    const r = await g.lookup('t1', { kind: 'search', q: '9 Other Road Lincoln' }, { area });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.withheld, 'address_outside_account_area');
    assert.equal(r.body.data.place.display_name, undefined);
    assert.deepEqual([r.body.data.place.lat, r.body.data.place.lon], ['40.81', '-96.70']);
    assert.deepEqual(r.body.data.place.geojson, OUTSIDE[0].geojson);
    assert.doesNotMatch(JSON.stringify(r.body), /Other Road|Lincoln|Nebraska/);
  });
  test('a search finding a place inside: its address is shown', async () => {
    const s = stand(); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    const r = await g.lookup('t1', { kind: 'search', q: 'Farm Lane Ames' }, { area });
    assert.equal(r.body.data.place.display_name, 'Farm Lane, Ames, Iowa');
  });
  test('a kept answer follows today\'s area, not the one it was kept under', async () => {
    const s = stand(); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    await g.lookup('t1', { kind: 'search', q: 'Farm Lane Ames' }, { area });
    const later = await g.lookup('t1', { kind: 'search', q: 'Farm Lane Ames' }, { area: async () => false });
    assert.equal(later.body.data.cached, true);
    assert.equal(later.body.data.place.display_name, undefined);
    assert.equal(s.calls.length, 1);
  });
  test('the area check failing counts as outside', async () => {
    const s = stand(); const g = makeGeocoder({ env: own, fetchImpl: s.fetchImpl });
    const broken = { area: async () => { throw new Error('database down'); } };
    assert.equal((await g.lookup('t1', { kind: 'reverse', lat: 42.03, lon: -93.62 }, broken)).body.data.place, null);
    assert.equal((await g.lookup('t1', { kind: 'search', q: 'Farm Lane Ames' }, broken)).body.data.place.display_name, undefined);
    assert.equal(s.calls.length, 1, 'only the search was sent');
  });
  test('addressRule: a place with no point and no outline left is no place', async () => {
    assert.deepEqual(await addressRule('search', null, async () => true), { place: null });
    assert.deepEqual(await addressRule('search', { display_name: 'x', lat: '1', lon: '1' }, async () => false),
      { place: { lat: '1', lon: '1' }, withheld: 'address_outside_account_area' });
  });
});
