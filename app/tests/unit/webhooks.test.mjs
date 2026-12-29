// The rules of the webhooks feature: which addresses are allowed, which network
// addresses are ever connected to, how a message is signed and what it says, and when
// we stop trying. No network, no database.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  EVENTS, LIMITS, TEST_EVENT, TRIES, WAITS, checkAddresses, checkUrl, headersFor, isOurHost, isPublicAddress, messageFor, newSecret, nextWait,
  open, ourHosts, outcome, seal, sealKey, shortUrl, shouldSwitchOff, signature, standIn, testMessage, testReceiver, urlFacts, verify,
} from '../../api/v1/farm/features/webhooks/rules.mjs';

describe('the address an owner types', () => {
  test('a full https address with a name is kept as the parser writes it', () => {
    assert.deepEqual(checkUrl('https://hooks.example.com/reportfarm'), { url: 'https://hooks.example.com/reportfarm', host: 'hooks.example.com' });
    assert.deepEqual(checkUrl('  https://Hooks.Example.COM  '), { url: 'https://hooks.example.com/', host: 'hooks.example.com' });
    assert.deepEqual(checkUrl('https://hooks.example.com:443/in?team=north'), { url: 'https://hooks.example.com/in?team=north', host: 'hooks.example.com' });
    assert.equal(checkUrl('https://hooks.example.com:0443/x').url, 'https://hooks.example.com/x', 'the same port, written oddly');
    assert.equal(checkUrl('https://bücher.example/in').host, 'xn--bcher-kva.example');
    assert.equal(checkUrl('https://a.b.c.example.co.uk/x/y/z').host, 'a.b.c.example.co.uk');
  });

  test('anything that is not https is refused', () => {
    for (const url of ['http://hooks.example.com/in', 'HTTP://hooks.example.com/', 'ftp://hooks.example.com/', 'file:///etc/passwd', 'javascript:alert(1)',
      'gopher://hooks.example.com/', 'ws://hooks.example.com/', 'data:text/plain,hi']) {
      assert.deepEqual(checkUrl(url), { error: 'https_only' }, url);
    }
  });

  test('any port but 443 is refused', () => {
    for (const url of ['https://hooks.example.com:8443/in', 'https://hooks.example.com:80/', 'https://hooks.example.com:444/', 'https://hooks.example.com:22/',
      'https://hooks.example.com:6379/', 'https://hooks.example.com:5432/', 'https://hooks.example.com:65535/', 'https://hooks.example.com:4430/x']) {
      assert.deepEqual(checkUrl(url), { error: 'port_443_only' }, url);
    }
  });

  test('a number instead of a name is refused, however it is written', () => {
    for (const url of ['https://127.0.0.1/', 'https://8.8.8.8/in', 'https://10.0.0.5/', 'https://169.254.169.254/latest/meta-data/', 'https://2130706433/',
      'https://0x7f000001/', 'https://0x7f.1/', 'https://017700000001/', 'https://127.1/', 'https://0/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/',
      'https://[fd00:ec2::254]/', 'https://[2606:4700::1111]/', 'https://[fe80::1]/']) {
      assert.deepEqual(checkUrl(url), { error: 'name_not_number' }, url);
    }
  });

  test('a sign-in inside the address is refused', () => {
    assert.deepEqual(checkUrl('https://user:pass@hooks.example.com/'), { error: 'no_sign_in_in_address' });
    assert.deepEqual(checkUrl('https://token@hooks.example.com/'), { error: 'no_sign_in_in_address' });
    // The classic trick: the part before @ looks like the host.
    assert.deepEqual(checkUrl('https://hooks.example.com@127.0.0.1/'), { error: 'no_sign_in_in_address' });
  });

  test('what we do not understand is refused', () => {
    const long = `https://hooks.example.com/${'a'.repeat(LIMITS.url)}`;
    for (const url of ['', '   ', 'hooks.example.com', '//hooks.example.com/', 'https:hooks.example.com', 'https:/hooks.example.com', 'https://', 'https://localhost/',
      'https://intranet/', 'https://hooks.example.com./', 'https://.example.com/', 'https://hooks..example.com/', 'https://-hooks.example.com/', 'https://hooks_x.example.com/',
      'https://hooks.example.com/in#part', 'https://hooks.example.com/a b', 'https://hooks.example.com/\tx', 'https://hooks.example.com/\nx', 'https://hooks.example.com\\@evil.example/',
      'https:\\\\hooks.example.com/', 'https://hooks.example.com/\u0000', 'https://example.123/', 'https://hooks.example.com:abc/', long, null, undefined, 42, {}, ['https://hooks.example.com/']]) {
      assert.deepEqual(checkUrl(url), { error: 'invalid_address' }, String(url).slice(0, 60));
    }
  });
});

