// =============================================================================
// BillingPanel — account subscription & invoices (Stripe self-serve).
// -----------------------------------------------------------------------------
// Wired to /api/v1/billing/*. Shows the tenant's current plan, the plans with what THIS
// account would pay and why (Subscribe → hosted Stripe Checkout), credits and credit
// packs with their expiry, a "Manage billing" button (hosted Stripe Customer Portal),
// and the invoice history from Stripe. Degrades to an honest, actionable empty-state
// when Stripe isn't configured (no keys / SDK) instead of erroring.
// Mid-period changes (docs/core/pay-proration.md): a plan switch is shown before it is
// confirmed, with what is charged now (Stripe's invoice preview) or the date it starts;
// a change of land or supplier farms says what will be charged now or from when.
// =============================================================================

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CreditCard, ExternalLink, Check, Loader2, ReceiptText, ShieldAlert } from 'lucide-react';
import { apiGet, apiPost, ApiError } from '@crm/lib/api';
import { useHasAnyRole } from '@crm/lib/auth-store';
import { planPrice } from '@crm/lib/plan-price';

// What this account would pay for a plan today, and why (api/v1/billing/pricing.mjs quote).
interface Choice {
  error?: string; slot?: string; interval?: 'month' | 'year'; quantity?: number; totalCents?: number;
  basis?: 'flat' | 'acre_band' | 'per_acre' | 'per_supplier_farm';
  acres?: number; farms?: number; bandUpTo?: number; unitCents?: number; minimumCents?: number; minimumApplies?: boolean;
  firstUnits?: number; afterCents?: number;
}
interface PlanDef {
  key: string; name: string; audience: string; status: 'approved' | 'draft'; purchasable: boolean;
  price: Record<string, unknown>; includes: { id: string; name: string; note?: string | null }[]; choices: Choice[];
}
interface Packs {
  configured: boolean; charging: boolean; validMonths: number; expiresIfBoughtToday: string;
  packs: { id: string; name: string; credits: number; usd: number }[];
}
interface Credits {
  charging: boolean; available: number;
  lots: { source: 'plan' | 'pack' | 'adjustment'; credits: number; remaining: number; created_at: string; expires_at: string }[];
  recent: { at: string; name: string; farm: string | null; used: number; charged: boolean; status: 'held' | 'settled' }[];
}
// What a change would charge now (cents, from Stripe's invoice preview).
interface Charge { subtotalCents: number; taxCents: number; totalCents: number; currency: string }
interface SubStatus {
  configured: boolean; hasCustomer: boolean; canManage: boolean;
  activePlanKey: string | null;
  blocksCheckout?: boolean;
  subscription: null | {
    plan_key: string | null; status: string; current_period_end: string | null;
    cancel_at_period_end: boolean; billing_interval?: 'month' | 'year' | null;
  };
  // A switch to a cheaper plan waiting for the renewal.
  pendingSwitch?: null | { plan_key: string; takes_effect: string | null };
  // The account's land or supplier farms differ from what the subscription bills.
  outlook?: null | {
    kind: 'increase' | 'decrease' | 'at_switch'; basis: 'per_acre' | 'per_supplier_farm' | 'acre_band'; quantity: number; bandUpTo?: number;
    charge?: Charge | null; takesEffect?: string | null;
  };
}
// A plan switch as the server works it out, before it is confirmed.
interface Offer {
  plan_key: string; interval?: 'month' | 'year'; quantity: number; quote: string;
  kind: 'now' | 'at_renewal' | 'keep'; charge?: Charge; takesEffect?: string | null; periodRestarts?: boolean;
}
interface Switched {
  done: 'switched' | 'payment_needed' | 'scheduled' | 'kept'; invoiceUrl?: string | null; takesEffect?: string | null; charge?: Charge;
  switchDropped?: boolean;
}
interface Invoice {
  stripe_invoice_id: string; number: string | null; status: string | null;
  amount_due: number | null; amount_paid: number | null; currency: string;
  hosted_invoice_url: string | null; invoice_pdf: string | null; created_at: string;
}

