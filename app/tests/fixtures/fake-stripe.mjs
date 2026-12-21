// A stand-in for Stripe's API: no network, objects in memory. The app's Stripe client
// is pointed here with STRIPE_API_BASE=http://127.0.0.1:<port>.
//
//   const fake = await startFakeStripe(fakePort(1));
//   fake.subscriptions.set('sub_1', fake.subscription({ id: 'sub_1', customer: 'cus_1', price: 'price_x' }));
//   await fake.postEvent(apiUrl, secret, { type: 'customer.subscription.updated', object: {...} });
//   fake.requests   every call, with its form fields, idempotency key and API version
//   fake.failNext   'GET /v1/subscriptions' → how many such calls answer 500 first
//   fake.delayMs    'GET /v1/subscriptions' → answer such calls this much later (bursts)
//
// Covers what the app calls today: customers, checkout sessions (create, read with
// line_items, list, expire), billing portal sessions and configurations, subscriptions
// (read, list, update, cancel), invoices (read, list), prices (create, read with tiers, list by
// lookup key), products (create, read), and for the trial card check setup intents (read)
// and payment methods (read, detach). Later work adds what it needs here.
//   fake.price({ unit_amount, interval })   a price as Stripe returns it, stored
//   fake.paySession(id)                     what paying a checkout page does to it
//   fake.completeSetup(id, { fingerprint }) finishing a setup-mode page with a card
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';

const id = (prefix) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
const now = () => Math.floor(Date.now() / 1000);

