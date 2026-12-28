// billing/plan-change.mjs: switching plans from the billing screen, and what the screen
// says about a change of land or supplier farms, under the owner's rule of 2026-12-21
// (billing/proration.mjs, docs/core/pay-proration.md).
//
//   A dearer plan: applied now. Stripe prorates the rest of the period and invoices the
//   difference at once (proration_behavior always_invoice). A dearer plan on another
//   renewal schedule (Basic monthly to Pro yearly, owner decision of 2026-12-28) also starts
//   a new period today (billing_cycle_anchor now): the unused part of the current period is
//   credited against the new plan's first period, and the rest is charged at once.
//   The change only takes hold once that invoice is paid (payment_behavior
//   pending_if_incomplete): a card that fails or needs a check leaves the old plan in place
//   and the screen sends the customer to Stripe's invoice page.
//   Anything else (cheaper, on either schedule): waits for the renewal in a Stripe
//   subscription schedule whose next phase starts at the period end, with proration none,
//   so nothing is ever credited (decision 4). The schedule is recorded in
//   billing.plan_switch; only schedules recorded there are changed by the app.
//
// The screen first asks for a preview (what is charged now, or the date it takes effect)
// and confirms with the quote it was given. The quote is signed by the server (account,
// subscription, time, price, quantity and the amount shown); the switch is made with the
// same proration date and refused if Stripe would now charge a different amount, so Stripe
// charges exactly what was shown.
import { createHmac } from 'node:crypto';
import { q } from '../db/pool.mjs';
import { linkOfPrice } from './plans.mjs';
import { planSlots, slotTotal } from './pricing.mjs';
import { classifyChange, restartsPeriod, yearlyCents, chargeOf, encodeQuote, quoteSigned, renewalPhases } from './proration.mjs';
import { subscriptionFields } from './rules.mjs';
import { quantityState, switchTarget } from './stripe.mjs';

const idOf = (x) => (typeof x === 'string' ? x : x?.id ?? null);
const nowSec = () => Math.floor(Date.now() / 1000);
export const SCHEDULE_TAG = 'report.farm plan switch';
// Every Stripe call a person waits for here: a bounded wait, one retry (docs/14, outside
// services). Calls that change something also carry an idempotency key, so the retry is safe.
export const STRIPE_CALL = Object.freeze({ timeout: 10_000, maxNetworkRetries: 1 });

// The key quotes are signed with: derived from the Stripe secret key, which only the server
// holds and which every billing process already has. No new setting.
const quoteSecret = () => createHmac('sha256', process.env.STRIPE_SECRET_KEY ?? '').update('report.farm plan-change quote v1').digest();
const bindOf = (tenantId, sub) => ({ secret: quoteSecret(), tenantId, subscriptionId: sub.id });

// What the subscription costs a year now, and on which schedule (and a period: periodCents);
// null for a price that is not one of an approved plan's.
async function currentCost(item) {
  const link = await linkOfPrice(item?.price?.id);
  if (!link?.plan_version_id) return null;
  let slots;
  try { slots = planSlots(link.plan_price); } catch { return null; }
  const s = slots.find((x) => x.slot === link.slot);
  if (!s) return null;
  const periodCents = slotTotal(s, item.quantity ?? 1);
  return { interval: s.interval, cents: yearlyCents(periodCents, s.interval), periodCents };
}

// The most this subscription has been billed at in its current period (billing.quantity_peak),
// in cents a period; null when nothing is recorded.
async function paidThisPeriod(sub) {
  const { periodStart } = subscriptionFields(sub);
  if (!periodStart) return null;
  const { rows: [r] } = await q(
    `SELECT peak_cents::float8 AS c FROM billing.quantity_peak WHERE stripe_subscription_id = $1 AND period_start = $2`,
    [sub.id, periodStart]);
  return r?.c ?? null;
}

const switchRow = async (scheduleId) => (scheduleId
  ? (await q('SELECT * FROM billing.plan_switch WHERE stripe_schedule_id = $1', [scheduleId])).rows[0] ?? null : null);

