// join-contact: the contact form's address and bot-check key, the contact admin's
// labels, who hears of a new chat conversation, closing a suspended account's live
// connections, and the contact page and social-image notes (docs/core/join-contact.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Loading these modules builds a database pool. These settings point nowhere; nothing
// tested here reaches the database.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const C = await import('../../api/v1/contact.mjs');
const A = await import('../../api/v1/contact_admin.mjs');
const T = await import('../../api/v1/email/templates.mjs');
const { roomsFor, publishChatEvent } = await import('../../api/v1/lib/chat-relay.mjs');
const { chatListeners } = await import('../../api/v1/chat/conversations.mjs');
const { liveOf } = await import('../../api/v1/farm/features/customers/rules.mjs');
const { clientIp: sharedClientIp } = await import('../../api/v1/lib/hardening.mjs');

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(APP, p), 'utf8');
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const TEN = '33333333-3333-4333-8333-333333333333';

// ---- the contact form's address ------------------------------------------------------

test('the contact form counts the address our own proxy saw, as the rest of the server does', () => {
  const req = (xff, sock = '10.0.0.9') => ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: sock } });
  // Behind the proxy the last entry is the one it added; the first could be written by anyone.
  assert.equal(C.clientIp(req('203.0.113.7, 198.51.100.4'), { TRUST_PROXY: '1' }), '198.51.100.4');
  assert.equal(C.clientIp(req('203.0.113.7, 198.51.100.4'), { TRUST_PROXY: '1' }), sharedClientIp(req('203.0.113.7, 198.51.100.4'), { TRUST_PROXY: '1' }));
  // Without TRUST_PROXY the header is ignored.
  assert.equal(C.clientIp(req('203.0.113.7'), {}), '10.0.0.9');
  assert.equal(C.clientIp(req('203.0.113.7'), { TRUST_PROXY: '0' }), '10.0.0.9');
  // Only a real address is kept (the limit and the saved row store it as one).
  assert.equal(C.clientIp(req('not-an-ip'), { TRUST_PROXY: '1' }), '10.0.0.9');
  assert.equal(C.clientIp(req(undefined, 'garbage'), {}), null);
  assert.equal(C.clientIp(req('::1'), { TRUST_PROXY: '1' }), '::1');
  assert.equal(C.clientIp({ headers: {} }, {}), null);
});

test('a port or brackets the proxy writes do not put every visitor in the proxy\'s bucket', () => {
  const req = (xff) => ({ headers: { 'x-forwarded-for': xff }, socket: { remoteAddress: '10.0.0.9' } });
  assert.equal(C.clientIp(req('203.0.113.7, 198.51.100.7:4567'), { TRUST_PROXY: '1' }), '198.51.100.7');
  assert.equal(C.clientIp(req('[2001:db8::1]'), { TRUST_PROXY: '1' }), '2001:db8::1');
  assert.equal(C.clientIp(req('[2001:db8::1]:443'), { TRUST_PROXY: '1' }), '2001:db8::1');
  // Still only real addresses: a forged first entry never counts, junk falls back to the socket.
  assert.equal(C.clientIp(req('198.51.100.7:4567, junk'), { TRUST_PROXY: '1' }), '10.0.0.9');
  assert.equal(C.bareIp('999.1.1.1:80'), null);
  assert.equal(C.bareIp('[10.0.0.1]'), null);
  assert.equal(C.bareIp(undefined), null);
});

test('the contact page gets the public site key from the server, and nothing else', () => {
  assert.deepEqual(C.publicConfig({ TURNSTILE_SITE_KEY: '0xKEY', TURNSTILE_SECRET_KEY: 'secret' }), { bot_check_key: '0xKEY' });
  assert.deepEqual(C.publicConfig({}), { bot_check_key: null });
  assert.deepEqual(C.publicConfig({ TURNSTILE_SITE_KEY: '' }), { bot_check_key: null });
  assert.doesNotMatch(JSON.stringify(C.publicConfig({ TURNSTILE_SITE_KEY: 'k', TURNSTILE_SECRET_KEY: 'secret' })), /secret/);
});

// ---- contact admin -------------------------------------------------------------------

