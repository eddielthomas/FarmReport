// =============================================================================
// TrialCardStep: the card check a trial does before it adds its first farm.
// -----------------------------------------------------------------------------
// One card, one free trial. The owner checks a card on Stripe's own page (setup mode:
// nothing is charged), the server keeps only a scrambled fingerprint and drops the card
// (api/v1/billing/trial-card.mjs). Until then a trial can look around but not draw zones,
// run checks, or use anything we fetch from outside (weather, soil, maps: docs/core/card-gate.md).
// Coming back from Stripe (?card=checking&session=cs_...) waits for Stripe's message about
// that page, not an older answer still saved from an earlier card.
// =============================================================================

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { CreditCard, ArrowRight, Loader2 } from 'lucide-react';
import { apiGet, apiPost, ApiError } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';

export interface TrialCardStatus {
  required: boolean; checked: boolean; state: 'none' | 'checked' | 'refused';
  message: string | null; why: string; configured: boolean; canStart: boolean;
  /** For the page we came back from: has Stripe's message about it been handled? null: no such page. */
  sessionHandled: boolean | null;
}

// The Stripe page this screen came back from, if any.
const returnedFrom = (): string | null => {
  const p = new URLSearchParams(window.location.search);
  return p.get('card') === 'checking' ? p.get('session') : null;
};

// Still waiting for Stripe's message about the page we came back from?
export const awaitingCard = (d: TrialCardStatus | undefined) =>
  !!returnedFrom() && !!d?.required && !d.checked && d.sessionHandled === false;

// The account's card check. While coming back from Stripe, asks again every two seconds
// for a minute, until Stripe's message about that page has been handled.
export function useTrialCard() {
  const [since] = React.useState(() => Date.now());
  const session = returnedFrom();
  return useQuery({
    queryKey: ['billing', 'trial-card', session],
    queryFn: () => apiGet<TrialCardStatus>(`/billing/trial/card${session ? `?session=${encodeURIComponent(session)}` : ''}`),
    retry: false,
    refetchInterval: (q) => (awaitingCard(q.state.data) && Date.now() - since < 60_000 ? 2000 : false),
  });
}

// Shown in place of the onboarding wizard while a trial's card is not checked.
export function TrialCardStep({ status }: { status: TrialCardStatus }) {
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  // Stripe's message normally comes within seconds; after a minute, say so and offer the button again.
  const [late, setLate] = React.useState(false);
  React.useEffect(() => {
    if (!returnedFrom()) return undefined;
    const t = setTimeout(() => setLate(true), 60_000);
    return () => clearTimeout(t);
  }, []);
  // An answer saved from an earlier card is hidden while this page's answer is awaited.
  const pending = awaitingCard(status);
  const waiting = pending && !late;

  const go = async () => {
    setBusy(true); setProblem(null);
    try {
      const r = await apiPost<{ url: string }>('/billing/trial/card', {});
      window.location.assign(r.url);
    } catch (e) {
      const code = e instanceof ApiError ? e.message : '';
      setProblem(code === 'card_check_not_configured'
        ? "Card checks aren't working right now. Please try again later."
        : code === 'too_many_attempts'
          ? "You've tried several cards today. Please try again tomorrow, or tell us if you think this is a mistake."
          : 'We could not open the card check. Please try again.');
      setBusy(false);
    }
  };

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[560px] px-5 sm:px-8 py-20">
        <div className="rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)] p-5 text-center">
          <div className="mx-auto grid size-14 place-items-center rounded-[var(--radius-full)] bg-[var(--surface-sunken)] text-[var(--accent)]">
            <CreditCard className="size-7" />
          </div>
          <h1 className="mt-4 text-[22px] font-semibold font-[var(--font-display)] tracking-[var(--tracking-tight)]">
            Check a card to start your trial
          </h1>
          <p className="mt-2 text-[13px] text-[var(--fg-muted)]">{status.why}</p>
          <p className="mt-2 text-[13px] text-[var(--fg-muted)]">
            Once it's checked you can draw zones, run checks, and see what we fetch for your farm, such as weather, soil and maps.
          </p>
          <p className="mt-2 text-[13px] text-[var(--fg-muted)]">
            Please type in a credit or debit card. Apple Pay and Google Pay can't be used for this check.
          </p>
          {status.message && !pending && (
            <p role="alert" className="mt-4 rounded-[var(--radius-md)] border border-[var(--risk-high)] px-3 py-2 text-[13px] text-[var(--risk-high)]">{status.message}</p>
          )}
          {late && pending && (
            <p role="status" className="mt-4 text-[13px] text-[var(--fg-muted)]">The check is taking longer than usual. Refresh this page in a minute, or try again.</p>
          )}
          {problem && <p role="alert" className="mt-4 text-[13px] text-[var(--risk-high)]">{problem}</p>}
          <div className="mt-6">
            {!status.configured ? (
              <p role="status" className="text-[13px] text-[var(--fg-muted)]">Card checks aren't working right now. Please try again later, or tell us.</p>
            ) : waiting ? (
              <p role="status" className="inline-flex items-center gap-2 text-[13px] text-[var(--fg-muted)]">
                <Loader2 className="size-4 animate-spin" /> Checking your card… This page updates by itself.
              </p>
            ) : status.canStart ? (
              <Button variant="accent" size="lg" onClick={() => void go()} disabled={busy}>
                {busy ? 'Opening…' : <>{status.state === 'refused' ? 'Try another card' : 'Check my card'} <ArrowRight className="size-4" /></>}
              </Button>
            ) : (
              <p className="text-[13px] text-[var(--fg-muted)]">An owner of this account needs to check a card first. You can look around meanwhile.</p>
            )}
          </div>
          <p className="mt-6 text-[12px] text-[var(--fg-subtle)]">
            You can still look around without it. <a className="underline underline-offset-2" href="/operations.html">Back to your farms</a>
          </p>
        </div>
      </div>
    </div>
  );
}