// Stripe's preview of the invoice a change made now would raise at once. `restart`: the
// change moves to another renewal schedule, so the new period starts now (the same
// billing_cycle_anchor the switch itself is made with).
const previewNow = (stripe, sub, items, at, opts = STRIPE_CALL, { restart = false } = {}) => stripe.invoices.createPreview({
  customer: idOf(sub.customer), subscription: sub.id,
  subscription_details: { items, proration_behavior: 'always_invoice', proration_date: at, ...(restart ? { billing_cycle_anchor: 'now' } : {}) },
}, opts);

// What switching `sub` to `target` ({ priceId, quantity, interval, totalCents }) would do,
// for the account `tenantId` (the quote is signed for it):
//   { kind: 'now', quote, charge, periodRestarts }  charged now (charge in cents, with tax);
//                                             periodRestarts: a new period starts today
//   { kind: 'at_renewal', quote, takesEffect } from the renewal, nothing charged now
//   { kind: 'keep', quote }                   back to the current plan: the waiting switch is dropped
//   { error }                                 refused (words on the screen)
export async function planChange(stripe, sub, target, { at = nowSec(), tenantId, opts = STRIPE_CALL } = {}) {
  const item = sub.items.data[0];
  const sched = idOf(sub.schedule);
  const mine = await switchRow(sched);
  if (sched && !mine) return { error: 'subscription_needs_staff' };
  // A dearer plan waiting for its payment: finish or let that lapse first.
  if (sub.pending_update) return { error: 'payment_pending' };
  const pending = mine?.status === 'scheduled' ? mine : null;
  const quote = (kind, cents = 0) => encodeQuote({ kind, at, priceId: target.priceId, quantity: target.quantity, cents },
    bindOf(tenantId, sub));
  if (item.price.id === target.priceId && item.quantity === target.quantity) {
    return pending ? { kind: 'keep', quote: quote('keep') } : { error: 'already_on_this_plan' };
  }
  if (pending && pending.stripe_price_id === target.priceId && pending.quantity === target.quantity) {
    return { error: 'already_switching' };
  }
  const from = await currentCost(item);
  if (!from) return { error: 'subscription_needs_staff' };
  // Lowered for the renewal below what was paid this period: charging now would start from
  // the lowered amount and charge part of this period twice (billing/proration.mjs).
  const peak = await paidThisPeriod(sub);
  const to = { interval: target.interval, cents: yearlyCents(target.totalCents, target.interval) };
  const kind = classifyChange(from, to, { belowPeak: peak != null && peak > from.periodCents });
  if (kind === 'now') {
    const restart = restartsPeriod(from, to);
    const charge = chargeOf(await previewNow(stripe, sub, [{ id: item.id, price: target.priceId, quantity: target.quantity }], at, opts, { restart }));
    // Never a credit: a "dearer" plan Stripe would not charge more for waits instead (a
    // yearly plan's unused months can be worth more than a dearer monthly plan's first month).
    if (charge.subtotalCents > 0) return { kind, quote: quote('now', charge.totalCents), charge, periodRestarts: restart };
  }
  return { kind: 'at_renewal', quote: quote('at_renewal'), takesEffect: subscriptionFields(sub).periodEnd };
}

async function release(stripe, scheduleId, status, opts = STRIPE_CALL) {
  const sch = await stripe.subscriptionSchedules.retrieve(scheduleId, {}, opts);
  if (['active', 'not_started'].includes(sch.status)) {
    await stripe.subscriptionSchedules.release(scheduleId, {}, { ...opts, idempotencyKey: `release:${scheduleId}` });
  }
  await q(`UPDATE billing.plan_switch SET status = $2, updated_at = now() WHERE stripe_schedule_id = $1 AND status = 'scheduled'`, [scheduleId, status]);
}

