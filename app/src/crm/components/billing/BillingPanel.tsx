// =============================================================================
// BillingPanel — account subscription & invoices (Stripe self-serve).
// -----------------------------------------------------------------------------
// Wired to /api/v1/billing/*. Shows the tenant's current plan, the plan catalog
// (Subscribe → hosted Stripe Checkout), a "Manage billing" button (hosted Stripe
// Customer Portal), and the invoice history. Degrades to an honest, actionable
// empty-state when Stripe isn't configured (no keys / SDK) instead of erroring.
// =============================================================================

import { useQuery, useMutation } from '@tanstack/react-query';
import { CreditCard, ExternalLink, Check, Loader2, ReceiptText, ShieldAlert } from 'lucide-react';
import { apiGet, apiPost, ApiError } from '@crm/lib/api';
import { planPrice } from '@crm/lib/plan-price';

interface PlanDef {
  key: string; name: string; audience: string; status: 'approved' | 'draft'; purchasable: boolean;
  price: Record<string, unknown>; includes: { id: string; name: string }[];
}
interface Credits {
  charging: boolean; available: number;
  lots: { source: 'plan' | 'pack' | 'adjustment'; remaining: number; expires_at: string }[];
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
};
const checkoutError = (e: unknown) =>
  (e instanceof ApiError && Object.hasOwn(CHECKOUT_ERRORS, e.message) ? CHECKOUT_ERRORS[e.message]
    : "Couldn't start checkout. Please try again in a minute.");

const money = (minor: number | null, cur = 'usd') =>
  minor == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: cur.toUpperCase() }).format(minor / 100);
// A subscription that still exists at Stripe but gives no plan: say why, and what to do.
const STUCK: Record<string, string> = {
  unpaid: "Your last payment didn't go through, so your plan is on hold.",
  paused: 'Your subscription is paused.',
};
const stuckLine = (status: string) =>
  (Object.hasOwn(STUCK, status) ? STUCK[status] : 'Your subscription is not active.');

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
    mutationFn: (plan_key: string) => apiPost<{ url: string }>('/billing/checkout', { plan_key }),
    onSuccess: (d) => { if (d.url) window.location.href = d.url; },
  });
  const portal = useMutation({
    mutationFn: () => apiPost<{ url: string }>('/billing/portal', {}),
    onSuccess: (d) => { if (d.url) window.location.href = d.url; },
  });

  const s = status.data;
  const configured = s?.configured ?? plansQ.data?.configured ?? false;
  const active = s?.activePlanKey ?? null;
  const canManage = s?.canManage ?? false;
  // A subscription that is not live but still exists (unpaid, paused): no plan, and no
  // Subscribe either, because checkout would refuse it. Manage billing sorts it out.
  const stuck = !active && !!s?.blocksCheckout;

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
            {s?.subscription ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-[20px] font-semibold capitalize">{s.subscription.plan_key ?? 'Subscription'}</div>
                  {stuck ? (
                    <div className="text-[12px] text-[var(--fg-muted)] mt-0.5 max-w-[60ch]">
                      {stuckLine(s.subscription.status)}{' '}
                      {canManage ? 'Use Manage billing to update your card or restart it.' : 'An owner of this account can sort this out in Manage billing.'}
                    </div>
                  ) : (
                    <div className="text-[12px] text-[var(--fg-muted)] mt-0.5">
                      {s.subscription.cancel_at_period_end ? 'Cancels' : 'Renews'}{' '}
                      {s.subscription.current_period_end ? new Date(s.subscription.current_period_end).toLocaleDateString() : '—'}
                    </div>
                  )}
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-full)] px-3 py-1 text-[12px] font-semibold"
                  style={{ color: statusTint(s.subscription.status), background: `color-mix(in oklch, ${statusTint(s.subscription.status)} 15%, transparent)` }}>
                  <span className="size-2 rounded-full" style={{ background: statusTint(s.subscription.status) }} />
                  {s.subscription.status}
                </span>
              </div>
            ) : (
              <div className="text-[13px] text-[var(--fg-muted)]">No active subscription. Choose a plan below to get started.</div>
            )}
          </Card>
        )}

        {/* Credits */}
        {creditsQ.data && <CreditsCard credits={creditsQ.data} />}

        {/* Plans */}
        <div>
          <h2 className="text-[18px] font-semibold">Plans</h2>
          {plansQ.data?.plans.some((p) => p.status === 'draft') && (
            <p className="mt-1 text-[13px] text-[var(--fg-muted)]">These prices are a draft. Nothing is for sale or charged yet.</p>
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
                  <ul className="mb-4 mt-3 space-y-1.5">
                    {p.includes.map((f) => (
                      <li key={f.id} className="flex items-start gap-1.5 text-[13px]"><Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-[var(--risk-healthy)]" /> {f.name}</li>
                    ))}
                    {p.includes.length === 0 && <li className="text-[13px] text-[var(--fg-muted)]">Nothing is switched on in this plan yet.</li>}
                  </ul>
                  <div className="mt-auto">
                    {active === p.key ? (
                      <div className="rounded-[var(--radius-full)] bg-[var(--surface-sunken)] py-2 text-center text-[13px] font-semibold text-[var(--fg-muted)]">Current plan</div>
                    ) : (active || stuck) && p.purchasable && canManage ? (
                      <p className="text-center text-[12px] text-[var(--fg-muted)]">To change plans, open Manage billing. If this plan isn't offered there, contact us.</p>
                    ) : p.purchasable && canManage ? (
                      <button
                        onClick={() => checkout.mutate(p.key)} disabled={checkout.isPending}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-[var(--radius-full)] bg-[var(--accent)] py-2 text-[13px] font-semibold text-[var(--fg-on-accent)] disabled:opacity-50"
                      >
                        {checkout.isPending && checkout.variables === p.key ? <Loader2 className="size-4 animate-spin" /> : null} Subscribe
                      </button>
                    ) : null}
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
        {checkout.isError && <p role="alert" className="text-[13px] text-[var(--risk-high)]">{checkoutError(checkout.error)}</p>}

        {/* Invoices */}
        <Card>
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-[var(--tracking-wide)] text-[var(--fg-subtle)] mb-3">
            <ReceiptText className="size-4 text-[var(--accent)]" /> Invoices
          </div>
          {(invoicesQ.data?.length ?? 0) === 0 ? (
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
                      <td className="py-2.5 pr-3 text-[var(--fg-muted)]">{new Date(inv.created_at).toLocaleDateString()}</td>
                      <td className="py-2.5 pr-3"><span style={{ color: statusTint(inv.status) }}>{inv.status}</span></td>
                      <td className="py-2.5 pr-3 tabular-nums text-right">{money(inv.amount_paid ?? inv.amount_due, inv.currency)}</td>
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
  return (
    <Card>
      <h2 className="text-[18px] font-semibold">Credits</h2>
      {credits.charging ? (
        <>
          <p className="mt-2 text-[26px] font-semibold tabular-nums">{credits.available.toLocaleString()} <span className="text-[13px] font-normal text-[var(--fg-muted)]">left</span></p>
          <ul className="mt-1 text-[12px] tabular-nums text-[var(--fg-muted)]">
            {credits.lots.slice(0, 4).map((l) => <li key={l.expires_at + l.source + l.remaining}>{l.remaining.toLocaleString()} {l.source === 'plan' ? 'from your plan' : 'bought or added'}, use by {day(l.expires_at)}</li>)}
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
