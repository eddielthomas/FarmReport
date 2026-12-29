// The public contact form: farm codes (old codes still accepted), the captcha, and the
// labels its emails carry. A stand-in for Cloudflare's siteverify answers the captcha.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const H = await import('./harness.mjs');
const VERIFY_PORT = H.fakePort(1);
// The API process is started with this environment, so set it before start().
Object.assign(process.env, {
  TURNSTILE_SECRET_KEY: 'stand-in-secret',
  TURNSTILE_VERIFY_URL: `http://127.0.0.1:${VERIFY_PORT}/turnstile/v0/siteverify`,
});
const { start, stop, raw, serverLog } = H;
const db = { query: (...a) => H.db.query(...a) };

// The stand-in: 'good-token' passes, anything else fails. A few tokens make it answer
// badly, as a broken or misconfigured siteverify might. It records what it was sent.
const seen = [];
const verifier = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const f = new URLSearchParams(body);
    const token = f.get('response');
    seen.push({ secret: f.get('secret'), response: token });
    if (token === 'answer-500') { res.writeHead(500); res.end('oops'); return; }
    if (token === 'answer-html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>hi</html>'); return; }
    const odd = { 'answer-string-false': 'false', 'answer-string-true': 'true', 'answer-one': 1 };
    res.writeHead(200, { 'content-type': 'application/json' });
    if (Object.hasOwn(odd, token)) { res.end(JSON.stringify({ success: odd[token] })); return; }
    const ok = f.get('secret') === 'stand-in-secret' && token === 'good-token';
    res.end(JSON.stringify(ok ? { success: true, 'error-codes': [] } : { success: false, 'error-codes': ['invalid-input-response'] }));
  });
});

before(async () => {
  await new Promise((r) => verifier.listen(VERIFY_PORT, '127.0.0.1', r));
  await start();
});
after(async () => { await stop(); await new Promise((r) => verifier.close(r)); });
// Every request comes from 127.0.0.1; the hourly limit per address is not under test here.
beforeEach(() => db.query('DELETE FROM public.contact_rate_limit'));

let n = 0;
const form = (over = {}) => ({
  first_name: 'Ann', last_name: 'Bee', email: `ann${++n}@bee-farms.example`, company: 'Bee Farms',
  industry: 'row_crops', mission_line: 'crop_health', message: 'Two hundred acres of corn near Ames, Iowa.',
  consent_privacy: true, turnstile_token: 'good-token', ...over,
});
const submit = (body) => raw('POST', '/contact', { body });
const row = async (email) => (await db.query(
  'SELECT industry, mission_line, timeline, status FROM public.contact_submission WHERE email = $1', [email])).rows[0];
const count = async () => (await db.query('SELECT count(*)::int AS n FROM public.contact_submission')).rows[0].n;

