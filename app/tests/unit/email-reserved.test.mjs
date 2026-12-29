// Mail to an address that can never receive it is skipped and logged where every mail
// leaves (api/v1/email/send.mjs), never handed to Resend: the reserved top-level names
// .invalid, .test, .example and .localhost, and example.com, example.net, example.org.
// .demo and .local are not skipped here (deploy/demo-cleanup.sql deals with those).
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

// A configured live server, with Resend's network calls caught here.
Object.assign(process.env, { NODE_ENV: 'production', RESEND_API_KEY: 'not-a-real-key', EMAIL_RESEND_DISABLED: '' });
const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
  return new Response(JSON.stringify({ id: 'sent-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const { undeliverable, send, sendOnce } = await import('../../api/v1/email/send.mjs');

let warned = [];
const realWarn = console.warn;
before(() => { console.warn = (...a) => warned.push(a.join(' ')); });
after(() => { console.warn = realWarn; globalThis.fetch = realFetch; });
const mail = (to) => ({ to, subject: 'Your trial ends in 3 days', html: '<p>x</p>', text: 'x' });

describe('which addresses can never receive mail', () => {
  const never = [
    'owner@demo-plan-trial.demo-portfolio.invalid', 'a@invalid', 'a@b.test', 'a@test', 'a@host.example', 'a@example',
    'a@localhost', 'a@app.localhost', 'a@example.com', 'a@example.net', 'a@example.org', 'a@mail.example.org',
    'A@EXAMPLE.COM', 'a@example.com.', 'Olive Owner <olive@example.com>', ' a@x.INVALID ',
  ];
  const can = [
    'a@report.farm', 'owner@demo-buyer.demo', 'admin@demo-buyer.local', 'a@notexample.com', 'a@example.co',
    'a@example.com.au', 'a@testing.com', 'a@latest', 'a@mytest.farm', 'invalid@report.farm', 'Ops <ops@report.farm>',
  ];
  for (const a of never) test(`never: ${a}`, () => assert.equal(undeliverable(a), true));
  for (const a of can) test(`can: ${a}`, () => assert.equal(undeliverable(a), false));
  test('something that is not an address is left for Resend to judge', () => {
    for (const a of ['', null, undefined, 'no-at-sign', '@example.com', 'a@']) assert.equal(undeliverable(a), false, String(a));
  });
});

describe('sending', () => {
  test('to a reserved address only: nothing reaches Resend, the skip is logged, and it is not a success', async () => {
    calls.length = 0; warned = [];
    const r = await sendOnce(mail('owner@demo-plan-trial.demo-portfolio.invalid'));
    assert.deepEqual(r, { ok: false, skipped: true, error: 'undeliverable_recipient', transient: false });
    assert.equal(calls.length, 0);
    assert.equal(warned.length, 1);
    assert.match(warned[0], /skipped owner@demo-plan-trial\.demo-portfolio\.invalid: a reserved domain/);
  });
  test('send() does not retry a skip', async () => {
    calls.length = 0; warned = [];
    const started = Date.now();
    const r = await send(mail(['a@example.com', 'b@x.test']));
    assert.equal(r.skipped, true);
    assert.equal(calls.length, 0);
    assert.equal(warned.length, 2);
    assert.ok(Date.now() - started < 200, 'no backoff');
  });
  test('to a mix: only the addresses that can receive mail are sent to', async () => {
    calls.length = 0; warned = [];
    const r = await sendOnce(mail(['a@example.org', 'owner@demo-buyer.demo', 'b@farm.localhost', 'ops@report.farm']));
    assert.equal(r.ok, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /resend/);
    assert.deepEqual(calls[0].body.to, ['owner@demo-buyer.demo', 'ops@report.farm']);
    assert.equal(warned.length, 2);
  });
  test('to an ordinary address: sent as before', async () => {
    calls.length = 0; warned = [];
    const r = await sendOnce(mail('ops@report.farm'));
    assert.deepEqual(r, { ok: true, id: 'sent-1' });
    assert.deepEqual(calls.map((c) => c.body.to), [['ops@report.farm']]);
    assert.equal(warned.length, 0);
  });
});