describe('our own names are never an address', () => {
  test('report.farm and every name under it, always', () => {
    for (const h of ['report.farm', 'REPORT.FARM', 'app.report.farm', 'report.farm.', 'a.b.report.farm']) assert.equal(isOurHost(h, {}), true, h);
    for (const h of ['notreport.farm', 'report.farm.example.com', 'reportfarm.com', 'hooks.example.com']) assert.equal(isOurHost(h, {}), false, h);
  });

  test('the hosts of APP_ORIGIN and PUBLIC_BASE_URL, and WEBHOOKS_DENY_HOSTS', () => {
    const env = { APP_ORIGIN: 'https://app.example.org:8443/x', PUBLIC_BASE_URL: 'https://Share.Example.net', WEBHOOKS_DENY_HOSTS: ' internal.example.com , Other.Example. ,,' };
    assert.deepEqual(ourHosts(env).sort(), ['app.example.org', 'internal.example.com', 'other.example', 'report.farm', 'share.example.net']);
    for (const h of ['app.example.org', 'x.share.example.net', 'internal.example.com', 'api.other.example']) assert.equal(isOurHost(h, env), true, h);
    assert.equal(isOurHost('example.org', env), false, 'a name above ours is not ours');
    assert.deepEqual(ourHosts({ APP_ORIGIN: 'not an address', PUBLIC_BASE_URL: '' }), ['report.farm']);
    assert.equal(isOurHost(undefined, env), false);
  });
});

describe('an address outside the owner\'s own page', () => {
  test('only the host is kept: the path and query can hold the customer\'s own token', () => {
    assert.equal(shortUrl('https://hooks.example.com/services/T000/B000/TOKEN?api_key=QUERY'), 'https://hooks.example.com/…');
    assert.equal(shortUrl('https://hooks.example.com/'), 'https://hooks.example.com/');
    assert.equal(shortUrl('https://hooks.example.com/?k=1'), 'https://hooks.example.com/…');
    assert.equal(shortUrl('not an address'), null);
  });

  test('the audit log gets the short form and a hash, never the address', () => {
    const url = 'https://hooks.example.com/in?api_key=QUERYSECRET';
    const f = urlFacts(url);
    assert.equal(f.address, 'https://hooks.example.com/…');
    assert.match(f.address_sha256, /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(f).includes('QUERYSECRET'));
    assert.equal(urlFacts(url).address_sha256, f.address_sha256, 'the same address, the same hash');
  });
});