// Words for what the server refuses, said to the account owner.
const CHECKOUT_ERRORS: Record<string, string> = {
  already_subscribed: 'This account already has a subscription. Use Manage billing to change or restart it.',
  plan_key_invalid: "This plan isn't for sale yet.",
  billing_admin_required: 'Only an owner of this account can buy a plan.',
  plan_not_for_sale: "This plan isn't for sale yet.",
  plan_price_not_configured: "This plan can't be bought yet. Please try again later.",
  stripe_not_configured: "Payments aren't connected yet.",
  too_large_for_plan: 'Your zones measure more acres than this plan covers. Business is priced for larger farms.',
  interval_invalid: "That way of paying isn't offered for this plan.",
  portal_not_set_up: "Managing billing online isn't set up yet. Please contact us to change your card or plan.",
  packs_need_a_paid_plan: 'Credit packs are for accounts on a paid plan. Choose a plan first.',
  pack_not_for_sale: "This pack isn't for sale any more. Reload the page to see the packs on offer.",
  pack_id_invalid: "This pack isn't for sale any more. Reload the page to see the packs on offer.",
  no_subscription_to_change: 'There is no active subscription to change. Choose a plan to subscribe instead.',
  subscription_ending: 'Your subscription is set to end. Restart it in Manage billing before changing plans.',
  subscription_needs_staff: "This subscription can't be changed online. Please contact us and we'll change it for you.",
  already_on_this_plan: "You're already on this plan at this price.",
  already_switching: 'This switch is already set for your renewal.',
  payment_pending: 'A plan change is waiting for its payment. Pay the open invoice, or wait a day for it to lapse, then try again.',
  change_differs: 'Something changed since you looked (your land, or the plan). Check the amount again before you confirm.',
  quote_expired: 'That amount was out of date. Check the amount again before you confirm.',
  confirm_invalid: 'Choose the plan again to see what it costs now.',
  too_many_requests: 'Too many tries in a short time. Please wait a minute, then try again.',
  billing_admin_required_pack: 'Only an owner of this account can buy credits.',
};
const errorWords = (e: unknown, fallback: string) =>
  (e instanceof ApiError && Object.hasOwn(CHECKOUT_ERRORS, e.message) ? CHECKOUT_ERRORS[e.message] : fallback);
const checkoutError = (e: unknown) => errorWords(e, "Couldn't start checkout. Please try again in a minute.");
// A plan switch: a preview that failed changed nothing; a confirmation that failed may
// still have gone through at Stripe (its answer lost), so the owner is told to look first.
const previewError = (e: unknown) => errorWords(e, "Couldn't work out what the switch costs. Please try again in a minute.");
const confirmError = (e: unknown) => errorWords(e,
  "We couldn't confirm the switch. Reload this page to see whether your plan changed before you try again.");
// Refusals after which the screen asks for a fresh amount by itself.
const STALE_OFFER = ['change_differs', 'quote_expired', 'confirm_invalid'];

const money = (minor: number | null, cur = 'usd') =>
  minor == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: cur.toUpperCase() }).format(minor / 100);
const dollars = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const count = (n: number) => n.toLocaleString('en-US');

