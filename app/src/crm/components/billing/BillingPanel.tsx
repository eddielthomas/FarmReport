// =============================================================================
// BillingPanel — account subscription & invoices (Stripe self-serve).
// -----------------------------------------------------------------------------
// Wired to /api/v1/billing/*. Shows the tenant's current plan, the plans with what THIS
// account would pay and why (Subscribe → hosted Stripe Checkout), credits and credit
// packs with their expiry, a "Manage billing" button (hosted Stripe Customer Portal),
// and the invoice history from Stripe. Degrades to an honest, actionable empty-state
// when Stripe isn't configured (no keys / SDK) instead of erroring.
// =============================================================================

import { useQuery, useMutation } from '@tanstack/react-query';
import { CreditCard, ExternalLink, Check, Loader2, ReceiptText, ShieldAlert } from 'lucide-react';
import { apiGet, apiPost, ApiError } from '@crm/lib/api';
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
  price: Record<string, unknown>; includes: { id: string; name: string }[]; choices: Choice[];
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
interface SubStatus {
  configured: boolean; hasCustomer: boolean; canManage: boolean;
  activePlanKey: string | null;
  blocksCheckout?: boolean;
  subscription: null | {
    plan_key: string | null; status: string; current_period_end: string | null;
    cancel_at_period_end: boolean;
  };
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
  billing_admin_required_pack: 'Only an owner of this account can buy credits.',
};
const checkoutError = (e: unknown) =>
  (e instanceof ApiError && Object.hasOwn(CHECKOUT_ERRORS, e.message) ? CHECKOUT_ERRORS[e.message]
    : "Couldn't start checkout. Please try again in a minute.");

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
  const invoicesQ = useQuery({ queryKey: ['billing', 'invoices'], queryFn: () => apiGet<Invoice[]>('/billing/invoices') });
  const creditsQ = useQuery({ queryKey: ['billing', 'credits'], queryFn: () => apiGet<Credits>('/billing/credits') });

  const checkout = useMutation({
    mutationFn: (v: { plan_key: string; interval?: 'month' | 'year' }) => apiPost<{ url: string }>('/billing/checkout', v),
    onSuccess: (d) => { if (d.url) window.location.href = d.url; },
  });
  const portal = useMutation({
    mutationFn: () => apiPost<{ url: string }>('/billing/portal', {}),
    onSuccess: (d) => { if (d.url) window.location.href = d.url; },
  });
  // Switching plan: the server works out the price and quantity, Stripe's page confirms it.
  const change = useMutation({
    mutationFn: (v: { plan_key: string; interval?: 'month' | 'year' }) => apiPost<{ url: string }>('/billing/change-plan', v),
    onSuccess: (d) => { if (d.url) window.location.href = d.url; },
  });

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
            follow your account: when that changes, the new amount starts at your next renewal, with nothing charged or refunded in between.
            Acres are the land your zones cover, counted once where zones overlap.
          </p>
          {active && canManage && (
            <p className="mt-1 text-[12px] text-[var(--fg-muted)]">
              Switching plans: Stripe shows you the new price before you confirm. The new plan starts straight away. If it renews on the same
              schedule, its price starts at your next renewal. If it renews on a different schedule (monthly to yearly, or back), its first
              payment is taken when you switch and a new period starts then. Nothing is refunded for the rest of the current period.
            </p>
          )}
          {plansQ.isError && <p role="alert" className="mt-2 text-[13px] text-[var(--risk-high)]">Couldn't load the plans. Reload the page to try again.</p>}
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
                      <li key={f.id} className="flex items-start gap-1.5 text-[13px]"><Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-[var(--risk-healthy)]" /> {f.name}</li>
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
                            onClick={() => change.mutate({ plan_key: p.key, interval: c.interval })} disabled={change.isPending}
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
        {change.isError && <p role="alert" className="text-[13px] text-[var(--risk-high)]">{checkoutError(change.error)}</p>}

        {/* Invoices */}
        <Card>
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-[var(--tracking-wide)] text-[var(--fg-subtle)] mb-3">
            <ReceiptText className="size-4 text-[var(--accent)]" /> Invoices
          </div>
          {invoicesQ.isError ? (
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