test('the admin list shows farm labels beside old and new codes, and keeps the codes', () => {
  const old = A.withLabels({ id: 'x', industry: 'water', mission_line: 'leak_loss' });
  assert.equal(old.industry, 'water');
  assert.equal(old.industry_label, 'Row crops');
  assert.equal(old.mission_line_label, 'Crop health');
  const now = A.withLabels({ industry: 'buyer', mission_line: 'reports' });
  assert.deepEqual([now.industry_label, now.mission_line_label], ['Agribusiness or buyer', 'Reports and alerts']);
  const none = A.withLabels({ industry: null, mission_line: 'something_else' });
  assert.deepEqual([none.industry_label, none.mission_line_label], ['Not given', 'something_else']);
  assert.equal(A.withLabels(undefined), undefined);
});

test('a promoted lead records the farm code, also for an old row', () => {
  assert.equal(A.leadInterest('leak_loss'), 'crop_health');
  assert.equal(A.leadInterest('ops'), 'reports');
  assert.equal(A.leadInterest('yield_risk'), 'yield_risk');
  assert.equal(A.leadInterest('something_else'), 'something_else');
  assert.equal(A.leadInterest(null), null);
});

// ---- who hears of a new conversation -------------------------------------------------

test('a new conversation goes to the chat administrators\' room and to each member\'s own room', () => {
  assert.deepEqual(roomsFor(TEN, 'c', 'chat.conversation.created', [U1, U2, U1, 'nonsense', null]),
    [`chat:tenant:${TEN}`, `chat:user:${U1}`, `chat:user:${U2}`]);
  assert.deepEqual(roomsFor(TEN, 'c', 'chat.conversation.created'), [`chat:tenant:${TEN}`]);
  // Per-message events stay in the conversation's room; members are not added to them.
  assert.deepEqual(roomsFor(TEN, 'c1', 'chat.message.sent', [U1]), [`chat:${TEN}:c1`]);
  assert.deepEqual(roomsFor(TEN, null, 'chat.message.sent'), []);
  assert.deepEqual(roomsFor(null, 'c1', 'chat.conversation.created', [U1]), []);
});

test('the relay emits once to all the rooms, and never throws', () => {
  const calls = [];
  const io = { to: (rooms) => ({ emit: (type, env) => calls.push({ rooms, type, env }) }) };
  publishChatEvent(io, 'chat.conversation.created', { tenant_id: TEN, conversation_id: 'c', subject: 'Hi' }, { userIds: [U1] });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].rooms, [`chat:tenant:${TEN}`, `chat:user:${U1}`]);
  assert.equal(calls[0].env.payload.subject, 'Hi');
  assert.equal(JSON.stringify(calls[0].env).includes(U1), false, 'the member list is not sent to anyone');
  publishChatEvent(io, 'chat.message.sent', { tenant_id: TEN, conversation_id: 'c' });
  assert.deepEqual(calls[1].rooms, [`chat:${TEN}:c`]);
  publishChatEvent(null, 'chat.conversation.created', { tenant_id: TEN });
  publishChatEvent({ to: () => { throw new Error('down'); } }, 'chat.conversation.created', { tenant_id: TEN });
  assert.equal(calls.length, 2);
});

test('only members who could open the conversation hear of it', () => {
  const ids = chatListeners([
    { id: U1, roles: ['sales:manage'] },                                   // sales
    { id: U2, roles: ['farm:view'] },                                      // a viewer: no chat
    { id: TEN, roles: [], permissions: new Set(['crm.chat.read']) },      // chat through a database role
    { id: 'not-an-id', roles: ['sales:manage'] },
    { id: '44444444-4444-4444-8444-444444444444', roles: ['sales:manage'], supplier_id: U1 }, // limited to one supplier
    null,
  ]);
  assert.deepEqual(ids, [U1, TEN]);
  assert.deepEqual(chatListeners(undefined), []);
});

// ---- suspending closes live connections ----------------------------------------------

test('suspending picks out exactly that account\'s live connections', () => {
  const s = (tenant) => ({ data: tenant === undefined ? {} : { tenant: { id: tenant } } });
  const all = [s(TEN), s(U1), s(TEN), s(undefined), {}, null];
  assert.equal(liveOf(all, TEN).length, 2);
  assert.equal(liveOf(all, U2).length, 0);
  assert.equal(liveOf(all, null).length, 0);
  assert.equal(liveOf(all, undefined).length, 0);
  assert.equal(liveOf(undefined, TEN).length, 0);
});

