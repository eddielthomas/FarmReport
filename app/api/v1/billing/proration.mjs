// billing/proration.mjs: the owner's rule for changes in the middle of a paid period
// (decision of 2026-12-21, docs/core/pay-proration.md), as pure functions
// (tests/unit/pay-proration.test.mjs). No database, no network.
//
//   More (a dearer plan, more acres, more supplier farms, a higher Pro band): charged now,
//   pro-rata for the rest of the period, on an invoice Stripe makes and collects at once.
//   A dearer plan on another renewal schedule starts a new period today, the unused part of
//   the current one credited against it (owner decision of 2026-12-28).
//   Less (a cheaper plan, land or farms removed): from the next renewal, never credited
//   and never refunded (decision 4: no refunds).
//
// "Charged above the highest amount already billed this period": a zone deleted and drawn
// again does not charge twice, because what was paid for this period is remembered (the
// peak) and only the part above it is charged.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { slotTotal } from './pricing.mjs';

// How close to the renewal a decrease is written to Stripe so the renewal invoice uses it.
// Stripe's invoice.upcoming event also does it; this is for when that event is late or
// switched off in the dashboard (the daily pass runs within this many days of the end).
export const RENEWAL_WINDOW_DAYS = 3;

// How long the amount shown before confirming a plan switch stays good. The switch is
// made with the same proration date, so Stripe charges exactly what was shown; after this
// the screen must ask again.
export const QUOTE_VALID_SECONDS = 30 * 60;

// The yearly equivalent of an amount, so a monthly and a yearly plan can be compared.
export const yearlyCents = (cents, interval) => (interval === 'month' ? cents * 12 : cents);

// A plan switch: 'now' when the new plan costs this account more a year (yearly
// equivalents, so a monthly and a yearly plan compare); otherwise 'at_renewal'.
// A dearer plan on another renewal schedule (Basic monthly to Pro yearly) is charged now
// too (owner decision of 2026-12-28): the new plan's period starts today, the unused part
// of the current period is credited against it, and the rest is charged at once
// (restartsPeriod below). A cheaper plan, on either schedule, waits for the renewal and
// nothing is credited. Stripe is asked for the actual amount first; a change it would not
// charge more for (a credit bigger than the new period) also waits (plan-change.mjs).
// belowPeak: the subscription was lowered for the renewal below what was paid this period
// (refreshQuantity, just before the renewal). Stripe would then credit only the lowered
// amount and charge the difference again for the days left, so the switch waits for the
// renewal, a few days away at most.
export function classifyChange(from, to, { belowPeak = false } = {}) {
  if (!from || !to || belowPeak) return 'at_renewal';
  if (to.cents > from.cents) return 'now';
  return 'at_renewal';
}

// Whether a change made now starts a new period today: the renewal schedule changes
// (monthly to yearly or back). Stripe is then told billing_cycle_anchor 'now' (in flexible
// billing mode, the default for the pinned API version, the period is not reset by itself).
export const restartsPeriod = (from, to) => !!from?.interval && !!to?.interval && from.interval !== to.interval;

// What to do when the account's acres, supplier farms or Pro band differ from what the
// subscription bills:
//   same        nothing differs
//   itemCents   what the subscription item charges a period now
//   peakCents   the most this period has been billed at (null: nothing recorded)
//   wantCents   what the account should be billed at
//   renewal     the renewal is close (invoice.upcoming, or within RENEWAL_WINDOW_DAYS)
// → { step, restore }
//   step 'none'    nothing to do
//        'charge'  more than was ever billed this period: change now and invoice the
//                  difference at once (pro-rata, from the peak)
//        'set'     change with no charge and no credit: already paid for this period, or
//                  a decrease written just before the renewal
//        'wait'    a decrease: nothing until the renewal
//   restore  true when the item was lowered for the renewal below what was paid this
//            period: put it back to the peak (no charge) first, so the charge starts there.
export function quantityStep({ same, itemCents, peakCents = null, wantCents, renewal = false }) {
  if (same) return { step: 'none', restore: false };
  const peak = Math.max(peakCents ?? 0, itemCents);
  if (wantCents > peak) return { step: 'charge', restore: itemCents < peak };
  if (wantCents >= itemCents) return { step: 'set', restore: false };
  return { step: renewal ? 'set' : 'wait', restore: false };
}

