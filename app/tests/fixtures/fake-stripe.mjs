// A stand-in for Stripe's API: no network, objects in memory. The app's Stripe client
// is pointed here with STRIPE_API_BASE=http://127.0.0.1:<port>.
//
//   const fake = await startFakeStripe(fakePort(1));
//   fake.subscriptions.set('sub_1', fake.subscription({ id: 'sub_1', customer: 'cus_1', price: 'price_x' }));
//   await fake.postEvent(apiUrl, secret, { type: 'customer.subscription.updated', object: {...} });
//   fake.requests   every call, with its form fields, idempotency key and API version
//   fake.failNext   'GET /v1/subscriptions' → how many such calls answer 500 first
//   fake.failAfter  'POST /v1/subscriptions' → how many such calls do their work, then answer 500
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
//
// Changes in the middle of a period (docs/core/pay-proration.md): subscription updates
// prorate as Stripe documents it (the unused part of the old amount credited, the rest
// of the period at the new amount charged, both as proration lines) and
//   always_invoice     → an invoice at once, paid (or open when fake.declineNext > 0;
//                        with payment_behavior pending_if_incomplete the change then waits
//                        in sub.pending_update and is not applied)
//   create_prorations  → lines left in fake.pendingItems for the next invoice
//   none               → nothing
// A price on another renewal schedule (monthly to yearly or back) needs
// billing_cycle_anchor 'now' (flexible billing mode, the default for the pinned API version,
// does not reset the period by itself; the stand-in refuses the change without it). With
// 'now', on updates and previews alike: the unused part of the old amount is credited
// (from proration_date), the new price's whole first period is charged, and the item's
// period starts at the time of the call (not applied while a declined change is pending).
// Invoice previews (POST /v1/invoices/create_preview), subscription schedules (create
// from a subscription, read, update phases, release) and:
//   fake.renew(subId)   the period ends: the schedule's next phase starts, a renewal
//                       invoice is made for the full new amount (plus any pending lines)
//   fake.balances       customer → credit left on their balance (negative: owed to them)
//   fake.taxRate        tax added to a positive invoice (0 by default)
// For the test-mode check (scripts/billing/stripe-test-check.mjs, docs/core/stripe-test-mode.md):
// customers (update, delete, on a test clock), subscriptions made directly, Stripe's test
// payment methods attached by name (pm_card_visa …; the same card name gives the same
// fingerprint; pm_card_chargeCustomerFail refuses charges, pm_card_authenticationRequired
// needs a check: both leave the invoice open), test clocks (create, read, advance: periods
// that end renew, or end the subscription when it cancels at the period end; delete: its
// customers go too), coupons, promotion codes, checkout discounts (amount_total), archiving
// products and prices, cancel_at_period_end, and
//   fake.refuseCancelWithSchedule   true: cancel_at_period_end on a subscription with a
//                                   schedule attached is refused, as Stripe might
import http from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import Stripe from 'stripe';
import { stripeTotal } from '../../api/v1/billing/pricing.mjs';

const id = (prefix) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
const now = () => Math.floor(Date.now() / 1000);

