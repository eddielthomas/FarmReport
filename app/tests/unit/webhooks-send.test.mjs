// The code that connects to an address a customer typed (webhooks/send.mjs).
// Receivers are stand-ins on this machine: nothing here uses the network. A name lookup
// is always a stand-in function, so no test asks a real name server either.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startReceiver } from '../fixtures/webhooks-receiver.mjs';
import { LIMITS, headersFor, verify } from '../../api/v1/farm/features/webhooks/rules.mjs';
import { checkTarget, deliver, pinned, post, resolveName } from '../../api/v1/farm/features/webhooks/send.mjs';

const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const SECRET = 'whsec_unit-test';
const BODY = JSON.stringify({ id: 'm1', type: 'webhook.test.v1', data: { message: 'hello' } });
const signed = () => headersFor({ secret: SECRET, id: 'm1', type: 'webhook.test.v1', body: BODY });

let receiver; let dev; let lookups;
// A name server that must never be asked.
const never = async (host) => { lookups.push(host); throw new Error('a test asked a name server'); };
const gives = (...addresses) => async (host, options) => {
  lookups.push(host);
  assert.deepEqual(options, { all: true, verbatim: true });
  return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
};

before(async () => {
  receiver = await startReceiver();
  dev = { NODE_ENV: 'development', WEBHOOKS_TEST_RECEIVER: `127.0.0.1:${receiver.port}` };
});
after(() => receiver.close());
beforeEach(() => { receiver.reset(); lookups = []; });

describe('one message', () => {
  test('arrives as it was signed, with nothing added', async () => {
    const headers = signed();
    assert.deepEqual(await deliver('https://hooks.acme.test/in?team=north', { headers, body: BODY, env: dev, lookup: never }), { ok: true, status: 200, error: null });
    const [call, ...more] = receiver.calls;
    assert.deepEqual(more, []);
    assert.deepEqual([call.method, call.path, call.body], ['POST', '/in?team=north', BODY]);
    assert.equal(call.headers['content-type'], 'application/json');
    assert.equal(call.headers['user-agent'], 'ReportFarm-Webhooks/1');
    assert.equal(call.headers['content-length'], String(Buffer.byteLength(BODY)));
    assert.ok(verify({ secret: SECRET, timestamp: call.headers['x-reportfarm-timestamp'], signature: call.headers['x-reportfarm-signature'], body: call.body }));
    for (const h of ['authorization', 'cookie', 'x-tenant-id']) assert.equal(call.headers[h], undefined, h);
    assert.deepEqual(lookups, [], 'a .test name is never looked up');
  });

  test('a reply that is not 2xx is a failure, with its status', async () => {
    for (const status of [400, 401, 404, 410, 429, 500, 503]) {
      receiver.status = status;
      assert.deepEqual(await deliver('https://hooks.acme.test/in', { headers: signed(), body: BODY, env: dev, lookup: never }), { ok: false, status, error: `http_${status}` });
    }
    receiver.status = 204;
    assert.deepEqual(await deliver('https://hooks.acme.test/in', { headers: signed(), body: BODY, env: dev, lookup: never }), { ok: true, status: 204, error: null });
  });

  test('a redirect is not followed', async () => {
    assert.deepEqual(await deliver('https://hooks.acme.test/redirect', { headers: signed(), body: BODY, env: dev, lookup: never }), { ok: false, status: 302, error: 'redirect' });
    await new Promise((r) => { setTimeout(r, 200); });
    assert.deepEqual(receiver.paths(), ['/redirect'], 'the place it pointed to was never asked');
  });

  test('a receiver that does not answer is given up on after the deadline', async () => {
    const t0 = Date.now();
    assert.deepEqual(await deliver('https://hooks.acme.test/silent', { headers: signed(), body: BODY, env: dev, lookup: never, timeoutMs: 300 }), { ok: false, status: null, error: 'timeout' });
    assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
    assert.equal(LIMITS.timeoutMs, 8000, 'the real deadline');
  });

  test('the reply is not read beyond its status', async () => {
    const t0 = Date.now();
    assert.deepEqual(await deliver('https://hooks.acme.test/big', { headers: signed(), body: BODY, env: dev, lookup: never, timeoutMs: 3000 }), { ok: true, status: 200, error: null });
    assert.ok(Date.now() - t0 < 1500, `a body that never ends did not keep us: ${Date.now() - t0} ms`);
  });

  test('nobody listening is a failure, not an error thrown', async () => {
    const gone = await startReceiver();
    const env = { NODE_ENV: 'development', WEBHOOKS_TEST_RECEIVER: `127.0.0.1:${gone.port}` };
    await gone.close();
    assert.deepEqual(await deliver('https://hooks.acme.test/in', { headers: signed(), body: BODY, env, lookup: never }), { ok: false, status: null, error: 'connection_failed' });
  });

  test('a message that is too large is not sent', async () => {
    const big = JSON.stringify({ pad: 'x'.repeat(LIMITS.body) });
    assert.deepEqual(await deliver('https://hooks.acme.test/in', { headers: signed(), body: big, env: dev, lookup: never }), { ok: false, status: null, error: 'message_too_large' });
    assert.deepEqual(await deliver('https://hooks.acme.test/in', { headers: signed(), body: undefined, env: dev, lookup: never }), { ok: false, status: null, error: 'message_too_large' });
    assert.deepEqual(receiver.calls, []);
  });
});