// ---- the welcome email ----------------------------------------------------------------

test('the welcome email makes no promise about changing emails from a profile', () => {
  const t = T.welcome({ first_name: 'Ann', tenant_name: 'Bee Farms' });
  assert.doesNotMatch(t.text + t.html, /from your profile/i);
  for (const re of [/RWR/, /sentinel/i, /leak/i, /water utility/i, /AlphaGeo/i]) assert.doesNotMatch(t.subject + t.text + t.html, re, String(re));
});

// ---- the contact page -----------------------------------------------------------------

const contact = read('contact.html');

test('the contact page draws the bot check with the server\'s key, not a placeholder', () => {
  assert.doesNotMatch(contact, /data-sitekey=/);
  assert.doesNotMatch(contact, /0x0{20,}/);
  assert.match(contact, /\/api\/v1\/contact\/config/);
  assert.match(contact, /turnstile\/v0\/api\.js\?render=explicit/);
  assert.match(contact, /turnstile_token:\s+turnstile_token/);
});

test('with no bot check on the page, nobody is asked to complete one', () => {
  // No key: the empty box is hidden. A refused check only asks for a retry when a check was drawn.
  assert.match(contact, /if \(!key\) \{ if \(box\) box\.style\.display = 'none'; return; \}/);
  assert.match(contact, /s\.onerror = \(\) => \{ box\.style\.display = 'none'; \}/);
  assert.match(contact, /codes\.includes\('captcha_failed'\) && botWidget !== null/);
  assert.match(contact, /Please email ops@report\.farm/);
});

test('the contact page has no unconfirmed office line or old labels', () => {
  for (const re of [/Remote-first/i, /US-based/i, /Autonomous/i, /Pilot v0\.9/, /Data Layer/, /Command Center/]) assert.doesNotMatch(contact, re, String(re));
});

test('the contact footer matches the other pages, and every link it makes lands', () => {
  const footer = contact.slice(contact.indexOf('<footer'));
  const column = (html, name) => (html.slice(html.indexOf('<footer')).match(new RegExp(`<div><h5>${name}</h5>[\\s\\S]*?</div>`)) || [])[0];
  const company = read('company.html');
  for (const name of ['Industries', 'Platform']) {
    assert.ok(column(contact, name), name);
    assert.equal(column(contact, name), column(company, name), `${name} column as on company.html`);
  }
  // Solutions: the same label as the other pages for every section it links. The
  // crop-health and supplier sections still carry old ids (#leak-detection,
  // #physical-ai) that the contact page may not name (copy-contact test), so they are
  // left out until those ids are renamed.
  const links = (html) => new Map([...column(html, 'Solutions').matchAll(/href="\.\/solutions\.html#([a-z-]+)">([^<]+)</g)].map((m) => [m[1], m[2]]));
  const ours = links(contact), theirs = links(company);
  assert.ok(ours.size >= 2);
  for (const [id, label] of ours) assert.equal(label, theirs.get(id), `solutions.html#${id}`);
  for (const [, page, id] of footer.matchAll(/href="\.\/(solutions|industries|platform)\.html#([a-z-]+)"/g)) {
    assert.match(read(`${page}.html`), new RegExp(`id="${id}"`), `${page}.html#${id}`);
  }
  assert.match(footer, /industries\.html#coops/);
  assert.doesNotMatch(footer, />Integrations</);
});

// ---- social images --------------------------------------------------------------------

test('every page\'s social image is a file that exists', () => {
  for (const page of ['index.html', 'solutions.html', 'industries.html', 'platform.html', 'company.html', 'contact.html']) {
    const html = read(page);
    for (const [, url] of html.matchAll(/<meta (?:property="og:image"|name="twitter:image") content="https:\/\/report\.farm\/([^"]+)"/g)) {
      assert.ok(existsSync(join(APP, 'public', url)), `${page}: ${url}`);
    }
  }
});

test('the social-image notes list only files that exist', () => {
  const readme = read('public/og/README.md');
  for (const [, name] of readme.matchAll(/`([a-z-]+\.(?:svg|png))`/g)) {
    assert.ok(existsSync(join(APP, 'public', 'og', name)), name);
  }
  assert.doesNotMatch(readme, /`[a-z-]+\.png`/);
});