export async function startFakeStripe(port) {
  const fake = {
    requests: [], customers: new Map(), sessions: new Map(), subscriptions: new Map(), invoices: new Map(),
    setupIntents: new Map(), paymentMethods: new Map(),
    prices: new Map(), products: new Map(), portalConfigs: new Map(), schedules: new Map(),
    pendingItems: [], balances: new Map(), taxRate: 0, declineNext: 0,
    clocks: new Map(), coupons: new Map(), promotionCodes: new Map(), cardKinds: new Map(), refuseCancelWithSchedule: false,
    failNext: {}, failAfter: {}, delayMs: {},
    // The period ends: the schedule's next phase (if any) starts, and the renewal invoice
    // charges the full amount of what the subscription now holds. → { sub, invoice }
    renew(subId) {
      const sub = fake.subscriptions.get(subId);
      const item = sub.items.data[0];
      const start = item.current_period_end;
      const sch = sub.schedule ? fake.schedules.get(sub.schedule) : null;
      if (sch?.status === 'active') {
        const next = sch.phases.find((p) => p.start_date === start);
        if (next) {
          item.price = fake.prices.get(next.items[0].price) ?? { id: next.items[0].price, object: 'price' };
          item.quantity = next.items[0].quantity;
          sch.current_phase = { start_date: next.start_date, end_date: next.end_date };
        } else if (sch.end_behavior !== 'cancel') {
          Object.assign(sch, { status: 'released', released_subscription: sub.id }); sub.schedule = null;
        }
      }
      item.current_period_start = start;
      item.current_period_end = start + periodSeconds(fake.prices.get(item.price.id));
      const pending = fake.pendingItems.filter((l) => l.subscription === sub.id);
      fake.pendingItems = fake.pendingItems.filter((l) => l.subscription !== sub.id);
      const invoice = makeInvoice({ customer: sub.customer, subscription: sub.id, reason: 'subscription_cycle',
        lines: [line(costOf(item.price.id, item.quantity), false, `${item.quantity} × ${item.price.id}`, sub.id), ...pending] });
      sub.latest_invoice = invoice.id;
      return { sub, invoice };
    },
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
        schedule: null, pending_update: null, latest_invoice: null,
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
  // The time for a customer: its test clock's, else now.
  const clockNow = (customerId) => {
    const clock = fake.clocks.get(fake.customers.get(customerId)?.test_clock);
    return clock ? clock.frozen_time : now();
  };
  // How the customer's default card behaves when charged: 'ok', 'decline' or 'auth'.
  const cardKindOf = (customerId) =>
    fake.cardKinds.get(fake.customers.get(customerId)?.invoice_settings?.default_payment_method) ?? 'ok';
  // ---- prorations and invoices, as Stripe documents them ----
  const periodSeconds = (price) => (price?.recurring?.interval === 'month' ? 30 : 365) * 86_400;
  const costOf = (priceId, qty) => stripeTotal(fake.prices.get(priceId), qty) ?? 0;
  const line = (amount, proration, description, subscription) => ({ id: id('il'), object: 'line_item', amount, currency: 'usd', description,
    parent: { type: 'subscription_item_details', subscription_item_details: { proration, subscription } } });
  // The unused part of what each changed item bills, credited, and the rest of the period
  // at the new amount, charged (two proration lines per changed item). `reset`: the period
  // starts again now, so the new amount's whole first period is charged instead.
  const intervalOf = (priceId) => fake.prices.get(priceId)?.recurring?.interval ?? null;
  const movesSchedule = (sub, changes) => changes.some((it) => {
    const item = sub.items.data.find((i) => i.id === it.id);
    return item && it.price && intervalOf(it.price) && intervalOf(item.price.id) && intervalOf(it.price) !== intervalOf(item.price.id);
  });
  function prorationLines(sub, changes, at, { reset = false } = {}) {
    const out = [];
    for (const it of changes) {
      const item = sub.items.data.find((i) => i.id === it.id);
      if (!item) continue;
      const newPrice = it.price ?? item.price.id; const newQty = it.quantity != null ? Number(it.quantity) : item.quantity;
      if (newPrice === item.price.id && newQty === item.quantity) continue;
      const { current_period_start: start, current_period_end: end } = item;
      const frac = Math.max(0, Math.min(1, (end - at) / (end - start)));
      out.push(line(-Math.round(costOf(item.price.id, item.quantity) * frac), true, `Unused time on ${item.quantity} × ${item.price.id}`, sub.id),
        reset ? line(costOf(newPrice, newQty), false, `${newQty} × ${newPrice}`, sub.id)
          : line(Math.round(costOf(newPrice, newQty) * frac), true, `Remaining time on ${newQty} × ${newPrice}`, sub.id));
    }
    return out;
  }
  let invoiceNo = 0;
  function makeInvoice({ customer, subscription, lines, reason, paid = true, preview = false }) {
    const subtotal = lines.reduce((a, l) => a + l.amount, 0);
    const tax = subtotal > 0 ? Math.round(subtotal * fake.taxRate) : 0;
    const total = subtotal + tax;
    const inv = { id: preview ? `upcoming_${id('in')}` : id('in'), object: 'invoice', customer, subscription, billing_reason: reason, currency: 'usd',
      lines: { object: 'list', data: lines, has_more: false }, subtotal, total, amount_due: Math.max(0, total),
      amount_paid: !preview && paid ? Math.max(0, total) : 0, status: preview ? 'draft' : paid ? 'paid' : 'open',
      number: preview ? null : `FAKE-${++invoiceNo}`, hosted_invoice_url: preview ? null : `https://invoice.stripe.test/${randomUUID()}`,
      invoice_pdf: null, created: now(), period_start: now(), period_end: now() };
    if (!preview) {
      // A negative invoice leaves a credit on the customer's balance, as Stripe does.
      if (total < 0) fake.balances.set(customer, (fake.balances.get(customer) ?? 0) + total);
      fake.invoices.set(inv.id, inv);
    }
    return inv;
  }
  const withExpand = (sub, body) => (Array.isArray(body.expand) && body.expand.includes('latest_invoice')
    ? { ...sub, latest_invoice: fake.invoices.get(sub.latest_invoice) ?? null } : sub);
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
    const created = (body) => {
      if (key) idem.set(key, body);
      // The change was made but the answer is lost on the way back (fake.failAfter).
      if (fake.failAfter[route] > 0) { fake.failAfter[route] -= 1; return error(res, 500, 'api_error', 'stand-in failure after the change'); }
      return send(res, 200, body);
    };

    if (req.method === 'POST' && url.pathname === '/v1/customers') {
      const c = { id: id('cus'), object: 'customer', livemode: false, email: form.email ?? null, name: form.name ?? null,
        test_clock: body.test_clock ?? null, address: body.address ?? null, metadata: body.metadata ?? {},
        invoice_settings: { default_payment_method: body.invoice_settings?.default_payment_method ?? null } };
      fake.customers.set(c.id, c);
      return created(c);
    }
    if (req.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
      const metadata = Object.fromEntries(Object.entries(form).filter(([k]) => /^metadata\[/.test(k)).map(([k, v]) => [k.slice(9, -1), v]));
      const s = { id: id('cs'), object: 'checkout.session', mode: form.mode, customer: form.customer, status: 'open', metadata,
        url: `https://checkout.stripe.test/${randomUUID()}`, allow_promotion_codes: form.allow_promotion_codes === 'true',
        payment_status: 'unpaid', subscription: null, created: now(),
        line_items: { object: 'list', data: (body.line_items ?? []).map((l) => ({ object: 'item', price: fake.prices.get(l.price) ?? { id: l.price, object: 'price' }, quantity: Number(l.quantity) })) } };
      if (body.discounts && s.allow_promotion_codes) {
        return error(res, 400, 'parameter_invalid', 'You may only specify one of these parameters: allow_promotion_codes, discounts.');
      }
      // What the page charges before tax: the lines, less a percentage coupon (or promotion code).
      const off = (body.discounts ?? []).map((d) => fake.coupons.get(d.coupon ?? fake.promotionCodes.get(d.promotion_code)?.promotion.coupon))
        .filter(Boolean).reduce((a, c) => a + (c.percent_off ?? 0), 0);
      s.amount_subtotal = s.line_items.data.reduce((a, l) => a + costOf(l.price.id, l.quantity), 0);
      s.amount_total = Math.max(0, Math.round(s.amount_subtotal * (1 - Math.min(100, off) / 100)));
      s.discounts = body.discounts ?? [];
      s.payment_method_types = body.payment_method_types ?? ['card'];
      s.wallet_options = body.wallet_options ?? null;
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
      const p = { id: body.id ?? id('prod'), object: 'product', livemode: false, active: true, name: body.name ?? '', metadata: body.metadata ?? {} };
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
      const changes = body.items ?? [];
      for (const it of changes) if (!x.items.data.some((i) => i.id === it.id)) return error(res, 400, 'resource_missing', `No such item: '${it.id}'`);
      const how = body.proration_behavior ?? 'create_prorations';
      const reset = body.billing_cycle_anchor === 'now';
      if (body.billing_cycle_anchor !== undefined && !['now', 'unchanged'].includes(body.billing_cycle_anchor)) {
        return error(res, 400, 'parameter_invalid_string', 'billing_cycle_anchor must be now or unchanged on an existing subscription');
      }
      if (!reset && movesSchedule(x, changes)) {
        return error(res, 400, 'parameter_missing', 'The stand-in changes the renewal schedule only with billing_cycle_anchor=now');
      }
      if (body.cancel_at_period_end !== undefined) {
        if (x.schedule && fake.refuseCancelWithSchedule) {
          return error(res, 400, 'subscription_schedule_attached',
            `The subscription is managed by the subscription schedule \`${x.schedule}\`, and updating any cancelation behavior directly is not allowed. Please update the schedule instead.`);
        }
        x.cancel_at_period_end = body.cancel_at_period_end === 'true';
      }
      const lines = how === 'none' ? [] : prorationLines(x, changes, body.proration_date ? Number(body.proration_date) : clockNow(x.customer), { reset });
      if (how === 'always_invoice' && lines.length) {
        const declined = fake.declineNext > 0 || cardKindOf(x.customer) !== 'ok';
        if (fake.declineNext > 0) fake.declineNext -= 1;
        const inv = makeInvoice({ customer: x.customer, subscription: x.id, lines, reason: 'subscription_update', paid: !declined });
        x.latest_invoice = inv.id;
        if (declined && body.payment_behavior === 'pending_if_incomplete') {
          x.pending_update = { expires_at: now() + 23 * 3600,
            subscription_items: changes.map((it) => ({ id: it.id, price: it.price, quantity: it.quantity != null ? Number(it.quantity) : undefined })) };
          return created(withExpand(x, body));
        }
      } else if (how === 'create_prorations') fake.pendingItems.push(...lines);
      for (const it of changes) {
        const item = x.items.data.find((i) => i.id === it.id);
        if (it.price) item.price = fake.prices.get(it.price) ?? { id: it.price, object: 'price' };
        if (it.quantity != null) item.quantity = Number(it.quantity);
      }
      if (reset) {
        for (const item of x.items.data) {
          item.current_period_start = clockNow(x.customer);
          item.current_period_end = item.current_period_start + periodSeconds(fake.prices.get(item.price.id));
        }
      }
      return created(withExpand(x, body));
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
    // What an invoice would be, nothing changed. always_invoice: the invoice raised at once
    // (the proration lines only); otherwise the next renewal invoice with them added.
    if (req.method === 'POST' && url.pathname === '/v1/invoices/create_preview') {
      const s = fake.subscriptions.get(body.subscription);
      if (!s) return error(res, 404, 'resource_missing', `No such subscription: '${body.subscription}'`);
      const d = body.subscription_details ?? {};
      const at = d.proration_date ? Number(d.proration_date) : clockNow(s.customer);
      const reset = d.billing_cycle_anchor === 'now';
      if (!reset && movesSchedule(s, d.items ?? [])) {
        return error(res, 400, 'parameter_missing', 'The stand-in previews a change of renewal schedule only with billing_cycle_anchor=now');
      }
      const lines = d.proration_behavior === 'none' ? [] : prorationLines(s, d.items ?? [], at, { reset });
      if (d.proration_behavior !== 'always_invoice') {
        for (const i of s.items.data) {
          const ch = (d.items ?? []).find((x) => x.id === i.id);
          const price = ch?.price ?? i.price.id; const qty = ch?.quantity != null ? Number(ch.quantity) : i.quantity;
          lines.push(line(costOf(price, qty), false, `${qty} × ${price}`, s.id));
        }
      }
      return send(res, 200, makeInvoice({ customer: s.customer, subscription: s.id, lines, reason: 'upcoming', preview: true }));
    }
    if (req.method === 'POST' && url.pathname === '/v1/subscription_schedules') {
      const s = fake.subscriptions.get(body.from_subscription);
      if (!s) return error(res, 404, 'resource_missing', `No such subscription: '${body.from_subscription}'`);
      if (s.schedule) return error(res, 400, 'subscription_schedule_exists', 'This subscription is already attached to a schedule.');
      const it = s.items.data[0];
      const sch = { id: id('sub_sched'), object: 'subscription_schedule', subscription: s.id, customer: s.customer, status: 'active',
        metadata: {}, end_behavior: 'release', current_phase: { start_date: it.current_period_start, end_date: it.current_period_end },
        phases: [{ start_date: it.current_period_start, end_date: it.current_period_end, items: [{ price: it.price.id, quantity: it.quantity }],
          automatic_tax: { enabled: true }, discounts: [], proration_behavior: 'create_prorations' }] };
      fake.schedules.set(sch.id, sch);
      s.schedule = sch.id;
      return created(sch);
    }
    const schGet = req.method === 'GET' && url.pathname.match(/^\/v1\/subscription_schedules\/([^/]+)$/);
    if (schGet) {
      const x = fake.schedules.get(schGet[1]);
      return x ? send(res, 200, x) : error(res, 404, 'resource_missing', `No such subscription schedule: '${schGet[1]}'`);
    }
    const schUpd = req.method === 'POST' && url.pathname.match(/^\/v1\/subscription_schedules\/([^/]+)$/);
    if (schUpd) {
      const x = fake.schedules.get(schUpd[1]);
      if (!x) return error(res, 404, 'resource_missing', `No such subscription schedule: '${schUpd[1]}'`);
      if (x.status !== 'active' && x.status !== 'not_started') return error(res, 400, 'schedule_not_active', `The schedule is ${x.status}.`);
      if (body.phases) {
        let prev = null;
        x.phases = body.phases.map((p) => {
          const start = p.start_date ? Number(p.start_date) : prev?.end_date;
          const end = p.end_date ? Number(p.end_date)
            : p.duration ? start + (p.duration.interval === 'month' ? 30 : 365) * 86_400 * Number(p.duration.interval_count ?? 1) : null;
          prev = { start_date: start, end_date: end, items: p.items.map((i) => ({ price: i.price, quantity: Number(i.quantity ?? 1) })),
            proration_behavior: p.proration_behavior ?? 'create_prorations',
            automatic_tax: p.automatic_tax ? { enabled: p.automatic_tax.enabled === 'true' } : null, discounts: p.discounts ?? [] };
          return prev;
        });
        // The current phase's items are the subscription's: a change to them changes it.
        const cur = x.phases.find((p) => p.start_date === x.current_phase.start_date);
        const s = fake.subscriptions.get(x.subscription);
        if (cur && s) {
          const it = s.items.data[0];
          it.price = fake.prices.get(cur.items[0].price) ?? { id: cur.items[0].price, object: 'price' };
          it.quantity = cur.items[0].quantity;
        }
      }
      if (body.metadata) Object.assign(x.metadata, body.metadata);
      if (body.end_behavior) x.end_behavior = body.end_behavior;
      return created(x);
    }
    const schRel = req.method === 'POST' && url.pathname.match(/^\/v1\/subscription_schedules\/([^/]+)\/release$/);
    if (schRel) {
      const x = fake.schedules.get(schRel[1]);
      if (!x) return error(res, 404, 'resource_missing', `No such subscription schedule: '${schRel[1]}'`);
      if (x.status !== 'active' && x.status !== 'not_started') return error(res, 400, 'schedule_not_active', `The schedule is ${x.status}.`);
      Object.assign(x, { status: 'released', released_subscription: x.subscription });
      const s = fake.subscriptions.get(x.subscription);
      if (s) s.schedule = null;
      return created(x);
    }
    // ---- for the test-mode check (scripts/billing/stripe-test-check.mjs) ----
    const cusOne = url.pathname.match(/^\/v1\/customers\/([^/]+)$/);
    if (cusOne && (req.method === 'POST' || req.method === 'DELETE')) {
      const c = fake.customers.get(cusOne[1]);
      if (!c) return error(res, 404, 'resource_missing', `No such customer: '${cusOne[1]}'`);
      if (req.method === 'DELETE') {
        // Stripe cancels the customer's subscriptions with it.
        for (const x of fake.subscriptions.values()) if (x.customer === c.id && x.status !== 'canceled') Object.assign(x, { status: 'canceled', canceled_at: now() });
        fake.customers.delete(c.id);
        return send(res, 200, { id: c.id, object: 'customer', deleted: true });
      }
      if (body.invoice_settings?.default_payment_method !== undefined) c.invoice_settings.default_payment_method = body.invoice_settings.default_payment_method;
      if (body.address) c.address = body.address;
      if (body.metadata) Object.assign(c.metadata, body.metadata);
      return send(res, 200, c);
    }
    // Stripe's test payment methods by name (docs.stripe.com/testing): each attach makes a new
    // payment method; the same card name always has the same fingerprint.
    const attach = req.method === 'POST' && url.pathname.match(/^\/v1\/payment_methods\/([^/]+)\/attach$/);
    if (attach) {
      if (!fake.customers.has(body.customer)) return error(res, 404, 'resource_missing', `No such customer: '${body.customer}'`);
      const known = fake.paymentMethods.get(attach[1]);
      if (known) { known.customer = body.customer; return send(res, 200, known); }
      const name = attach[1].match(/^pm_card_([A-Za-z0-9_]+)$/)?.[1];
      if (!name) return error(res, 404, 'resource_missing', `No such PaymentMethod: '${attach[1]}'`);
      const brand = /^mastercard/.test(name) ? 'mastercard' : /^amex/.test(name) ? 'amex' : 'visa';
      const pm = { id: id('pm'), object: 'payment_method', type: 'card', customer: body.customer, livemode: false,
        card: { brand, last4: { visa: '4242', mastercard: '4444', chargeCustomerFail: '0341', authenticationRequired: '3184' }[name] ?? '0000',
          fingerprint: `fp${createHash('sha256').update(name).digest('hex').slice(0, 14)}`, wallet: null } };
      fake.paymentMethods.set(pm.id, pm);
      fake.cardKinds.set(pm.id, name === 'chargeCustomerFail' ? 'decline' : /^authenticationRequired/.test(name) ? 'auth' : 'ok');
      return send(res, 200, pm);
    }
    // A subscription made directly (not through a checkout page): the first invoice is
    // charged to the customer's default card at once.
    if (req.method === 'POST' && url.pathname === '/v1/subscriptions') {
      if (!fake.customers.has(body.customer)) return error(res, 404, 'resource_missing', `No such customer: '${body.customer}'`);
      const it = body.items?.[0];
      if (!it || !fake.prices.has(it.price)) return error(res, 400, 'resource_missing', `No such price: '${it?.price}'`);
      const start = clockNow(body.customer);
      const x = fake.subscription({ customer: body.customer, price: it.price, start, end: start + periodSeconds(fake.prices.get(it.price)), metadata: body.metadata ?? {} });
      x.items.data[0].price = fake.prices.get(it.price);
      x.items.data[0].quantity = Number(it.quantity ?? 1);
      x.livemode = false;
      const declined = cardKindOf(body.customer) !== 'ok';
      if (declined && body.payment_behavior === 'error_if_incomplete') return error(res, 402, 'card_declined', 'Your card was declined.');
      const inv = makeInvoice({ customer: x.customer, subscription: x.id, reason: 'subscription_create', paid: !declined,
        lines: [line(costOf(it.price, x.items.data[0].quantity), false, `${x.items.data[0].quantity} × ${it.price}`, x.id)] });
      x.latest_invoice = inv.id;
      if (declined) x.status = 'incomplete';
      fake.subscriptions.set(x.id, x);
      return created(withExpand(x, body));
    }
    if (req.method === 'POST' && url.pathname === '/v1/test_helpers/test_clocks') {
      const c = { id: id('clock'), object: 'test_helpers.test_clock', livemode: false, name: body.name ?? null,
        frozen_time: Number(body.frozen_time), status: 'ready', created: now() };
      fake.clocks.set(c.id, c);
      return created(c);
    }
    const clockOne = url.pathname.match(/^\/v1\/test_helpers\/test_clocks\/([^/]+)$/);
    if (clockOne && (req.method === 'GET' || req.method === 'DELETE')) {
      const c = fake.clocks.get(clockOne[1]);
      if (!c) return error(res, 404, 'resource_missing', `No such test clock: '${clockOne[1]}'`);
      if (req.method === 'GET') return send(res, 200, c);
      // Deleting a clock deletes its customers, and so their subscriptions.
      for (const cus of [...fake.customers.values()].filter((x) => x.test_clock === c.id)) {
        for (const x of fake.subscriptions.values()) if (x.customer === cus.id && x.status !== 'canceled') Object.assign(x, { status: 'canceled', canceled_at: now() });
        fake.customers.delete(cus.id);
      }
      fake.clocks.delete(c.id);
      return send(res, 200, { id: c.id, object: 'test_helpers.test_clock', deleted: true });
    }
    const advance = req.method === 'POST' && url.pathname.match(/^\/v1\/test_helpers\/test_clocks\/([^/]+)\/advance$/);
    if (advance) {
      const c = fake.clocks.get(advance[1]);
      if (!c) return error(res, 404, 'resource_missing', `No such test clock: '${advance[1]}'`);
      const to = Number(body.frozen_time);
      if (!(to > c.frozen_time)) return error(res, 400, 'parameter_invalid_integer', 'frozen_time must be after the current frozen time');
      const mine = new Set([...fake.customers.values()].filter((x) => x.test_clock === c.id).map((x) => x.id));
      for (const x of fake.subscriptions.values()) {
        if (!mine.has(x.customer) || !['active', 'trialing', 'past_due'].includes(x.status)) continue;
        while (x.status !== 'canceled' && x.items.data[0].current_period_end <= to) {
          const end = x.items.data[0].current_period_end;
          if (x.cancel_at_period_end) {
            Object.assign(x, { status: 'canceled', canceled_at: end, ended_at: end });
            const sch = fake.schedules.get(x.schedule);
            if (sch && ['active', 'not_started'].includes(sch.status)) sch.status = 'canceled';
          } else fake.renew(x.id);
        }
      }
      c.frozen_time = to;
      return send(res, 200, c);
    }
    if (req.method === 'POST' && url.pathname === '/v1/coupons') {
      const c = { id: id('coupon'), object: 'coupon', livemode: false, valid: true, name: body.name ?? null, duration: body.duration ?? 'once',
        percent_off: body.percent_off != null ? Number(body.percent_off) : null, amount_off: body.amount_off != null ? Number(body.amount_off) : null,
        metadata: body.metadata ?? {} };
      fake.coupons.set(c.id, c);
      return created(c);
    }
    const couponDel = req.method === 'DELETE' && url.pathname.match(/^\/v1\/coupons\/([^/]+)$/);
    if (couponDel) {
      if (!fake.coupons.delete(couponDel[1])) return error(res, 404, 'resource_missing', `No such coupon: '${couponDel[1]}'`);
      return send(res, 200, { id: couponDel[1], object: 'coupon', deleted: true });
    }
    if (req.method === 'POST' && url.pathname === '/v1/promotion_codes') {
      // The pinned API version names the coupon under promotion (promotion[type]=coupon).
      if (body.promotion?.type !== 'coupon' || !fake.coupons.has(body.promotion?.coupon)) return error(res, 400, 'parameter_missing', 'promotion[coupon] is required');
      const pc = { id: id('promo'), object: 'promotion_code', livemode: false, active: true, code: body.code ?? id('CODE'),
        promotion: { type: 'coupon', coupon: body.promotion.coupon }, max_redemptions: body.max_redemptions ? Number(body.max_redemptions) : null,
        times_redeemed: 0, metadata: body.metadata ?? {} };
      fake.promotionCodes.set(pc.id, pc);
      return created(pc);
    }
    const pcUpd = req.method === 'POST' && url.pathname.match(/^\/v1\/promotion_codes\/([^/]+)$/);
    if (pcUpd) {
      const pc = fake.promotionCodes.get(pcUpd[1]);
      if (!pc) return error(res, 404, 'resource_missing', `No such promotion code: '${pcUpd[1]}'`);
      if (body.active !== undefined) pc.active = body.active === 'true';
      return send(res, 200, pc);
    }
    // Archiving (active=false): Stripe never deletes a price, nor a product that has prices.
    const archive = req.method === 'POST' && url.pathname.match(/^\/v1\/(products|prices)\/([^/]+)$/);
    if (archive) {
      const x = (archive[1] === 'products' ? fake.products : fake.prices).get(archive[2]);
      if (!x) return error(res, 404, 'resource_missing', `No such ${archive[1].slice(0, -1)}: '${archive[2]}'`);
      if (body.active !== undefined) x.active = body.active === 'true';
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