// The amount for this account, and in plain words why it is that amount.
function choiceLine(c: Choice): { amount: string; why: string } {
  const amount = `${dollars(c.totalCents ?? 0)} a ${c.interval === 'month' ? 'month' : 'year'}`;
  const min = c.minimumCents != null ? dollars(c.minimumCents) : '';
  switch (c.basis) {
    case 'acre_band':
      return { amount, why: `Your zones measure ${count(c.acres ?? 0)} acres, which falls in the price for up to ${count(c.bandUpTo ?? 0)} acres.` };
    case 'per_acre':
      return { amount, why: c.minimumApplies
        ? `Your zones measure ${count(c.acres ?? 0)} acres. At ${dollars(c.unitCents ?? 0)} an acre that comes to less than the ${min} yearly minimum, so the minimum applies.`
        : `Your zones measure ${count(c.acres ?? 0)} acres, at ${dollars(c.unitCents ?? 0)} an acre a year.` };
    case 'per_supplier_farm': {
      const rate = c.firstUnits && c.afterCents != null
        ? `${dollars(c.unitCents ?? 0)} a farm a year for the first ${count(c.firstUnits)}, then ${dollars(c.afterCents)} a farm`
        : `${dollars(c.unitCents ?? 0)} a farm a year`;
      return { amount, why: c.minimumApplies
        ? `You have ${count(c.farms ?? 0)} supplier farms. At ${rate}, that comes to less than the ${min} yearly minimum, so the minimum applies.`
        : `You have ${count(c.farms ?? 0)} supplier farms, at ${rate}.` };
    }
    default:
      return { amount, why: c.interval === 'month' ? 'Billed every month.' : 'Billed once a year.' };
  }
}
// A plan switch before it is confirmed, in words.
function offerTitle(o: Offer, name: (key: string | null) => string): string {
  if (o.kind === 'keep') return `Keep ${name(o.plan_key)}`;
  return o.kind === 'now' ? `Switch to ${name(o.plan_key)} now` : `Switch to ${name(o.plan_key)} at your renewal`;
}
function offerLine(o: Offer, current: string, renews: string | null): string {
  if (o.kind === 'keep') return `You stay on ${current} and the switch set for your renewal is cancelled. Nothing is charged.`;
  if (o.kind === 'now' && o.charge) {
    const c = o.charge;
    const tax = c.taxCents ? ` (${money(c.subtotalCents, c.currency)} plus ${money(c.taxCents, c.currency)} tax)` : '';
    // Another renewal schedule (monthly to yearly): the new plan's period starts today.
    if (o.periodRestarts) {
      return `${money(c.totalCents, c.currency)} is charged today${tax}: the new plan's first ${o.interval === 'month' ? 'month' : 'year'}, `
        + `starting today, less what is left of ${current}. It then renews ${o.interval === 'month' ? 'monthly' : 'yearly'} from today. Nothing is refunded.`;
    }
    return `${money(c.totalCents, c.currency)} is charged today for the rest of this period`
      + tax
      + `: the new plan's price less what is left of ${current}. From your renewal you pay the new plan's full price. Nothing is refunded.`;
  }
  const when = o.takesEffect ?? renews;
  return `You keep ${current} until ${when ? day(when) : 'your renewal'}, then the new plan starts. Nothing is charged or refunded now.`;
}
// The account's land or supplier farms differ from what it is billed for.
function outlookLine(o: NonNullable<SubStatus['outlook']>): string {
  const now = o.basis === 'per_supplier_farm' ? `You now have ${count(o.quantity)} supplier farms.`
    : o.basis === 'acre_band' ? `Your zones now fall in the price for up to ${count(o.bandUpTo ?? 0)} acres.`
    : `Your zones now measure ${count(o.quantity)} acres.`;
  if (o.kind === 'at_switch') {
    const at = o.basis === 'per_supplier_farm' ? `${count(o.quantity)} supplier farms`
      : o.basis === 'acre_band' ? `the price for up to ${count(o.bandUpTo ?? 0)} acres` : `${count(o.quantity)} acres`;
    return `${now} Your new plan starts${o.takesEffect ? ` on ${day(o.takesEffect)}` : ' at your renewal'} at ${at}. Nothing changes before then.`;
  }
  if (o.kind === 'decrease') {
    return `${now} The lower amount starts at your renewal${o.takesEffect ? ` on ${day(o.takesEffect)}` : ''}. Nothing is refunded for this period.`;
  }
  return o.charge
    ? `${now} The difference for the rest of this period, ${money(o.charge.totalCents, o.charge.currency)}${o.charge.taxCents ? ' with tax' : ''}, is charged within a day.`
    : `${now} The difference above what you have paid this period is charged within a day.`;
}

// A subscription that still exists at Stripe but gives no plan: say why, and what to do.
const STUCK: Record<string, string> = {
  unpaid: "Your last payment didn't go through, so your plan is on hold.",
  paused: 'Your subscription is paused.',
};
const stuckLine = (status: string) =>
  (Object.hasOwn(STUCK, status) ? STUCK[status] : 'Your subscription is not active.');

// Stripe's status codes in plain words (subscriptions, then invoices).
const SUB_WORDS: Record<string, string> = {
  active: 'Active', trialing: 'Trial', past_due: 'Payment failed, retrying', unpaid: 'On hold, unpaid', paused: 'Paused',
  canceled: 'Ended', incomplete: 'Waiting for the first payment', incomplete_expired: 'First payment not made',
};
const INVOICE_WORDS: Record<string, string> = { paid: 'Paid', open: 'Due', uncollectible: 'Not paid', void: 'Cancelled' };
const words = (map: Record<string, string>, s: string | null | undefined) => (s && Object.hasOwn(map, s) ? map[s] : 'Unknown');
// What an invoice shows: what was paid for a paid one, what is owed otherwise.
const invoiceAmount = (inv: Invoice) => (inv.status === 'paid' ? inv.amount_paid : inv.amount_due);