describe('addresses that are refused at every try, whatever was saved', () => {
  test('not https, another port, a number: refused before any lookup', async () => {
    for (const [url, error] of [['http://hooks.acme.test/in', 'https_only'], ['https://hooks.acme.test:8443/in', 'port_443_only'], ['https://127.0.0.1/in', 'name_not_number'],
      ['https://[::1]/in', 'name_not_number'], ['https://169.254.169.254/latest/meta-data/', 'name_not_number'], ['https://user:pw@hooks.acme.test/', 'no_sign_in_in_address'],
      ['https://localhost/in', 'invalid_address'], [null, 'invalid_address']]) {
      assert.deepEqual(await deliver(url, { headers: signed(), body: BODY, env: dev, lookup: never }), { ok: false, status: null, error }, String(url));
    }
    assert.deepEqual(lookups, []);
    assert.deepEqual(receiver.calls, []);
  });

  const INSIDE = {
    'loopback': ['127.0.0.1', '::1'],
    'private': ['10.1.2.3', '172.20.0.9', '192.168.1.10', 'fd12:3456:789a::1'],
    'link-local': ['169.254.10.10', 'fe80::1'],
    'carrier-grade': ['100.64.0.7'],
    'cloud metadata': ['169.254.169.254', 'fd00:ec2::254', '100.100.100.200'],
    'an IPv4 address inside IPv6': ['::ffff:127.0.0.1', '64:ff9b::a00:1'],
  };
  for (const [what, list] of Object.entries(INSIDE)) {
    test(`a name that points to ${what} is refused, and nothing is connected to`, async () => {
      for (const address of list) {
        assert.deepEqual(await deliver('https://hooks.example.com/in', { headers: signed(), body: BODY, env: dev, lookup: gives(address) }), { ok: false, status: null, error: 'address_refused' }, address);
        assert.deepEqual(await checkTarget('https://hooks.example.com/in', { env: dev, lookup: gives(address) }), { error: 'address_refused' }, address);
      }
      assert.deepEqual(receiver.calls, []);
    });
  }

  test('one inside address among public ones is enough to refuse', async () => {
    assert.deepEqual(await deliver('https://hooks.example.com/in', { headers: signed(), body: BODY, env: dev, lookup: gives('93.184.215.14', '127.0.0.1') }), { ok: false, status: null, error: 'address_refused' });
    assert.deepEqual(await deliver('https://hooks.example.com/in', { headers: signed(), body: BODY, env: dev, lookup: gives('2606:4700::1111', '10.0.0.1') }), { ok: false, status: null, error: 'address_refused' });
  });

  test('a name nobody knows, or a lookup that fails or hangs, is refused', async () => {
    assert.deepEqual(await resolveName('hooks.example.com', gives()), { error: 'name_not_found' });
    assert.deepEqual(await resolveName('hooks.example.com', async () => { throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); }), { error: 'name_not_found' });
    const t0 = Date.now();
    assert.deepEqual(await resolveName('hooks.example.com', () => new Promise(() => {})), { error: 'name_not_found' });
    assert.ok(Date.now() - t0 < LIMITS.lookupMs + 1500, `${Date.now() - t0} ms`);
    assert.deepEqual(await deliver('https://hooks.example.com/in', { headers: signed(), body: BODY, env: dev, lookup: gives() }), { ok: false, status: null, error: 'name_not_found' });
  });

  test('a public name passes the check, with its addresses', async () => {
    assert.deepEqual(await resolveName('hooks.example.com', gives('93.184.215.14', '2606:4700::1111')),
      { addresses: [{ address: '93.184.215.14', family: 4 }, { address: '2606:4700::1111', family: 6 }] });
    assert.deepEqual(await checkTarget('https://Hooks.Example.com/in', { env: dev, lookup: gives('93.184.215.14') }), { url: 'https://hooks.example.com/in', host: 'hooks.example.com' });
    assert.deepEqual(lookups, ['hooks.example.com', 'hooks.example.com']);
  });
});

describe('our own names', () => {
  test('are refused when saved and at every try, before any lookup, also in development', async () => {
    const env = { ...dev, APP_ORIGIN: 'https://app.acme.test' };
    for (const url of ['https://report.farm/api/v1/auth/logout', 'https://app.report.farm/x', 'https://app.acme.test/in', 'https://x.app.acme.test/in']) {
      assert.deepEqual(await checkTarget(url, { lookup: never, env }), { error: 'our_own_address' }, url);
      assert.deepEqual(await deliver(url, { headers: signed(), body: BODY, lookup: never, env }), { ok: false, status: null, error: 'our_own_address' }, url);
    }
    assert.deepEqual(lookups, []);
    assert.deepEqual(receiver.calls, []);
  });
});

