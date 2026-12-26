// join-contact through the API: the contact form's hourly limit behind our proxy, the
// contact admin's labels and promoted leads, a new conversation reaching its members
// live, and suspending a customer closing its live connections at once
// (docs/core/join-contact.md).
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const H = await import('./harness.mjs');
const VERIFY_PORT = H.fakePort(1);
// The API process is started with this environment, so set it before start().
Object.assign(process.env, {
  TRUST_PROXY: '1',
  TURNSTILE_SECRET_KEY: 'stand-in-secret',
  TURNSTILE_SITE_KEY: 'stand-in-site-key',
  SELF_SIGNUP: '0',
  TURNSTILE_VERIFY_URL: `http://127.0.0.1:${VERIFY_PORT}/turnstile/v0/siteverify`,
  // Long enough that only the suspension itself can close a connection during a test.
  SOCKET_RECHECK_MS: '600000',
});
const { start, stop, login, PORT } = H;
const { io: connect } = await import('socket.io-client');
const ORIGIN = `http://127.0.0.1:${PORT}`;
const one = async (sql, params) => (await H.db.query(sql, params)).rows[0];

// Cloudflare's stand-in: 'good-token' passes.
const verifier = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const f = new URLSearchParams(body);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ success: f.get('secret') === 'stand-in-secret' && f.get('response') === 'good-token' }));
  });
});

let staff, sales, viewer, rival;
before(async () => {
  await new Promise((r) => verifier.listen(VERIFY_PORT, '127.0.0.1', r));
  await start();
  [staff, sales, viewer, rival] = await Promise.all([
    login('admin', 'demo-buyer'), login('sales', 'demo-buyer'), login('viewer', 'demo-buyer'), login('sales', 'acme-produce')]);
});
after(async () => { await stop(); await new Promise((r) => verifier.close(r)); });

// ---- the contact form behind our proxy ----------------------------------------------
let n = 0;
const form = () => ({
  first_name: 'Ann', last_name: 'Bee', email: `ann${++n}@bee-farms.example`, company: 'Bee Farms',
  industry: 'row_crops', mission_line: 'crop_health', message: 'Two hundred acres of corn near Ames, Iowa.',
  consent_privacy: true, turnstile_token: 'good-token',
});
const post = (body, xff) => fetch(`${ORIGIN}/api/v1/contact`, {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-forwarded-for': xff },
});

describe('the contact form with TRUST_PROXY=1', () => {
  test('the hourly limit counts the address our proxy added, whatever the caller wrote before it', async () => {
    await H.db.query('DELETE FROM public.contact_rate_limit');
    const proxySaw = '198.51.100.7';
    for (let i = 1; i <= 5; i++) {
      const f = form();
      const r = await post(f, `203.0.113.${i}, ${proxySaw}`);
      assert.equal(r.status, 201, await r.text());
      assert.equal((await one('SELECT host(ip) AS ip FROM public.contact_submission WHERE email = $1', [f.email])).ip, proxySaw);
    }
    // A sixth from the same proxy-seen address is refused, though the caller changed its own entry.
    const r = await post(form(), `203.0.113.99, ${proxySaw}`);
    assert.equal(r.status, 429);
    // Another address is not affected.
    assert.equal((await post(form(), '203.0.113.99, 198.51.100.8')).status, 201);
  });
});

describe('the contact page\'s bot-check key', () => {
  // GET /api/v1/contact/config is answered by contact.mjs config(), but the route is
  // wired in api/v1/index.mjs, which this change may not edit (docs/core/join-contact.md).
  // It must pass without sign-in, even with sign-up off.
  test('anyone can fetch the public site key, and never the secret', async () => {
    const r = await fetch(`${ORIGIN}/api/v1/contact/config`);
    const text = await r.text();
    assert.equal(r.status, 200, text);
    assert.equal(JSON.parse(text).data.bot_check_key, 'stand-in-site-key');
    assert.doesNotMatch(text, /stand-in-secret/);
  });
});

// ---- the contact admin ------------------------------------------------------------------
describe('contact admin', () => {
  test('old rows read with farm labels, and promoting one stores the farm code', async () => {
    const id = randomUUID();
    await H.db.query(
      `INSERT INTO public.contact_submission (id, first_name, last_name, email, company, industry, mission_line, message, consent_privacy)
       VALUES ($1, 'Old', 'Row', $2, 'Old Farms', 'water', 'leak_loss', 'A row saved by the form before the farm codes.', true)`,
      [id, `old-${id}@farms.example`]);
    const list = await staff.get('/contact/admin/list?limit=200');
    assert.equal(list.status, 200, list.text);
    const item = list.data.items.find((x) => x.id === id);
    assert.equal(item.industry, 'water', 'the stored code is unchanged');
    assert.deepEqual([item.industry_label, item.mission_line_label], ['Row crops', 'Crop health']);
    const detail = await staff.get(`/contact/admin/${id}`);
    assert.equal(detail.data.mission_line_label, 'Crop health');
    // Only staff.
    assert.equal((await sales.get('/contact/admin/list')).status, 403);

    const promoted = await staff.post(`/contact/admin/${id}/promote`, { tenant_id: staff.tenant });
    assert.equal(promoted.status, 201, promoted.text);
    assert.equal(promoted.data.lead.interest, 'crop_health');
    const lead = await one('SELECT interest, source, tenant_id FROM sales.lead WHERE id = $1', [promoted.data.lead.id]);
    assert.deepEqual([lead.interest, lead.source, lead.tenant_id], ['crop_health', 'Direct', staff.tenant]);
    // The original message is kept on the lead as a note.
    const note = await one('SELECT body, tenant_id FROM sales.note WHERE lead_id = $1', [promoted.data.lead.id]);
    assert.ok(note, 'a note was written');
    assert.equal(note.tenant_id, staff.tenant);
    assert.match(note.body, /A row saved by the form before the farm codes\./);
    // Promoting again changes nothing.
    const again = await staff.post(`/contact/admin/${id}/promote`, { tenant_id: staff.tenant });
    assert.equal(again.data.already_promoted, true);
    assert.equal(again.data.lead.id, promoted.data.lead.id);
  });
});