// Whether a period ending at `periodEnd` (ISO date or unix seconds) is close to its renewal.
export function inRenewalWindow(periodEnd, nowMs = Date.now(), days = RENEWAL_WINDOW_DAYS) {
  if (periodEnd == null) return false;
  const endMs = typeof periodEnd === 'number' ? periodEnd * 1000 : Date.parse(periodEnd);
  if (!Number.isFinite(endMs)) return false;
  return endMs > nowMs && endMs - nowMs <= days * 86_400_000;
}

// The cost a period of a slot at a quantity; null when the slot is unknown.
export const costOf = (slots, slot, quantity) => {
  const s = slots.find((x) => x.slot === slot);
  return s ? slotTotal(s, quantity) : null;
};

// What an invoice preview says will be charged now, in cents, before and with tax.
export function chargeOf(inv) {
  const n = (x) => (Number.isFinite(x) ? x : 0);
  const subtotal = n(inv?.subtotal);
  const total = n(inv?.total ?? inv?.subtotal);
  return { subtotalCents: subtotal, taxCents: total - subtotal, totalCents: total,
    amountDueCents: n(inv?.amount_due ?? total), currency: inv?.currency ?? 'usd' };
}

// The quote the screen sends back to confirm exactly the change it showed:
// '<kind>.<unix seconds>.<price id>.<quantity>.<cents shown>.<signature>'. The signature is
// an HMAC (server secret) over those fields and the account and subscription, so the time
// used as Stripe's proration date, and the amount, are the ones the server worked out and
// showed: a quote edited by the client, or taken to another account, is refused.
const QUOTE_RE = /^(now|at_renewal|keep)\.(\d{9,11})\.(price_[A-Za-z0-9]{1,100})\.(\d{1,9})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;
const quoteBody = ({ kind, at, priceId, quantity, cents = 0 }) => `${kind}.${at}.${priceId}.${quantity}.${cents}`;
const quoteSig = (body, { secret, tenantId, subscriptionId }) =>
  createHmac('sha256', secret).update(`${tenantId}|${subscriptionId}|${body}`).digest('base64url');
export const encodeQuote = (fields, bind) => { const body = quoteBody(fields); return `${body}.${quoteSig(body, bind)}`; };
export function decodeQuote(s, nowSec = Math.floor(Date.now() / 1000)) {
  const m = typeof s === 'string' ? QUOTE_RE.exec(s) : null;
  if (!m) return null;
  const at = Number(m[2]);
  // Too old, or from the future: show it again rather than charge a stale amount.
  if (at > nowSec + 60 || nowSec - at > QUOTE_VALID_SECONDS) return { expired: true };
  return { kind: m[1], at, priceId: m[3], quantity: Number(m[4]), cents: Number(m[5]), sig: m[6] };
}
// Whether a decoded quote was made by this server for this account and subscription.
export function quoteSigned(q, bind) {
  if (!q?.sig || !bind?.secret) return false;
  const want = Buffer.from(quoteSig(quoteBody(q), bind));
  const got = Buffer.from(q.sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

// The phases that keep the current period as it is and start the new plan at its end,
// for a Stripe subscription schedule (made from the subscription). Every phase says
// proration none: entering the new phase at the period boundary never credits.
// The current phase keeps what Stripe copied from the subscription (tax, discounts).
const idOf = (x) => (typeof x === 'string' ? x : x?.id ?? null);
const keepDiscounts = (ds) => (Array.isArray(ds) ? ds.map((d) => (idOf(d.discount) ? { discount: idOf(d.discount) }
  : idOf(d.promotion_code) ? { promotion_code: idOf(d.promotion_code) } : idOf(d.coupon) ? { coupon: idOf(d.coupon) } : null)).filter(Boolean) : []);
export function renewalPhases(schedule, { priceId, quantity, interval }) {
  const cur = schedule?.current_phase;
  const phases = Array.isArray(schedule?.phases) ? schedule.phases : [];
  const now = phases.find((p) => cur && p.start_date === cur.start_date) ?? phases[0];
  if (!now) throw new Error('schedule_has_no_phase');
  const common = (p) => ({
    ...(p.automatic_tax ? { automatic_tax: { enabled: !!p.automatic_tax.enabled } } : {}),
    ...(keepDiscounts(p.discounts).length ? { discounts: keepDiscounts(p.discounts) } : {}),
  });
  return [
    { items: now.items.map((i) => ({ price: idOf(i.price), quantity: i.quantity ?? 1 })),
      start_date: now.start_date, end_date: now.end_date, proration_behavior: 'none', ...common(now) },
    { items: [{ price: priceId, quantity }], duration: { interval, interval_count: 1 }, proration_behavior: 'none', ...common(now) },
  ];
}