describe('the stand-in receiver cannot be reached outside development', () => {
  for (const NODE_ENV of ['production', 'staging', 'test', undefined]) {
    test(`NODE_ENV ${NODE_ENV}: the setting does nothing`, async () => {
      const env = { NODE_ENV, WEBHOOKS_TEST_RECEIVER: `127.0.0.1:${receiver.port}` };
      // The name is looked up like any other. A .test name does not exist…
      assert.deepEqual(await deliver('https://hooks.acme.test/in', { headers: signed(), body: BODY, env, lookup: gives() }), { ok: false, status: null, error: 'name_not_found' });
      assert.deepEqual(await checkTarget('https://hooks.acme.test/in', { env, lookup: gives() }), { error: 'name_not_found' });
      // …and if someone made it point at this machine, the address is refused.
      assert.deepEqual(await deliver('https://hooks.acme.test/in', { headers: signed(), body: BODY, env, lookup: gives('127.0.0.1') }), { ok: false, status: null, error: 'address_refused' });
      assert.deepEqual(await checkTarget('https://hooks.acme.test/in', { env, lookup: gives('127.0.0.1') }), { error: 'address_refused' });
      assert.deepEqual(lookups, ['hooks.acme.test', 'hooks.acme.test', 'hooks.acme.test', 'hooks.acme.test']);
      assert.deepEqual(receiver.calls, [], 'nothing reached the stand-in');
    });
  }
  test('in development it takes .test names only; any other name is still looked up and checked', async () => {
    assert.deepEqual(await checkTarget('https://hooks.acme.test/in', { env: dev, lookup: never }), { url: 'https://hooks.acme.test/in', host: 'hooks.acme.test' });
    assert.deepEqual(await deliver('https://hooks.example.com/in', { headers: signed(), body: BODY, env: dev, lookup: gives('127.0.0.1') }), { ok: false, status: null, error: 'address_refused' });
    assert.deepEqual(receiver.calls, []);
  });
});

describe('the real connection (https, to the addresses that were checked)', () => {
  const cert = fixture('webhooks-tls-cert.pem');
  let secure;
  before(async () => { secure = await startReceiver(0, { tls: { key: fixture('webhooks-tls-key.pem'), cert } }); });
  after(() => secure.close());
  beforeEach(() => secure.reset());
  const to = (extra) => ({ secure: true, host: 'hooks.example.test', port: secure.port, path: '/in', addresses: [{ address: '127.0.0.1', family: 4 }], headers: signed(), body: BODY, timeoutMs: 3000, ...extra });

  test('the connection goes to the checked address and never looks the name up again', async () => {
    // hooks.example.test exists nowhere. The only way to reach the stand-in is the address handed in.
    assert.deepEqual(await post(to({ ca: cert })), { ok: true, status: 200, error: null });
    const [call] = secure.calls;
    assert.equal(call.servername, 'hooks.example.test', 'the certificate is asked for by name');
    assert.equal(call.headers.host, `hooks.example.test:${secure.port}`);
    assert.equal(call.body, BODY);
  });

  test('the lookup handed to the connection gives the checked addresses and nothing else', () => {
    const checked = [{ address: '2606:4700::1111', family: 6 }, { address: '93.184.215.14', family: 4, port: 1 }];
    const lookup = pinned(checked);
    let got;
    lookup('anything.example.com', { all: true }, (e, list) => { got = [e, list]; });
    assert.deepEqual(got, [null, [{ address: '2606:4700::1111', family: 6 }, { address: '93.184.215.14', family: 4 }]]);
    lookup('anything.example.com', {}, (e, address, family) => { got = [e, address, family]; });
    assert.deepEqual(got, [null, '93.184.215.14', 4]);
    lookup('anything.example.com', (e, address, family) => { got = [e, address, family]; });
    assert.deepEqual(got, [null, '93.184.215.14', 4]);
  });

  test('a certificate for another name is refused', async () => {
    assert.deepEqual(await post(to({ ca: cert, host: 'other.example.test' })), { ok: false, status: null, error: 'certificate' });
    assert.deepEqual(secure.calls, []);
  });

  test('a certificate nobody vouches for is refused', async () => {
    assert.deepEqual(await post(to({})), { ok: false, status: null, error: 'certificate' });
    assert.deepEqual(secure.calls, []);
  });

  test('plain http is not spoken to an https address', async () => {
    assert.deepEqual(await post(to({ ca: cert, port: receiver.port })), { ok: false, status: null, error: 'connection_failed' });
    assert.deepEqual(receiver.calls, []);
  });

  test('redirects and deadlines hold on the real connection too', async () => {
    assert.deepEqual(await post(to({ ca: cert, path: '/redirect' })), { ok: false, status: 302, error: 'redirect' });
    assert.deepEqual(await post(to({ ca: cert, path: '/silent', timeoutMs: 300 })), { ok: false, status: null, error: 'timeout' });
    assert.deepEqual(secure.paths(), ['/redirect', '/silent']);
  });
});