// ---- live connections -------------------------------------------------------------------
const open = (who) => new Promise((resolve, reject) => {
  const s = connect(ORIGIN, { auth: { token: who.token }, transports: ['websocket'], reconnection: false, timeout: 10_000 });
  s.once('connect', () => resolve(s));
  s.once('connect_error', (e) => { s.close(); reject(e); });
});
const heard = (s, type, ms = 2500) => new Promise((resolve) => {
  const t = setTimeout(() => { s.off(type, on); resolve(null); }, ms);
  function on(env) { clearTimeout(t); s.off(type, on); resolve(env); }
  s.on(type, on);
});

describe('opening a conversation with members', () => {
  test('a long member list is refused before anything is written', async () => {
    const before = (await one('SELECT count(*)::int AS n FROM chat.conversation WHERE tenant_id = $1', [staff.tenant])).n;
    const many = Array.from({ length: 101 }, () => randomUUID());
    const r = await staff.post('/chat/conversations', { scope_kind: 'team', scope_id: randomUUID(), subject: 'Too many', member_user_ids: many });
    assert.equal(r.status, 400, r.text);
    assert.match(r.text, /member_user_ids_too_many/);
    assert.equal((await one('SELECT count(*)::int AS n FROM chat.conversation WHERE tenant_id = $1', [staff.tenant])).n, before);
    const bad = await staff.post('/chat/conversations', { scope_kind: 'team', scope_id: randomUUID(), member_user_ids: 'everyone' });
    assert.equal(bad.status, 400, bad.text);
  });
});

describe('live connections', () => {
  test('a new conversation reaches its members who use chat, and nobody else', async () => {
    const socks = await Promise.all([sales, viewer, rival].map(open));
    try {
      const [sS, vS, rS] = socks;
      const waits = [heard(sS, 'chat.conversation.created'), heard(vS, 'chat.conversation.created'), heard(rS, 'chat.conversation.created')];
      const made = await staff.post('/chat/conversations', {
        scope_kind: 'team', scope_id: randomUUID(), subject: 'For the members', member_user_ids: [sales.id, viewer.id, rival.id],
      });
      assert.equal(made.status, 201, made.text);
      const [s, v, r] = await Promise.all(waits);
      assert.equal(s?.payload?.subject, 'For the members', 'a member who uses chat hears it');
      assert.equal(s.payload.conversation_id, made.data.id);
      assert.equal(v, null, 'a member who cannot open chat is not told');
      assert.equal(r, null, 'someone from another customer is never told');
      // It arrives once, not once per room.
      const twice = heard(sS, 'chat.conversation.created', 800);
      const other = await staff.post('/chat/conversations', { scope_kind: 'team', scope_id: randomUUID(), subject: 'Not theirs' });
      assert.equal(other.status, 201);
      assert.equal(await twice, null, 'not a member of the second one');
      // Someone from another customer never becomes a member row.
      const rows = await H.db.query('SELECT user_id FROM chat.conversation_member WHERE conversation_id = $1', [made.data.id]);
      const ids = rows.rows.map((x) => x.user_id);
      assert.ok(ids.includes(sales.id) && ids.includes(viewer.id));
      assert.equal(ids.includes(rival.id), false, 'no member row for another customer\'s person');
    } finally { for (const s of socks) s.close(); }
  });

  test('suspending a customer closes its live connections at once, and only its own', async () => {
    const slug = `jc-live-${Date.now()}`;
    const made = await staff.post('/tenants', { slug, display_name: `Test ${slug}` });
    assert.equal(made.status, 201, made.text);
    const theirs = await open(await login('ops', slug));
    const ours = await open(sales);
    try {
      const gone = new Promise((resolve) => theirs.once('disconnect', () => resolve(true)));
      const kept = new Promise((resolve) => ours.once('disconnect', () => resolve(false)));
      const t0 = Date.now();
      const r = await staff.post(`/farm/customers/${made.data.id}/suspend`, { reason: 'Invoice unpaid' });
      assert.equal(r.status, 200, r.text);
      assert.equal(await Promise.race([gone, new Promise((res) => setTimeout(() => res(false), 3000))]), true, 'disconnected');
      assert.ok(Date.now() - t0 < 3000);
      assert.equal(await Promise.race([kept, new Promise((res) => setTimeout(() => res(true), 500))]), true, 'another customer stays connected');
      // The audit row is written after the answer; give it a moment.
      let audit = null;
      for (let i = 0; i < 20 && !audit; i++) {
        audit = await one(
          `SELECT payload FROM iam.audit_event WHERE action = 'customers.suspend' AND resource_id = $1 ORDER BY created_at DESC LIMIT 1`, [made.data.id]);
        if (!audit) await new Promise((res) => setTimeout(res, 100));
      }
      assert.ok(audit, 'the suspension is audited');
      assert.equal(audit.payload.live_closed, 1);
    } finally { theirs.close(); ours.close(); }
  });
});