describe('the network addresses we connect to', () => {
  const REFUSED = {
    'loopback': ['127.0.0.1', '127.255.255.254', '127.0.0.53', '::1'],
    'private': ['10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.168.255.255', 'fc00::1', 'fd12:3456:789a::1', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'],
    'link-local': ['169.254.0.1', '169.254.255.255', 'fe80::1', 'febf::1'],
    'carrier-grade': ['100.64.0.1', '100.100.100.200', '100.127.255.255'],
    'cloud metadata': ['169.254.169.254', '169.254.170.2', '100.100.100.200', '192.0.0.192', 'fd00:ec2::254', 'fd20:ce::254'],
    'this network, broadcast and reserved': ['0.0.0.0', '0.1.2.3', '255.255.255.255', '240.0.0.1', '::'],
    'multicast': ['224.0.0.1', '239.255.255.250', 'ff02::1', 'ff0e::1'],
    'documentation and test ranges': ['192.0.2.1', '198.51.100.7', '203.0.113.9', '198.18.0.1', '198.19.255.255', '2001:db8::1', '3fff::1'],
    'an IPv4 address carried inside IPv6': ['::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:169.254.169.254', '::ffff:8.8.8.8', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::808:808',
      '2002:7f00:1::1', '2002:a00:1::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2'],
    'other IPv6 that is not global': ['100::1', 'fec0::1', '2001:10::1', '2001:1ff::1', '192.88.99.1', '192.0.0.1', '4000::1', 'e000::1', '1::1'],
    'not an address at all': ['', 'example.com', '127.0.0.1:80', '1.2.3', '256.1.1.1', 'fe80::1%eth0', '2606:4700::1111%1', ' 8.8.8.8', '8.8.8.8 ', null, undefined, 8, {}],
  };
  for (const [what, list] of Object.entries(REFUSED)) {
    test(`refused: ${what}`, () => { for (const a of list) assert.equal(isPublicAddress(a), false, String(a)); });
  }

  test('allowed: public addresses, up to the edge of each refused range', () => {
    for (const a of ['8.8.8.8', '1.1.1.1', '93.184.215.14', '9.255.255.255', '11.0.0.0', '100.63.255.255', '100.128.0.0', '126.255.255.255', '128.0.0.0',
      '169.253.255.255', '169.255.0.0', '172.15.255.255', '172.32.0.0', '192.0.1.0', '192.167.255.255', '192.169.0.0', '198.17.255.255', '198.20.0.0', '223.255.255.255',
      '2606:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:81b::200e', '2001:200::1', '2003::1', '3ffe::1']) {
      assert.equal(isPublicAddress(a), true, a);
    }
  });

  test('a name must give at least one address, and every one of them must be public', () => {
    assert.deepEqual(checkAddresses([]), { error: 'name_not_found' });
    assert.deepEqual(checkAddresses(null), { error: 'name_not_found' });
    assert.deepEqual(checkAddresses([{ family: 4 }]), { error: 'name_not_found' });
    assert.deepEqual(checkAddresses([{ address: '10.0.0.5', family: 4 }]), { error: 'address_refused' });
    // One private answer among public ones is enough to refuse.
    assert.deepEqual(checkAddresses([{ address: '93.184.215.14', family: 4 }, { address: '127.0.0.1', family: 4 }]), { error: 'address_refused' });
    assert.deepEqual(checkAddresses([{ address: '2606:4700::1111', family: 6 }, { address: 'fd00:ec2::254', family: 6 }]), { error: 'address_refused' });
    assert.deepEqual(checkAddresses([{ address: '93.184.215.14', family: 4 }, { address: '2606:4700::1111', family: 6 }]),
      { addresses: [{ address: '93.184.215.14', family: 4 }, { address: '2606:4700::1111', family: 6 }] });
    // The family is worked out from the address, not taken on trust.
    assert.deepEqual(checkAddresses([{ address: '93.184.215.14', family: 6 }]), { addresses: [{ address: '93.184.215.14', family: 4 }] });
  });
});

describe('the stand-in receiver for tests', () => {
  const set = '127.0.0.1:5461';
  test('works in development, for this machine only', () => {
    assert.deepEqual(testReceiver({ NODE_ENV: 'development', WEBHOOKS_TEST_RECEIVER: set }), { address: '127.0.0.1', family: 4, port: 5461 });
    for (const value of ['10.0.0.5:5461', 'localhost:5461', '127.0.0.2:5461', '169.254.169.254:8080', 'internal.example.com:5461', '127.0.0.1', '127.0.0.1:80', '127.0.0.1:443',
      '127.0.0.1:99999', 'http://127.0.0.1:5461', '127.0.0.1:5461/x', '1', 'true', '', undefined]) {
      assert.equal(testReceiver({ NODE_ENV: 'development', WEBHOOKS_TEST_RECEIVER: value }), null, String(value));
    }
  });
  test('cannot be turned on outside development', () => {
    for (const NODE_ENV of ['production', 'staging', 'test', '', undefined, 'Development', 'development ', 'dev', 'DEVELOPMENT', 'production,development']) {
      assert.equal(testReceiver({ NODE_ENV, WEBHOOKS_TEST_RECEIVER: set }), null, String(NODE_ENV));
      assert.equal(standIn('hooks.acme.test', { NODE_ENV, WEBHOOKS_TEST_RECEIVER: set }), null, String(NODE_ENV));
    }
    assert.equal(testReceiver({}), null);
    assert.equal(testReceiver(null), null);
  });
  test('takes only names that end in .test, which the internet never has', () => {
    const env = { NODE_ENV: 'development', WEBHOOKS_TEST_RECEIVER: set };
    assert.equal(standIn('hooks.acme.test', env).port, 5461);
    for (const host of ['hooks.example.com', 'test', 'hooks.test.example.com', 'hooks.acme.testing', 'hooks.acme.test.', '127.0.0.1', '', null]) assert.equal(standIn(host, env), null, String(host));
    assert.equal(standIn('hooks.acme.test', { NODE_ENV: 'development' }), null, 'not set');
  });
});

describe('signing', () => {
  const secret = 'whsec_test-secret';
  const body = '{"id":"m1","type":"alert.created.v1"}';

  test('a secret is long, random and different every time', () => {
    const a = newSecret(); const b = newSecret();
    assert.match(a, /^whsec_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(a, b);
  });

  test('the signature is HMAC-SHA256 over "<timestamp>.<body>" in hex', () => {
    const want = createHmac('sha256', secret).update(`1766066651.${body}`).digest('hex');
    assert.equal(signature(secret, 1766066651, body), want);
    assert.match(want, /^[0-9a-f]{64}$/);
  });

  test('every try carries what the receiver needs, and nothing about the account', () => {
    const now = 1766066651_000;
    const h = headersFor({ secret, id: 'm1', type: 'alert.created.v1', body, now });
    assert.deepEqual(h, {
      'content-type': 'application/json', 'user-agent': 'ReportFarm-Webhooks/1', 'x-reportfarm-event': 'alert.created.v1', 'x-reportfarm-delivery': 'm1',
      'x-reportfarm-timestamp': '1766066651', 'x-reportfarm-signature': `v1=${signature(secret, 1766066651, body)}`,
    });
    assert.ok(!JSON.stringify(h).includes(secret));
    // A retry is signed with its own time.
    assert.notEqual(headersFor({ secret, id: 'm1', type: 'alert.created.v1', body, now: now + 60_000 })['x-reportfarm-signature'], h['x-reportfarm-signature']);
  });

  test('a receiver that follows the notes accepts our message and nothing else', () => {
    const now = 1766066651_000;
    const h = headersFor({ secret, id: 'm1', type: 'alert.created.v1', body, now });
    const given = { secret, timestamp: h['x-reportfarm-timestamp'], signature: h['x-reportfarm-signature'], body, now };
    assert.equal(verify(given), true);
    assert.equal(verify({ ...given, body: `${body} ` }), false, 'a changed body');
    assert.equal(verify({ ...given, secret: 'whsec_other' }), false, 'another secret');
    assert.equal(verify({ ...given, timestamp: String(Number(given.timestamp) + 1) }), false, 'a changed time');
    assert.equal(verify({ ...given, signature: given.signature.replace('v1=', '') }), false, 'no version');
    assert.equal(verify({ ...given, signature: undefined }), false);
    assert.equal(verify({ ...given, timestamp: 'now' }), false);
    assert.equal(verify({ ...given, secret: '' }), false);
    assert.equal(verify({ ...given, now: now + 299_000 }), true, 'four minutes later');
    assert.equal(verify({ ...given, now: now + 301_000 }), false, 'replayed after five minutes');
  });
});

describe('keeping the secret', () => {
  const key = sealKey({ WEBHOOKS_SECRET_KEY: 'k'.repeat(32) });
  test('it is stored unreadable and comes back whole', () => {
    const secret = newSecret();
    const a = seal(secret, key); const b = seal(secret, key);
    assert.ok(!a.includes(secret) && !a.includes(secret.slice(6)));
    assert.notEqual(a, b, 'never the same text twice');
    assert.equal(open(a, key), secret);
    assert.equal(open(b, key), secret);
  });
  test('another key, or a changed row, opens nothing', () => {
    const sealed = seal('whsec_abc', key);
    assert.equal(open(sealed, sealKey({ WEBHOOKS_SECRET_KEY: 'x'.repeat(32) })), null);
    const [v, iv, tag, text] = sealed.split('.');
    // Flip one bit of the bytes, so the part is always changed (writing 'AA' over the end was a no-op when it already ended so).
    const flip = (part) => { const b = Buffer.from(part, 'base64url'); b[b.length - 1] ^= 1; return b.toString('base64url'); };
    assert.equal(open([v, iv, tag, flip(text)].join('.'), key), null);
    assert.equal(open([v, iv, flip(tag), text].join('.'), key), null);
    assert.equal(open(['v2', iv, tag, text].join('.'), key), null);
    for (const bad of ['', 'whsec_abc', 'v1...', null, undefined, 7]) assert.equal(open(bad, key), null, String(bad));
    assert.equal(open(sealed, null), null);
  });
  test('outside development there is no key unless one is set, and a short one does not count', () => {
    assert.equal(sealKey({ NODE_ENV: 'production' }), null);
    assert.equal(sealKey({}), null);
    assert.equal(sealKey({ NODE_ENV: 'production', WEBHOOKS_SECRET_KEY: 'short' }), null);
    assert.equal(sealKey({ NODE_ENV: 'production', WEBHOOKS_SECRET_KEY: 'k'.repeat(31) }), null);
    assert.equal(sealKey({ NODE_ENV: 'production', WEBHOOKS_SECRET_KEY: 'k'.repeat(32) }).length, 32);
    assert.equal(sealKey({ NODE_ENV: 'development' }).length, 32);
    assert.notDeepEqual(sealKey({ NODE_ENV: 'development' }), sealKey({ NODE_ENV: 'development', WEBHOOKS_SECRET_KEY: 'k'.repeat(32) }));
  });
});

describe('what a message says', () => {
  const at = '2026-12-18T14:04:11.000Z';
  const alert = {
    id: 'a1', farm_id: 'f1', farm: 'Home Farm', zone_id: 'z1', zone: 'North field', category: 'greenness-drop', severity: 'high', status: 'resolved',
    title: 'North field lost greenness', summary: 'Greenness went from 0.71 to 0.50.', created_at: new Date('2026-12-17T09:00:00Z'),
    // Things a row has that must never leave:
    close_note: 'Dale mowed it', closed_by: 'u1', tenant_id: 't1', evidence: { passes: 2 },
  };

  test('a new alert: ids and short facts, as they were when it happened', () => {
    const event = { type: 'alert.created.v1', created_at: at, payload: { alert_id: 'a1', zone_id: 'z1', category: 'greenness-drop', severity: 'high', status: 'open' } };
    assert.deepEqual(JSON.parse(messageFor(event, alert, 'm1')), {
      id: 'm1', type: 'alert.created.v1', created_at: at,
      data: { alert_id: 'a1', farm_id: 'f1', farm: 'Home Farm', zone_id: 'z1', zone: 'North field', category: 'greenness-drop', severity: 'high', status: 'open',
        title: 'North field lost greenness', summary: 'Greenness went from 0.71 to 0.50.', raised_at: '2026-12-17T09:00:00.000Z' },
    });
  });

  test('a changed alert also says what it was and why it closed', () => {
    const event = { type: 'alert.updated.v1', created_at: at, payload: { alert_id: 'a1', severity: 'high', status: 'resolved', was: 'open', close_reason: 'harvest' } };
    const { data } = JSON.parse(messageFor(event, alert, 'm2'));
    assert.deepEqual([data.status, data.previous_status, data.close_reason], ['resolved', 'open', 'harvest']);
  });

  test('people\'s names, notes and the account never go out', () => {
    for (const type of ['alert.created.v1', 'alert.updated.v1']) {
      const body = messageFor({ type, created_at: at, payload: {} }, alert, 'm3');
      for (const secret of ['Dale', 'u1', 't1', 'passes', 'close_note', 'closed_by', 'tenant']) assert.ok(!body.includes(secret), `${type}: ${secret}`);
    }
  });

  test('a report: which one, what kind, for which period', () => {
    const report = { id: 'r1', farm_id: null, farm: null, title: 'Fields needing attention', period_start: '2026-12-01T00:00:00Z', period_end: null, generated_by: 'u1', sections: { secret: 1 } };
    const event = { type: 'report.created.v1', created_at: at, payload: { report_id: 'r1', kind: 'attention', trigger: 'scheduled' } };
    assert.deepEqual(JSON.parse(messageFor(event, report, 'm4')), {
      id: 'm4', type: 'report.created.v1', created_at: at,
      data: { report_id: 'r1', farm_id: null, farm: null, kind: 'attention', made: 'scheduled', title: 'Fields needing attention', period_start: '2026-12-01T00:00:00.000Z', period_end: null },
    });
  });

  test('what we do not have is null, never a guess', () => {
    const { data } = JSON.parse(messageFor({ type: 'alert.created.v1', created_at: at, payload: {} },
      { id: 'a1', farm_id: 'f1', category: 'frost', severity: 'medium', status: 'open', title: 'Frost', summary: '  ', zone_id: null, zone: undefined, created_at: 'not a date' }, 'm5'));
    assert.deepEqual([data.zone_id, data.zone, data.farm, data.summary, data.raised_at], [null, null, null, null, null]);
    assert.ok(!('previous_status' in data));
  });

  test('nothing is sent for a row that is gone or an event we do not send', () => {
    assert.equal(messageFor({ type: 'alert.created.v1', created_at: at, payload: {} }, null, 'm'), null);
    assert.equal(messageFor({ type: 'ingest.scan.completed.v1', created_at: at, payload: {} }, alert, 'm'), null);
    assert.equal(messageFor({ type: '__proto__', created_at: at, payload: {} }, alert, 'm'), null);
    assert.equal(messageFor(null, alert, 'm'), null);
  });

  test('a message stays small whatever the alert holds', () => {
    const huge = '🌽'.repeat(20_000);
    const body = messageFor({ type: 'alert.updated.v1', created_at: at, payload: { category: huge, severity: huge, status: huge, was: huge, close_reason: huge } },
      { ...alert, farm: huge, zone: huge, title: huge, summary: huge }, 'm6');
    assert.ok(Buffer.byteLength(body) < LIMITS.body, `${Buffer.byteLength(body)} bytes`);
    const { data } = JSON.parse(body);
    assert.ok(data.title.length <= LIMITS.title && data.summary.length <= LIMITS.summary && data.title.endsWith('…'));
  });

  test('the test message says it is a test', () => {
    const m = JSON.parse(testMessage('m7', new Date(at)));
    assert.deepEqual([m.id, m.type, m.created_at], ['m7', TEST_EVENT, at]);
    assert.match(m.data.message, /test message/);
    assert.ok(!EVENTS.includes(TEST_EVENT));
  });
});

describe('retries and giving up', () => {
  test('the wait grows after every failed try, and the last try has none', () => {
    const waits = Array.from({ length: TRIES }, (_, i) => nextWait(i + 1));
    assert.deepEqual(waits, [60, 300, 1800, 7200, 21600, null]);
    for (let i = 1; i < WAITS.length; i++) assert.ok(WAITS[i] > WAITS[i - 1]);
    for (const bad of [0, -1, 7, 1.5, '1', null, undefined, NaN]) assert.equal(nextWait(bad), null, String(bad));
  });
  test('an address is switched off after three messages in a row were given up on', () => {
    assert.deepEqual([0, 1, 2, 3, 4].map(shouldSwitchOff), [false, false, false, true, true]);
    assert.equal(shouldSwitchOff(undefined), false);
    assert.equal(LIMITS.offAfter, 3);
  });
  test('only 2xx is a delivery; a redirect is a failure of its own', () => {
    for (const s of [200, 201, 202, 204, 299]) assert.deepEqual(outcome(s), { ok: true, status: s, error: null });
    for (const s of [301, 302, 303, 307, 308]) assert.deepEqual(outcome(s), { ok: false, status: s, error: 'redirect' });
    for (const s of [400, 401, 404, 410, 429, 500, 503]) assert.deepEqual(outcome(s), { ok: false, status: s, error: `http_${s}` });
    assert.deepEqual(outcome(100), { ok: false, status: 100, error: 'http_100' });
    assert.deepEqual(outcome(undefined), { ok: false, status: null, error: 'connection_failed' });
  });
});
