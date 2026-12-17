// =============================================================================
// FarmConsole — the farm surface router (Wave-2).
// -----------------------------------------------------------------------------
// The operations.html entry mounts this. It picks the active farm view from the
// URL query string so all farm screens live under one surface without new HTML
// entries:
//   /operations.html                 → Portfolio, or My farms on plans without one
//   /operations.html?view=team       → People in this account (owners)
//   /operations.html?view=billing    → Plan, credits and invoices (owners)
//   /operations.html?view=onboard    → Onboarding Copilot
//   /operations.html?view=features   → What works now and what is coming
//   /operations.html?farm=<uuid>     → Farm Detail
// Navigation is plain hrefs (full reload) — simple, robust, and each view reads
// its own params. FarmDetail is loaded lazily so the surface still compiles if
// that screen isn't present yet.
// =============================================================================

import { lazy, Suspense } from 'react';
import { PortfolioDashboard } from './PortfolioDashboard';
import { OnboardingCopilot } from './OnboardingCopilot';
import { OperationsCommandCenter } from './OperationsCommandCenter';
import { FeaturesPage } from './FeaturesPage';
import { MyFarms } from './MyFarms';
import { TeamPage } from './TeamPage';
import { BillingPanel } from '@crm/components/billing/BillingPanel';
import { useCatalogue } from '@crm/lib/catalogue';

// Lazy so a missing FarmDetail module never breaks the whole surface.
const FarmDetail = lazy(() =>
  import('./FarmDetail')
    .then((m) => ({ default: m.FarmDetail }))
    .catch(() => ({ default: () => <MissingView name="Farm Detail" /> })),
);

function MissingView({ name }: { name: string }) {
  return (
    <div className="crm h-full grid place-items-center bg-[var(--bg)] text-[var(--fg-muted)]">
      <div className="text-center">
        <div className="text-[15px] font-semibold text-[var(--fg)]">{name} is coming online</div>
        <a href="/operations.html" className="text-[13px] text-[var(--accent)]">← Back to portfolio</a>
      </div>
    </div>
  );
}

function Home() {
  const q = useCatalogue();
  if (q.isLoading) return <div className="crm grid h-full place-items-center bg-[var(--bg)] text-[13px] text-[var(--fg-subtle)]">Loading…</div>;
  return q.data?.find((c) => c.id === 'buyer-portfolio')?.status === 'available' ? <PortfolioDashboard /> : <MyFarms />;
}

export function FarmConsole() {
  const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  const view = params.get('view');
  const farmId = params.get('farm');

  if (view === 'command') return <OperationsCommandCenter />;
  if (view === 'features') return <FeaturesPage />;
  if (view === 'team') return <TeamPage />;
  if (view === 'billing' || params.has('billing')) return <BillingPanel />;
  if (view === 'onboard') return <OnboardingCopilot />;
  if (farmId) {
    return (
      <Suspense fallback={<div className="crm h-full grid place-items-center bg-[var(--bg)] text-[var(--fg-subtle)]"><span className="animate-pulse text-[13px]">Loading farm…</span></div>}>
        <FarmDetail />
      </Suspense>
    );
  }
  return <Home />;
}