async function logged(re) {
  for (let i = 0; i < 40; i++) {
    if (re.test(serverLog())) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

test('a farm answer is filed under its farm code, and the internal email reads in farm words', async () => {
  const body = form({ industry: 'buyer', mission_line: 'crop_health', timeline: 'within_30' });
  const r = await submit(body);
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(await row(body.email), { industry: 'buyer', mission_line: 'crop_health', timeline: 'within_30', status: 'new' });
  assert.ok(await logged(/would send → [^\n]*subject=\\?"\[Contact\] Ann Bee · Bee Farms · Crop health\\?"/), serverLog().slice(-2000));
  // The acknowledgement is written, but .example is a reserved domain: it is skipped, never sent.
  assert.ok(await logged(/skipped ann\d+@bee-farms\.example: a reserved domain[^\n]*subject=\\?"We received your request — Report\.Farm\\?"/));
  assert.doesNotMatch(serverLog(), /would send → ann\d+@bee-farms\.example/);
  assert.doesNotMatch(serverLog(), /leak loss|leak_loss/);
  assert.equal(seen.at(-1).secret, 'stand-in-secret');
});

test('the old codes are still accepted and stored as the farm codes they stood for', async () => {
  const body = form({ industry: 'water', mission_line: 'leak_loss' });
  const r = await submit(body);
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(await row(body.email), { industry: 'row_crops', mission_line: 'crop_health', timeline: null, status: 'new' });
  const other = form({ industry: 'defense', mission_line: 'physical_ai' });
  assert.equal((await submit(other)).status, 201);
  assert.deepEqual(await row(other.email), { industry: 'buyer', mission_line: 'farm_map', timeline: null, status: 'new' });
});

test('without a good captcha token nothing is saved', async () => {
  const before = await count();
  for (const turnstile_token of ['', 'bad-token', 'x'.repeat(3000)]) {
    const r = await submit(form({ turnstile_token }));
    assert.equal(r.status, 400, turnstile_token.slice(0, 10));
    assert.equal(r.json.error, 'captcha_failed');
  }
  assert.equal(await count(), before);
  assert.ok(!seen.some((s) => s.response?.length > 2048), 'an overlong token is never sent on');
});

test('an answer that is not one of ours is refused before the captcha is asked', async () => {
  const before = { saved: await count(), asked: seen.length };
  for (const [over, error] of [
    [{ industry: 'oil_and_gas' }, 'industry_invalid'],
    [{ mission_line: 'pipeline' }, 'mission_line_invalid'],
    [{ industry: '' }, 'industry_required'],
    [{ timeline: '30d' }, 'timeline_invalid'],
  ]) {
    const r = await submit(form(over));
    assert.equal(r.status, 400);
    assert.equal(r.json.error, error);
  }
  assert.equal(await count(), before.saved);
  assert.equal(seen.length, before.asked);
});

test('the bot trap still answers quietly and files the request as spam', async () => {
  const body = form({ website: 'http://spam.example' });
  const r = await submit(body);
  assert.equal(r.status, 200);
  assert.equal((await row(body.email)).status, 'spam');
});

test('a siteverify that answers badly never lets a request through', async () => {
  const before = await count();
  for (const turnstile_token of ['answer-500', 'answer-html', 'answer-string-false', 'answer-string-true', 'answer-one']) {
    await db.query('DELETE FROM public.contact_rate_limit');
    const r = await submit(form({ turnstile_token }));
    assert.equal(r.status, 400, turnstile_token);
    assert.equal(r.json.error, 'captcha_failed', turnstile_token);
  }
  assert.equal(await count(), before);
});

test('a field that is not text is refused with 400, never accepted or answered with 500', async () => {
  const before = { saved: await count(), asked: seen.length };
  for (const [over, error] of [
    [{ industry: ['row_crops'] }, 'industry_invalid'],
    [{ mission_line: ['crop_health'] }, 'mission_line_invalid'],
    [{ mission_line: { toString: 1 } }, 'mission_line_invalid'],
    [{ first_name: 5 }, 'first_name_invalid'],
    [{ message: { a: 1 } }, 'message_invalid'],
    [{ turnstile_token: ['good-token'] }, 'turnstile_token_invalid'],
  ]) {
    const r = await submit(form(over));
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.equal(r.json.error, error);
    assert.doesNotMatch(r.text, /is not a function/);
  }
  const list = await submit([form()]);
  assert.equal(list.status, 400);
  assert.equal(list.json.error, 'body_invalid');
  assert.equal(await count(), before.saved);
  assert.equal(seen.length, before.asked);
});

test('a line break in a name cannot split the email subject', async () => {
  const body = form({ last_name: 'B\r\nBcc: victim@example.com' });
  const r = await submit(body);
  assert.equal(r.status, 201, r.text);
  assert.ok(await logged(/subject=\\?"\[Contact\] Ann B +Bcc: victim@example\.com · Bee Farms · Crop health\\?"/), serverLog().slice(-2000));
  const { rows } = await db.query('SELECT last_name FROM public.contact_submission WHERE email = $1', [body.email]);
  assert.doesNotMatch(rows[0].last_name, /[\r\n]/);
});

test('the hourly limit is counted before Cloudflare is asked, so failed captchas count too', async () => {
  const asked = seen.length;
  for (let i = 0; i < 5; i++) assert.equal((await submit(form({ turnstile_token: 'bad-token' }))).status, 400);
  assert.equal(seen.length, asked + 5);
  const r = await submit(form());
  assert.equal(r.status, 429);
  assert.equal(r.json.error, 'rate_limited');
  assert.equal(seen.length, asked + 5, 'siteverify is not called once the limit is reached');
});

test('x-forwarded-for is ignored unless TRUST_PROXY=1, so a new address each time does not get round the limit', async () => {
  const send = (xff, body) => fetch(`http://127.0.0.1:${H.PORT}/api/v1/contact`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': xff }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await send(`203.0.113.${i + 1}`, form())).status);
  statuses.push((await send('not-an-ip', form())).status);
  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
  const { rows } = await db.query('SELECT DISTINCT host(ip) AS ip FROM public.contact_submission WHERE ip IS NOT NULL ORDER BY 1');
  assert.ok(!rows.some((x) => x.ip.startsWith('203.0.113.')), JSON.stringify(rows));
});

test('the bot trap shares the hourly limit: past it, it still answers quietly but saves nothing', async () => {
  const email = `trap${++n}@spam.example`;
  for (let i = 0; i < 8; i++) {
    const r = await submit(form({ email, website: 'http://spam.example', message: 'x'.repeat(4000), turnstile_token: '' }));
    assert.equal(r.status, 200);
    assert.equal(r.json?.data?.id ?? r.json?.id, 'silent');
  }
  const { rows } = await db.query('SELECT count(*)::int AS n FROM public.contact_submission WHERE email = $1', [email]);
  assert.equal(rows[0].n, 5);
});