const statusTint = (s: string | null | undefined) =>
  s === 'active' || s === 'trialing' || s === 'paid' ? 'var(--risk-healthy)'
  : s === 'past_due' || s === 'open' ? 'var(--risk-stress)'
  : s === 'canceled' || s === 'uncollectible' || s === 'void' ? 'var(--risk-critical)'
  : 'var(--fg-subtle)';

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)] p-5 ${className}`}>{children}</div>;
}

export function BillingPanel() {
  const status = useQuery({ queryKey: ['billing', 'subscription'], queryFn: () => apiGet<SubStatus>('/billing/subscription') });
  const plansQ = useQuery({ queryKey: ['billing', 'plans'], queryFn: () => apiGet<{ configured: boolean; plans: PlanDef[] }>('/billing/plans') });
  // Invoices are the owner's (the server refuses anyone else in the account): not asked for,
  // and not shown as a failure, for a manager or viewer.
  const seesInvoices = useHasAnyRole('account:owner', 'sales:manage');
  const invoicesQ = useQuery({ queryKey: ['billing', 'invoices'], queryFn: () => apiGet<Invoice[]>('/billing/invoices'), enabled: seesInvoices });
  const creditsQ = useQuery({ queryKey: ['billing', 'credits'], queryFn: () => apiGet<Credits>('/billing/credits') });

  const checkout = useMutation({
    mutationFn: (v: { plan_key: string; interval?: 'month' | 'year' }) => apiPost<{ url: string }>('/billing/checkout', v),
    onSuccess: (d) => { if (d.url) window.location.href = d.url; },
  });
  const portal = useMutation({
    mutationFn: () => apiPost<{ url: string }>('/billing/portal', {}),
    onSuccess: (d) => { if (d.url) window.location.href = d.url; },
  });
  // Switching plan: the server works out the price and quantity and what it costs now (or
  // when it starts); the owner sees that, then confirms with the quote they were shown.
  const qc = useQueryClient();
  const [offer, setOffer] = useState<Offer | null>(null);
  const [done, setDone] = useState<Switched | null>(null);
  const change = useMutation({
    mutationFn: (v: { plan_key: string; interval?: 'month' | 'year' }) => apiPost<Offer>('/billing/change-plan', v),
    onSuccess: (d, v) => { setDone(null); setOffer({ ...d, interval: v.interval }); },
    // A preview that failed: no old offer stays on screen to be confirmed.
    onError: () => setOffer(null),
  });
  const confirm = useMutation({
    mutationFn: (o: Offer) => apiPost<Switched>('/billing/change-plan', { plan_key: o.plan_key, interval: o.interval, confirm: o.quote }),
    onSuccess: (d) => { setOffer(null); setDone(d); qc.invalidateQueries({ queryKey: ['billing'] }); },
    // The switch may have gone through even when the answer did not arrive: show the
    // subscription as it is now. An out-of-date amount is worked out again at once.
    onError: (e, o) => {
      qc.invalidateQueries({ queryKey: ['billing'] });
      if (e instanceof ApiError && STALE_OFFER.includes(e.message)) change.mutate({ plan_key: o.plan_key, interval: o.interval });
      else setOffer(null);
    },
  });
  // The owner asks for a new switch: earlier refusals no longer apply.
  const preview = (v: { plan_key: string; interval?: 'month' | 'year' }) => { confirm.reset(); change.mutate(v); };

  const s = status.data;
  const configured = s?.configured ?? plansQ.data?.configured ?? false;
  const active = s?.activePlanKey ?? null;
  const canManage = s?.canManage ?? false;
  // A subscription that is not live but still exists (unpaid, paused): no plan, and no
  // Subscribe either, because checkout would refuse it. Manage billing sorts it out.
  const stuck = !active && !!s?.blocksCheckout;
  const planName = (key: string | null) => plansQ.data?.plans.find((p) => p.key === key)?.name ?? 'Your subscription';

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[1100px] px-5 sm:px-8 py-6 space-y-6">
        <header className="flex items-center justify-between gap-3">
          <div>
            <div className="text-[11px] uppercase tracking-[var(--tracking-widest)] text-[var(--fg-subtle)]">Account</div>
            <h1 className="text-[26px] font-semibold tracking-[var(--tracking-tight)] font-[var(--font-display)] flex items-center gap-2">
              <CreditCard className="size-6 text-[var(--accent)]" /> Billing &amp; Subscription
            </h1>
          </div>
          {configured && s?.hasCustomer && canManage && (
            <button
              onClick={() => portal.mutate()} disabled={portal.isPending}
              className="inline-flex items-center gap-2 rounded-[var(--radius-full)] border border-[var(--border-strong)] bg-[var(--surface)] px-4 py-2 text-[13px] font-semibold hover:border-[var(--accent)] transition-colors"
            >
              {portal.isPending ? <Loader2 className="size-4 animate-spin" /> : <ExternalLink className="size-4" />} Manage billing
            </button>
          )}
        </header>
        {portal.isError && <p role="alert" className="text-[13px] text-[var(--risk-high)]">{checkoutError(portal.error)}</p>}

        {/* Not-configured banner */}
        {!configured && (
          <Card className="border-dashed">
            <div className="flex items-start gap-3">
              <ShieldAlert className="size-5 text-[var(--risk-stress)] shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-[15px]">Payments aren't connected yet</div>
                <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">You can see the plans below, but you can't buy one yet.</p>
              </div>
            </div>
          </Card>
        )}

        {/* Current subscription */}
        {configured && (
          <Card>
            <div className="text-[11px] uppercase tracking-[var(--tracking-wide)] text-[var(--fg-subtle)] mb-2">Current plan</div>
            {status.isLoading ? (
              <div className="text-[13px] text-[var(--fg-muted)]">Loading…</div>
            ) : status.isError ? (
              <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load your subscription. Reload the page to try again.</p>
            ) : s?.subscription ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-[20px] font-semibold">{planName(s.subscription.plan_key)}</div>
                  {stuck ? (
                    <div className="text-[12px] text-[var(--fg-muted)] mt-0.5 max-w-[60ch]">
                      {stuckLine(s.subscription.status)}{' '}
                      {canManage ? 'Use Manage billing to update your card or restart it.' : 'An owner of this account can sort this out in Manage billing.'}
                    </div>
                  ) : (
                    <div className="text-[12px] text-[var(--fg-muted)] mt-0.5">
                      {s.subscription.cancel_at_period_end ? 'Ends' : 'Renews'}{' '}
                      {s.subscription.current_period_end ? day(s.subscription.current_period_end) : 'on a date Stripe has not sent yet'}
                      {s.subscription.cancel_at_period_end ? '. You keep everything until then; there are no refunds for the rest of the period.' : ''}
                    </div>
                  )}
                  {s.pendingSwitch && (
                    <div className="text-[12px] text-[var(--fg-muted)] mt-1 max-w-[70ch]">
                      Switching to {planName(s.pendingSwitch.plan_key)} {s.pendingSwitch.takes_effect ? `on ${day(s.pendingSwitch.takes_effect)}` : 'at your renewal'}.
                      {canManage && active && (
                        <button onClick={() => preview({ plan_key: active, interval: s.subscription?.billing_interval ?? undefined })}
                          disabled={change.isPending} className="ml-2 font-semibold text-[var(--accent)] disabled:opacity-50">Keep my current plan</button>
                      )}
                    </div>
                  )}
                  {s.outlook && <p className="text-[12px] text-[var(--fg-muted)] mt-1 max-w-[70ch]">{outlookLine(s.outlook)}</p>}
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-full)] px-3 py-1 text-[12px] font-semibold"
                  style={{ color: statusTint(s.subscription.status), background: `color-mix(in oklch, ${statusTint(s.subscription.status)} 15%, transparent)` }}>
                  <span className="size-2 rounded-full" style={{ background: statusTint(s.subscription.status) }} />
                  {words(SUB_WORDS, s.subscription.status)}
                </span>
              </div>
            ) : (
              <div className="text-[13px] text-[var(--fg-muted)]">No active subscription. Choose a plan below to get started.</div>
            )}
          </Card>
        )}

        {/* Credits */}
        {creditsQ.isError
          ? <Card><p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load your credits. Reload the page to try again.</p></Card>
          : creditsQ.data && <CreditsCard credits={creditsQ.data} />}
        {configured && <PacksCard canBuy={canManage} />}

        {/* Plans */}
        <div>
          <h2 className="text-[18px] font-semibold">Plans</h2>
          {plansQ.data?.plans.some((p) => p.status === 'draft') && (
            <p className="mt-1 text-[13px] text-[var(--fg-muted)]">These prices are a draft. Nothing is for sale or charged yet.</p>
          )}
          <p className="mt-1 text-[12px] text-[var(--fg-muted)]">
            Prices are before sales tax, which is added at checkout for your billing address. Plans priced by acres or supplier farms
            follow your account: more land or more supplier farms are charged straight away for the rest of the period, and less
            starts at your next renewal, with nothing refunded. Removing land and drawing it again in the same period is not charged
            twice. Acres are the land your zones cover, counted once where zones overlap.
          </p>
          {active && canManage && (
            <p className="mt-1 text-[12px] text-[var(--fg-muted)]">
              Switching plans: you see what it costs before you confirm. A plan that costs you more starts straight away, and the
              difference for the rest of this period is charged now. Moving to a dearer plan paid on a different schedule (monthly
              to yearly) also starts straight away: its new period starts today, and what is left of your current period is taken
              off the first charge. A plan that costs less starts at your next renewal; nothing is charged or refunded until then.
            </p>
          )}
          {plansQ.isError && <p role="alert" className="mt-2 text-[13px] text-[var(--risk-high)]">Couldn't load the plans. Reload the page to try again.</p>}
          {offer && (
            <Card className="mt-3 border-[var(--accent)]">
              <div role="dialog" aria-label="Confirm plan change">
                <p className="text-[14px] font-semibold">{offerTitle(offer, planName)}</p>
                <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">{offerLine(offer, planName(active), s?.subscription?.current_period_end ?? null)}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button onClick={() => confirm.mutate(offer)} disabled={confirm.isPending}
                    className="inline-flex items-center gap-2 rounded-[var(--radius-full)] bg-[var(--accent)] px-4 py-2 text-[13px] font-semibold text-[var(--fg-on-accent)] disabled:opacity-50">
                    {confirm.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
                    {offer.kind === 'now' ? `Switch and pay ${money(offer.charge?.totalCents ?? 0, offer.charge?.currency)}`
                      : offer.kind === 'keep' ? 'Keep my current plan' : 'Switch at my renewal'}
                  </button>
                  <button onClick={() => setOffer(null)} disabled={confirm.isPending}
                    className="rounded-[var(--radius-full)] border border-[var(--border-strong)] px-4 py-2 text-[13px] font-semibold disabled:opacity-50">Not now</button>
                </div>
                {confirm.isError && <p role="alert" className="mt-2 text-[13px] text-[var(--risk-high)]">{confirmError(confirm.error)}</p>}
              </div>
            </Card>
          )}
          {done && (
            <p role="status" className="mt-3 text-[13px]">
              {done.done === 'switched' ? `Your plan has changed. ${money(done.charge?.totalCents ?? 0, done.charge?.currency)} was charged for the rest of this period.`
                : done.done === 'scheduled' ? `Your plan changes ${done.takesEffect ? `on ${day(done.takesEffect)}` : 'at your renewal'}. Nothing was charged.`
                : done.done === 'kept' ? 'You keep your current plan. The switch at your renewal is cancelled.'
                : <>Your card needs attention, so the plan has not changed yet.{' '}
                  {done.invoiceUrl
                    ? <><a href={done.invoiceUrl} target="_blank" rel="noreferrer" className="font-semibold text-[var(--accent)]">Pay the invoice</a> to finish the switch.</>
                    : 'Pay the open invoice in Manage billing to finish the switch.'}
                  {done.switchDropped ? ' The switch you had set for your renewal was cancelled.' : ''}</>}
            </p>
          )}
          <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(plansQ.data?.plans ?? []).map((p) => {
              const price = planPrice(p.price);
              return (
                <Card key={p.key} className="flex flex-col">
                  <h3 className="text-[16px] font-semibold">{p.name}</h3>
                  <p className="mt-0.5 text-[12px] text-[var(--fg-muted)]">{p.audience}</p>
                  <p className="mt-3 text-[20px] font-semibold tabular-nums">{price.main}</p>
                  {price.detail && <p className="text-[12px] tabular-nums text-[var(--fg-muted)]">{price.detail}</p>}
                  {p.choices.filter((c) => !c.error).length > 0 && (
                    <div className="mt-3 rounded-[var(--radius-lg)] bg-[var(--surface-sunken)] p-3">
                      <div className="text-[12px] text-[var(--fg-muted)]">For your account today</div>
                      {p.choices.filter((c) => !c.error).map((c) => {
                        const line = choiceLine(c);
                        return (
                          <div key={c.slot} className="mt-1">
                            <div className="text-[14px] font-semibold tabular-nums">{line.amount} <span className="text-[12px] font-normal text-[var(--fg-muted)]">plus tax</span></div>
                            <div className="text-[12px] text-[var(--fg-muted)]">{line.why}</div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {p.choices.some((c) => c.error === 'too_large_for_plan') && (
                    <p className="mt-3 text-[12px] text-[var(--fg-muted)]">Your zones measure more acres than this plan covers.</p>
                  )}
                  <ul className="mb-4 mt-3 space-y-1.5">
                    {p.includes.map((f) => (
                      <li key={f.id} className="flex items-start gap-1.5 text-[13px]"><Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-[var(--risk-healthy)]" /> <span>{f.name}{f.note && <span className="text-[12px] text-[var(--fg-muted)]"> ({f.note.toLowerCase()})</span>}</span></li>
                    ))}
                    {p.includes.length === 0 && <li className="text-[13px] text-[var(--fg-muted)]">Nothing is switched on in this plan yet.</li>}
                  </ul>
                  <div className="mt-auto">
                    {active === p.key ? (
                      <div className="rounded-[var(--radius-full)] bg-[var(--surface-sunken)] py-2 text-center text-[13px] font-semibold text-[var(--fg-muted)]">Current plan</div>
                    ) : stuck && p.purchasable && canManage ? (
                      <p className="text-center text-[12px] text-[var(--fg-muted)]">Sort out your current subscription in Manage billing first.</p>
                    ) : active && p.purchasable && canManage ? (
                      <div className="space-y-2">
                        {p.choices.filter((c) => !c.error).map((c) => (
                          <button
                            key={c.slot}
                            onClick={() => preview({ plan_key: p.key, interval: c.interval })} disabled={change.isPending}
                            className="inline-flex w-full items-center justify-center gap-2 rounded-[var(--radius-full)] border border-[var(--border-strong)] py-2 text-[13px] font-semibold hover:border-[var(--accent)] disabled:opacity-50"
                          >
                            {change.isPending && change.variables?.plan_key === p.key && change.variables?.interval === c.interval ? <Loader2 className="size-4 animate-spin" /> : null}
                            {p.choices.filter((x) => !x.error).length > 1 ? `Switch, pay ${c.interval === 'month' ? 'monthly' : 'yearly'}` : 'Switch to this plan'}
                          </button>
                        ))}
                      </div>
                    ) : p.purchasable && canManage ? (
                      <div className="space-y-2">
                        {p.choices.filter((c) => !c.error).map((c) => (
                          <button
                            key={c.slot}
                            onClick={() => checkout.mutate({ plan_key: p.key, interval: c.interval })} disabled={checkout.isPending}
                            className="inline-flex w-full items-center justify-center gap-2 rounded-[var(--radius-full)] bg-[var(--accent)] py-2 text-[13px] font-semibold text-[var(--fg-on-accent)] disabled:opacity-50"
                          >
                            {checkout.isPending && checkout.variables?.plan_key === p.key && checkout.variables?.interval === c.interval ? <Loader2 className="size-4 animate-spin" /> : null}
                            {p.choices.filter((x) => !x.error).length > 1 ? `Subscribe, pay ${c.interval === 'month' ? 'monthly' : 'yearly'}` : 'Subscribe'}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
        {checkout.isError && <p role="alert" className="text-[13px] text-[var(--risk-high)]">{checkoutError(checkout.error)}</p>}
        {change.isError && <p role="alert" className="text-[13px] text-[var(--risk-high)]">{previewError(change.error)}</p>}

        {/* Invoices */}
        <Card>
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-[var(--tracking-wide)] text-[var(--fg-subtle)] mb-3">
            <ReceiptText className="size-4 text-[var(--accent)]" /> Invoices
          </div>
          {!seesInvoices ? (
            <div className="text-[13px] text-[var(--fg-muted)]">An account owner can see the invoices.</div>
          ) : invoicesQ.isError ? (
            <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load your invoices. Reload the page to try again.</p>
          ) : invoicesQ.isLoading ? (
            <div className="text-[13px] text-[var(--fg-muted)]">Loading…</div>
          ) : (invoicesQ.data?.length ?? 0) === 0 ? (
            <div className="text-[13px] text-[var(--fg-muted)]">No invoices yet. They appear here after your first billing cycle.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="text-[11px] uppercase tracking-[var(--tracking-wide)] text-[var(--fg-subtle)] text-left">
                    <th className="font-medium py-2 pr-3">Invoice</th>
                    <th className="font-medium py-2 pr-3">Date</th>
                    <th className="font-medium py-2 pr-3">Status</th>
                    <th className="font-medium py-2 pr-3 text-right">Amount</th>
                    <th className="font-medium py-2 pr-3"></th>
                  </tr>
                </thead>
                <tbody>
                  {invoicesQ.data!.map((inv) => (
                    <tr key={inv.stripe_invoice_id} className="border-t border-[var(--border)]">
                      <td className="py-2.5 pr-3 font-mono text-[12px]">{inv.number ?? inv.stripe_invoice_id.slice(0, 14)}</td>
                      <td className="py-2.5 pr-3 text-[var(--fg-muted)]">{inv.created_at ? day(inv.created_at) : ''}</td>
                      <td className="py-2.5 pr-3"><span style={{ color: statusTint(inv.status) }}>{words(INVOICE_WORDS, inv.status)}</span></td>
                      <td className="py-2.5 pr-3 tabular-nums text-right">{money(invoiceAmount(inv), inv.currency)}</td>
                      <td className="py-2.5 pr-3 text-right">
                        {inv.hosted_invoice_url && <a href={inv.hosted_invoice_url} target="_blank" rel="noreferrer" className="text-[var(--accent)] inline-flex items-center gap-1">View <ExternalLink className="size-3" /></a>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

function CreditsCard({ credits }: { credits: Credits }) {
  // Bought credits are the customer's whatever their plan does now: always listed.
  const packLots = credits.lots.filter((l) => l.source === 'pack');
  return (
    <Card>
      <h2 className="text-[18px] font-semibold">Credits</h2>
      {credits.charging ? (
        <>
          <p className="mt-2 text-[26px] font-semibold tabular-nums">{credits.available.toLocaleString()} <span className="text-[13px] font-normal text-[var(--fg-muted)]">left</span></p>
          <ul className="mt-1 text-[12px] tabular-nums text-[var(--fg-muted)]">
            {credits.lots.slice(0, 6).map((l) => (
              <li key={l.created_at + l.expires_at + l.source}>
                {l.remaining.toLocaleString()} {l.source === 'plan' ? 'from your plan' : l.source === 'pack' ? `from a pack bought ${day(l.created_at)}` : 'added by us'}, use by {day(l.expires_at)}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[12px] text-[var(--fg-muted)]">Credits that expire soonest are used first. Expired credits can't be used.</p>
        </>
      ) : packLots.length > 0 ? (
        <>
          <p className="mt-1 text-[13px] text-[var(--fg-muted)]">
            Your plan isn't active, so no credits are being used. The credits you bought are kept until their use-by date.
          </p>
          <ul className="mt-1 text-[12px] tabular-nums text-[var(--fg-muted)]">
            {packLots.slice(0, 6).map((l) => (
              <li key={l.created_at + l.expires_at}>{l.remaining.toLocaleString()} from a pack bought {day(l.created_at)}, use by {day(l.expires_at)}</li>
            ))}
          </ul>
        </>
      ) : <p className="mt-1 text-[13px] text-[var(--fg-muted)]">Credits aren't being charged yet. Below is what your work would have used.</p>}
      {credits.recent.length > 0 ? (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead><tr className="text-left text-[12px] text-[var(--fg-muted)]"><th className="py-1.5 pr-3 font-medium">Date</th><th className="py-1.5 pr-3 font-medium">Work</th><th className="py-1.5 pr-3 font-medium">Farm</th><th className="py-1.5 text-right font-medium">Credits</th></tr></thead>
            <tbody>
              {credits.recent.slice(0, 12).map((r) => (
                <tr key={r.at + r.name} className="border-t border-[var(--border)]">
                  <td className="whitespace-nowrap py-2 pr-3 text-[var(--fg-muted)]">{day(r.at)}</td><td className="py-2 pr-3">{r.name}</td><td className="py-2 pr-3">{r.farm ?? ''}</td>
                  <td className="py-2 text-right tabular-nums">{r.status === 'held' ? 'Running' : r.used.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="mt-3 text-[13px] text-[var(--fg-muted)]">No work yet.</p>}
    </Card>
  );
}

// Credit packs: owner-approved packs only, a one-time payment. Bought credits expire
// 12 months after purchase; the date is said before buying.
const PACK_ERRORS = (e: unknown) => (e instanceof ApiError && e.message === 'billing_admin_required'
  ? CHECKOUT_ERRORS.billing_admin_required_pack : checkoutError(e));

function PacksCard({ canBuy }: { canBuy: boolean }) {
  const q = useQuery({ queryKey: ['billing', 'packs'], queryFn: () => apiGet<Packs>('/billing/packs') });
  const buy = useMutation({
    mutationFn: (pack_id: string) => apiPost<{ url: string }>('/billing/packs/checkout', { pack_id }),
    onSuccess: (d) => { if (d.url) window.location.href = d.url; },
  });
  if (q.isLoading) return null;
  if (q.isError || !q.data) return <Card><p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load credit packs. Reload the page to try again.</p></Card>;
  const d = q.data;
  return (
    <Card>
      <h2 className="text-[18px] font-semibold">Buy credits</h2>
      {d.packs.length === 0 ? (
        <p className="mt-1 text-[13px] text-[var(--fg-muted)]">No credit packs are on sale yet.</p>
      ) : (
        <>
          <p className="mt-1 text-[13px] text-[var(--fg-muted)]">
            Bought credits expire {d.validMonths} months after purchase: bought today, they can be used until {day(d.expiresIfBoughtToday)}.
            Prices are before sales tax. Credits are not refunded.
          </p>
          {!d.charging && <p className="mt-1 text-[13px] text-[var(--fg-muted)]">Credit packs are for accounts on a paid plan. Choose a plan first.</p>}
          <ul className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {d.packs.map((p) => (
              <li key={p.id} className="rounded-[var(--radius-lg)] border border-[var(--border)] p-3">
                <div className="text-[14px] font-semibold tabular-nums">{p.credits.toLocaleString('en-US')} credits</div>
                <div className="text-[13px] tabular-nums text-[var(--fg-muted)]">{dollars(Math.round(p.usd * 100))} plus tax</div>
                {canBuy && d.charging && (
                  <button
                    onClick={() => buy.mutate(p.id)} disabled={buy.isPending}
                    className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-[var(--radius-full)] border border-[var(--border-strong)] py-1.5 text-[13px] font-semibold hover:border-[var(--accent)] disabled:opacity-50"
                  >
                    {buy.isPending && buy.variables === p.id ? <Loader2 className="size-4 animate-spin" /> : null} Buy {p.credits.toLocaleString('en-US')} credits
                  </button>
                )}
              </li>
            ))}
          </ul>
          {!canBuy && <p className="mt-2 text-[12px] text-[var(--fg-muted)]">Only an owner of this account can buy credits.</p>}
        </>
      )}
      {buy.isError && <p role="alert" className="mt-2 text-[13px] text-[var(--risk-high)]">{PACK_ERRORS(buy.error)}</p>}
    </Card>
  );
}