export async function startFakeStripe(port) {
  const fake = {
    requests: [], customers: new Map(), sessions: new Map(), subscriptions: new Map(), invoices: new Map(),
    setupIntents: new Map(), paymentMethods: new Map(),
    prices: new Map(), products: new Map(), portalConfigs: new Map(),
    failNext: {}, delayMs: {},
    // The customer finishes a setup-mode checkout page with a card: a payment method
    // attached to the customer, a succeeded SetupIntent, the session complete. → the session.
    completeSetup(sessionId, { fingerprint = id('fp'), wallet = null, type = 'card' } = {}) {
      const s = fake.sessions.get(sessionId);
      const pm = { id: id('pm'), object: 'payment_method', type, customer: s.customer,
        card: type === 'card' ? { brand: 'visa', last4: '4242', fingerprint, wallet: wallet ? { type: wallet } : null } : undefined };
      fake.paymentMethods.set(pm.id, pm);
      const si = { id: id('seti'), object: 'setup_intent', status: 'succeeded', customer: s.customer, payment_method: pm.id };
      fake.setupIntents.set(si.id, si);
      Object.assign(s, { status: 'complete', setup_intent: si.id });
      return s;
    },
    // A price as Stripe returns it. interval null: a one-time price. tiers: graduated.
    price({ id: priceId = id('price'), unit_amount = null, interval = 'year', tiers = null, tax_behavior = 'exclusive',
      currency = 'usd', active = true, product = 'prod_test', lookup_key = null } = {}) {
      const p = { id: priceId, object: 'price', active, currency, tax_behavior, product, lookup_key,
        type: interval ? 'recurring' : 'one_time',
        recurring: interval ? { interval, interval_count: 1, usage_type: 'licensed' } : null,
        billing_scheme: tiers ? 'tiered' : 'per_unit', tiers_mode: tiers ? 'graduated' : null,
        unit_amount: tiers ? null : unit_amount,
        tiers: tiers ? tiers.map((t) => ({ up_to: t.up_to === 'inf' ? null : t.up_to, unit_amount: t.unit_amount ?? null, flat_amount: t.flat_amount ?? null })) : null,
        transform_quantity: null };
      fake.prices.set(p.id, p);
      return p;
    },
    // Paying a checkout page: it completes, and a subscription page makes a subscription.
    paySession(sessionId, { paid = true } = {}) {
      const x = fake.sessions.get(sessionId);
      x.status = 'complete'; x.payment_status = paid ? 'paid' : 'unpaid';
      if (x.mode === 'subscription') {
        const item = x.line_items.data[0];
        const sub = fake.subscription({ customer: x.customer, price: item.price.id });
        sub.items.data[0].quantity = item.quantity;
        fake.subscriptions.set(sub.id, sub);
        x.subscription = sub.id;
      }
      return x;
    },
    // A subscription as Stripe returns it (periods on the items).
    subscription({ id: subId = id('sub'), customer, price, status = 'active', start = now(), end = now() + 30 * 86_400, metadata = {} }) {
      return {
        id: subId, object: 'subscription', customer, status, metadata, cancel_at_period_end: false, canceled_at: null, trial_end: null,
        items: { object: 'list', data: [{ id: id('si'), object: 'subscription_item', price: { id: price, object: 'price' }, quantity: 1,
          current_period_start: start, current_period_end: end }] },
      };
    },
    // Sign an event the way Stripe does and POST it to the app.
    async postEvent(url, secret, { id: evtId = id('evt'), type, object, timestamp, signWith = secret } = {}) {
      const payload = JSON.stringify({ id: evtId, object: 'event', type, created: now(), data: { object } });
      const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: signWith, timestamp });
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload });
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
      return { status: r.status, json, id: evtId };
    },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
  const idem = new Map();
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  const error = (res, status, code, message) =>
    send(res, status, { error: { type: status >= 500 ? 'api_error' : 'invalid_request_error', code, message } }, { 'stripe-should-retry': 'false' });

  const server = http.createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    const url = new URL(req.url, 'http://x');
    const form = Object.fromEntries(new URLSearchParams(text));
    const body = nested(new URLSearchParams(text));
    const call = { method: req.method, path: url.pathname, form, idempotencyKey: req.headers['idempotency-key'] ?? null,
      apiVersion: req.headers['stripe-version'] ?? null, auth: req.headers.authorization ?? null };
    fake.requests.push(call);
    if (!/^Bearer sk_test_/.test(call.auth ?? '')) return error(res, 401, 'api_key_invalid', 'Invalid API key');

    const route = `${req.method} ${url.pathname.replace(/\/[a-z]+_[A-Za-z0-9]+$/, '')}`;
    if (fake.delayMs[route] > 0) await new Promise((r) => setTimeout(r, fake.delayMs[route]));
    if (fake.failNext[route] > 0) { fake.failNext[route] -= 1; return error(res, 500, 'api_error', 'stand-in failure'); }

    // Stripe replays the first answer for a repeated key.
    const key = call.idempotencyKey && req.method === 'POST' ? `${url.pathname} ${call.idempotencyKey}` : null;
    if (key && idem.has(key)) return send(res, 200, idem.get(key), { 'idempotent-replayed': 'true' });
    const created = (body) => { if (key) idem.set(key, body); return send(res, 200, body); };

    if (req.method === 'POST' && url.pathname === '/v1/customers') {
      const c = { id: id('cus'), object: 'customer', email: form.email ?? null, name: form.name ?? null };
      fake.customers.set(c.id, c);
      return created(c);
    }
    if (req.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
      const metadata = Object.fromEntries(Object.entries(form).filter(([k]) => /^metadata\[/.test(k)).map(([k, v]) => [k.slice(9, -1), v]));
      const s = { id: id('cs'), object: 'checkout.session', mode: form.mode, customer: form.customer, status: 'open', metadata,
        url: `https://checkout.stripe.test/${randomUUID()}`, allow_promotion_codes: form.allow_promotion_codes === 'true',
        payment_status: 'unpaid', subscription: null, created: now(),
        line_items: { object: 'list', data: (body.line_items ?? []).map((l) => ({ object: 'item', price: fake.prices.get(l.price) ?? { id: l.price, object: 'price' }, quantity: Number(l.quantity) })) } };
      // Stripe fills in {CHECKOUT_SESSION_ID} in success_url.
      if (form.success_url) s.success_url = form.success_url.replaceAll('{CHECKOUT_SESSION_ID}', s.id);
      fake.sessions.set(s.id, s);
      return created(s);
    }
    if (req.method === 'POST' && url.pathname === '/v1/billing_portal/configurations') {
      const c = { id: id('bpc'), object: 'billing_portal.configuration', active: true, ...body };
      fake.portalConfigs.set(c.id, c);
      return created(c);
    }
    const bpc = req.method === 'POST' && url.pathname.match(/^\/v1\/billing_portal\/configurations\/([^/]+)$/);
    if (bpc) {
      const c = fake.portalConfigs.get(bpc[1]);
      if (!c) return error(res, 404, 'resource_missing', `No such configuration: '${bpc[1]}'`);
      Object.assign(c, body);
      return send(res, 200, c);
    }
    if (req.method === 'POST' && url.pathname === '/v1/products') {
      if (body.id && fake.products.has(body.id)) return error(res, 400, 'resource_already_exists', 'Product already exists');
      const p = { id: body.id ?? id('prod'), object: 'product', active: true, name: body.name ?? '', metadata: body.metadata ?? {} };
      fake.products.set(p.id, p);
      return created(p);
    }
    const prod = req.method === 'GET' && url.pathname.match(/^\/v1\/products\/([^/]+)$/);
    if (prod) {
      const p = fake.products.get(prod[1]);
      return p ? send(res, 200, p) : error(res, 404, 'resource_missing', `No such product: '${prod[1]}'`);
    }
    if (req.method === 'POST' && url.pathname === '/v1/prices') {
      const tiers = body.tiers?.map((t) => ({ up_to: t.up_to === 'inf' ? 'inf' : Number(t.up_to), unit_amount: t.unit_amount != null ? Number(t.unit_amount) : null,
        flat_amount: t.flat_amount != null ? Number(t.flat_amount) : null }));
      if (body.lookup_key && body.transfer_lookup_key === 'true') for (const x of fake.prices.values()) if (x.lookup_key === body.lookup_key) x.lookup_key = null;
      const p = fake.price({ unit_amount: body.unit_amount != null ? Number(body.unit_amount) : null, interval: body.recurring?.interval ?? null,
        tiers, tax_behavior: body.tax_behavior ?? 'unspecified', currency: body.currency, product: body.product, lookup_key: body.lookup_key ?? null });
      return created(p);
    }
    const price = req.method === 'GET' && url.pathname.match(/^\/v1\/prices\/([^/]+)$/);
    if (price) {
      const p = fake.prices.get(price[1]);
      if (!p) return error(res, 404, 'resource_missing', `No such price: '${price[1]}'`);
      // Stripe leaves tiers out unless asked.
      const expand = [...url.searchParams.entries()].filter(([k]) => k.startsWith('expand')).map(([, v]) => v);
      return send(res, 200, expand.includes('tiers') ? p : { ...p, tiers: undefined });
    }
    if (req.method === 'GET' && url.pathname === '/v1/prices') {
      const keys = [...url.searchParams.entries()].filter(([k]) => k.startsWith('lookup_keys')).map(([, v]) => v);
      return send(res, 200, { object: 'list', has_more: false, url: url.pathname,
        data: [...fake.prices.values()].filter((x) => !keys.length || keys.includes(x.lookup_key)) });
    }
    if (req.method === 'GET' && url.pathname === '/v1/invoices') {
      return send(res, 200, { object: 'list', has_more: false, url: url.pathname,
        data: [...fake.invoices.values()].filter((x) => !url.searchParams.get('customer') || x.customer === url.searchParams.get('customer')) });
    }
    const sess = req.method === 'GET' && url.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)$/);
    if (sess) {
      const x = fake.sessions.get(sess[1]);
      return x ? send(res, 200, x) : error(res, 404, 'resource_missing', `No such checkout.session: '${sess[1]}'`);
    }
    const upd = req.method === 'POST' && url.pathname.match(/^\/v1\/subscriptions\/([^/]+)$/);
    if (upd) {
      const x = fake.subscriptions.get(upd[1]);
      if (!x) return error(res, 404, 'resource_missing', `No such subscription: '${upd[1]}'`);
      for (const it of body.items ?? []) {
        const item = x.items.data.find((i) => i.id === it.id);
        if (!item) return error(res, 400, 'resource_missing', `No such item: '${it.id}'`);
        if (it.price) item.price = fake.prices.get(it.price) ?? { id: it.price, object: 'price' };
        if (it.quantity != null) item.quantity = Number(it.quantity);
      }
      return send(res, 200, x);
    }
    if (req.method === 'POST' && url.pathname === '/v1/billing_portal/sessions') {
      return created({ id: id('bps'), object: 'billing_portal.session', customer: form.customer, url: `https://billing.stripe.test/${randomUUID()}` });
    }
    const list = (data) => send(res, 200, { object: 'list', data, has_more: false, url: url.pathname });
    const qs = url.searchParams;
    if (req.method === 'GET' && url.pathname === '/v1/checkout/sessions') {
      return list([...fake.sessions.values()].filter((x) => (!qs.get('customer') || x.customer === qs.get('customer'))
        && (!qs.get('status') || x.status === qs.get('status'))));
    }
    const expire = req.method === 'POST' && url.pathname.match(/^\/v1\/checkout\/sessions\/([^/]+)\/expire$/);
    if (expire) {
      const x = fake.sessions.get(expire[1]);
      if (!x) return error(res, 404, 'resource_missing', `No such checkout.session: '${expire[1]}'`);
      if (x.status !== 'open') return error(res, 400, 'checkout_session_not_open', 'Only open sessions can be expired');
      x.status = 'expired';
      return send(res, 200, x);
    }
    if (req.method === 'GET' && url.pathname === '/v1/subscriptions') {
      const st = qs.get('status');
      return list([...fake.subscriptions.values()].filter((x) => (!qs.get('customer') || x.customer === qs.get('customer'))
        && (st === 'all' || (st ? x.status === st : x.status !== 'canceled'))));
    }
    const inv = req.method === 'GET' && url.pathname.match(/^\/v1\/invoices\/([^/]+)$/);
    if (inv) {
      const x = fake.invoices.get(inv[1]);
      return x ? send(res, 200, x) : error(res, 404, 'resource_missing', `No such invoice: '${inv[1]}'`);
    }
    // Cancel at once (DELETE, as stripe-node's subscriptions.cancel sends it).
    const cancel = req.method === 'DELETE' && url.pathname.match(/^\/v1\/subscriptions\/([^/]+)$/);
    if (cancel) {
      const s = fake.subscriptions.get(cancel[1]);
      if (!s) return error(res, 404, 'resource_missing', `No such subscription: '${cancel[1]}'`);
      if (s.status === 'canceled') return error(res, 400, 'subscription_canceled', 'This subscription is already canceled.');
      Object.assign(s, { status: 'canceled', canceled_at: now(), ended_at: now() });
      return send(res, 200, s);
    }
    const sub = req.method === 'GET' && url.pathname.match(/^\/v1\/subscriptions\/([^/]+)$/);
    if (sub) {
      const s = fake.subscriptions.get(sub[1]);
      return s ? send(res, 200, s) : error(res, 404, 'resource_missing', `No such subscription: '${sub[1]}'`);
    }
    const seti = req.method === 'GET' && url.pathname.match(/^\/v1\/setup_intents\/([^/]+)$/);
    if (seti) {
      const x = fake.setupIntents.get(seti[1]);
      return x ? send(res, 200, x) : error(res, 404, 'resource_missing', `No such setupintent: '${seti[1]}'`);
    }
    const pmGet = req.method === 'GET' && url.pathname.match(/^\/v1\/payment_methods\/([^/]+)$/);
    if (pmGet) {
      const x = fake.paymentMethods.get(pmGet[1]);
      return x ? send(res, 200, x) : error(res, 404, 'resource_missing', `No such PaymentMethod: '${pmGet[1]}'`);
    }
    const detach = req.method === 'POST' && url.pathname.match(/^\/v1\/payment_methods\/([^/]+)\/detach$/);
    if (detach) {
      const x = fake.paymentMethods.get(detach[1]);
      if (!x) return error(res, 404, 'resource_missing', `No such PaymentMethod: '${detach[1]}'`);
      if (!x.customer) return error(res, 400, null, 'The payment method you provided is not attached to a customer so detachment is impossible.');
      x.customer = null;
      return send(res, 200, x);
    }
    return error(res, 404, 'unknown_route', `The stand-in has no ${req.method} ${url.pathname}`);
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  return fake;
}

// Stripe's form encoding (a[b][0][c]=v) back into objects and arrays.
function nested(params) {
  const root = {};
  for (const [key, value] of params) {
    const parts = key.replace(/\]/g, '').split('[');
    let at = root;
    parts.forEach((p, i) => {
      const last = i === parts.length - 1;
      const nextIsIndex = !last && /^\d+$/.test(parts[i + 1]);
      if (last) { at[p] = value; return; }
      at[p] ??= nextIsIndex ? [] : {};
      at = at[p];
    });
  }
  return root;
}
