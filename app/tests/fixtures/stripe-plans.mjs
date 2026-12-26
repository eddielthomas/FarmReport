// Approving a plan the way the owner does: Stripe prices that charge exactly the draft's
// amounts are made in the stand-in Stripe (fake-stripe.mjs), linked on the control page,
// and the plan approved there (docs/core/pay-sell.md). The server must have been started
// with STRIPE_SECRET_KEY=sk_test_… and STRIPE_API_BASE pointing at the stand-in.
import { planSlots, packSlot, tiersFor } from '../../api/v1/billing/pricing.mjs';

// Matching stand-in prices for a plan's price (or a pack, with { pack }): { slot: price id }.
export function pricesFor(fake, { price, pack } = {}) {
  const slots = pack ? [packSlot(pack)] : planSlots(price);
  return Object.fromEntries(slots.map((s) => [s.slot, fake.price(
    s.shape === 'per_acre' || s.shape === 'per_supplier_farm'
      ? { tiers: tiersFor(s), interval: s.interval }
      : { unit_amount: s.amountCents, interval: s.interval }).id]));
}

// Link and approve a draft plan version through the control page. Returns the approve answer.
export async function approvePlan(admin, fake, plan) {
  const linked = await admin.put(`/platform/plans/${plan.id}/stripe-prices`, { prices: pricesFor(fake, { price: plan.price }) });
  if (linked.status !== 200) return linked;
  return admin.post(`/platform/plans/${plan.id}/approve`, { confirm: plan.name });
}