// Make the switch the customer confirmed (`quote`, decoded). A quote this server did not
// sign for this account and subscription is refused ({ error: 'confirm_invalid' }). Checked
// again first: if anything changed since the preview (land, plan, price, or the amount
// Stripe would charge), nothing is done and the screen shows the new preview
// ({ error: 'change_differs' }). Safe to retry: every Stripe call carries a key made from
// the quote.
//   → { done: 'switched', charge } | { done: 'payment_needed', invoiceUrl, switchDropped } |
//     { done: 'scheduled', takesEffect } | { done: 'kept' } | { error }
export async function applyChange(stripe, sub, target, quote, { tenantId, planKey, opts = STRIPE_CALL }) {
  if (!quoteSigned(quote, bindOf(tenantId, sub))) return { error: 'confirm_invalid' };
  const item = sub.items.data[0];
  const sched = idOf(sub.schedule);
  // The key for making a schedule: the same for a retry of this confirmation, new once a
  // schedule of this subscription has been recorded (so a switch dropped and chosen again
  // never gets the old schedule back).
  const { rows: [{ n: made }] } = await q('SELECT count(*)::int AS n FROM billing.plan_switch WHERE stripe_subscription_id = $1', [sub.id]);
  const scheduleKey = `switch-schedule:${sub.id}:${quote.at}:${made}`;
  // A retry of a switch whose schedule was made but not yet recorded (a crash between the
  // two): the same key gives back the same schedule, which is then ours.
  if (sched && quote.kind === 'at_renewal' && !(await switchRow(sched))) {
    try {
      const again = await stripe.subscriptionSchedules.create({ from_subscription: sub.id }, { ...opts, idempotencyKey: scheduleKey });
      if (again.id === sched) await record(sched, sub, target, tenantId, planKey, null);
    } catch { /* not ours: planChange refuses below */ }
  }
  const p = await planChange(stripe, sub, target, { at: quote.at, tenantId, opts });
  if (p.error) return p;
  const shown = p.kind === 'now' ? p.charge.totalCents : 0;
  if (p.kind !== quote.kind || target.priceId !== quote.priceId || target.quantity !== quote.quantity || shown !== quote.cents) {
    return { error: 'change_differs' };
  }

  if (p.kind === 'keep') {
    await release(stripe, sched, 'cancelled', opts);
    return { done: 'kept' };
  }
  if (p.kind === 'now') {
    // A switch waiting for the renewal is dropped first: a subscription update while a
    // schedule is attached may be overwritten when its next phase starts (Stripe's docs).
    // If the card is then refused, the screen says the waiting switch was cancelled.
    if (sched) await release(stripe, sched, 'cancelled', opts);
    const updated = await stripe.subscriptions.update(sub.id, {
      items: [{ id: item.id, price: target.priceId, quantity: target.quantity }],
      proration_behavior: 'always_invoice', proration_date: quote.at,
      // Another renewal schedule: the new period starts now, as previewed. Stripe keeps it in
      // the pending update too, so a refused card leaves the old period as it was.
      ...(p.periodRestarts ? { billing_cycle_anchor: 'now' } : {}),
      payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice'],
    // The key: a retry of this confirmation is the same charge. The latest invoice is in
    // it so that a new attempt after a refused card is a new request, not a replay.
    }, { ...opts, idempotencyKey: `switch:${sub.id}:${target.priceId}x${target.quantity}:${quote.at}:${idOf(sub.latest_invoice) ?? ''}` });
    if (updated.pending_update) {
      const inv = updated.latest_invoice;
      return { done: 'payment_needed', invoiceUrl: typeof inv === 'object' ? inv?.hosted_invoice_url ?? null : null, switchDropped: !!sched };
    }
    return { done: 'switched', charge: p.charge, periodRestarts: p.periodRestarts };
  }
  // At the renewal: a schedule made from the subscription (its current phase is the
  // period as it is), then the new plan as the next phase, proration none throughout.
  let scheduleId = sched;
  if (!scheduleId) {
    scheduleId = (await stripe.subscriptionSchedules.create({ from_subscription: sub.id }, { ...opts, idempotencyKey: scheduleKey })).id;
  }
  await record(scheduleId, sub, target, tenantId, planKey, null);
  const sch = await stripe.subscriptionSchedules.retrieve(scheduleId, {}, opts);
  const phases = renewalPhases(sch, target);
  // Setting the phases is the same whether done once or twice: no key needed, and none that
  // could replay an older answer.
  await stripe.subscriptionSchedules.update(scheduleId, {
    phases, proration_behavior: 'none', end_behavior: 'release', metadata: { made_by: SCHEDULE_TAG },
  }, opts);
  const takesEffect = new Date(phases[0].end_date * 1000).toISOString();
  await record(scheduleId, sub, target, tenantId, planKey, takesEffect);
  return { done: 'scheduled', takesEffect };
}

async function record(scheduleId, sub, target, tenantId, planKey, takesEffect) {
  await q(
    `INSERT INTO billing.plan_switch (stripe_schedule_id, stripe_subscription_id, tenant_id, plan_key, stripe_price_id, quantity, takes_effect)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (stripe_schedule_id) DO UPDATE SET plan_key = EXCLUDED.plan_key, stripe_price_id = EXCLUDED.stripe_price_id,
       quantity = EXCLUDED.quantity, takes_effect = COALESCE(EXCLUDED.takes_effect, billing.plan_switch.takes_effect),
       status = 'scheduled', updated_at = now()
     WHERE billing.plan_switch.tenant_id = EXCLUDED.tenant_id`,
    [scheduleId, sub.id, tenantId, planKey, target.priceId, target.quantity, takesEffect]);
}

// For the billing screen: the account's land or supplier farms differ from what the
// subscription bills. → null, or
//   { kind: 'increase', basis, quantity, bandUpTo?, charge }   charged at the next check
//       (within a day), pro-rata for the rest of the period; charge null if Stripe cannot
//       say exactly (only just before a renewal)
//   { kind: 'decrease', basis, quantity, bandUpTo?, takesEffect }   from the renewal
//   { kind: 'at_switch', basis, quantity, bandUpTo?, takesEffect }  a plan switch is waiting
//       and the account's land differs from what it was set for: the new plan starts at
//       this quantity or band (written into the switch at the next check, within a day,
//       and always before the renewal invoice)
export async function quantityOutlook(stripe, sub, opts = STRIPE_CALL) {
  if (!['active', 'trialing', 'past_due'].includes(sub.status) || sub.cancel_at_period_end || sub.pending_update) return null;
  const mine = await switchRow(idOf(sub.schedule));
  if (sub.schedule && mine?.status === 'scheduled') {
    const t = await switchTarget(mine.stripe_price_id, mine.tenant_id);
    if (!t || (t.priceId === mine.stripe_price_id && t.quantity === mine.quantity)) return null;
    return { kind: 'at_switch', basis: t.slot.shape, quantity: t.quantity, ...(t.slot.bandUpTo ? { bandUpTo: t.slot.bandUpTo } : {}),
      takesEffect: mine.takes_effect ? new Date(mine.takes_effect).toISOString() : subscriptionFields(sub).periodEnd };
  }
  const st = await quantityState(sub);
  if (!st || st.same || st.itemCents == null || st.wantCents == null || !st.f.periodStart) return null;
  const { rows: [peak] } = await q(
    `SELECT peak_cents::float8 AS peak_cents FROM billing.quantity_peak WHERE stripe_subscription_id = $1 AND period_start = $2`,
    [sub.id, st.f.periodStart]);
  const paid = Math.max(peak?.peak_cents ?? 0, st.itemCents);
  const s = st.slots.find((x) => x.slot === st.want.slot);
  const what = { basis: s.shape, quantity: st.want.quantity, ...(s.bandUpTo ? { bandUpTo: s.bandUpTo } : {}) };
  if (st.wantCents > paid) {
    const charge = st.itemCents < paid ? null
      : chargeOf(await previewNow(stripe, sub, [{ id: st.item.id, price: st.price, quantity: st.want.quantity }], nowSec(), opts));
    return { kind: 'increase', ...what, charge };
  }
  if (st.wantCents < st.itemCents) return { kind: 'decrease', ...what, takesEffect: st.f.periodEnd };
  return null;
}
