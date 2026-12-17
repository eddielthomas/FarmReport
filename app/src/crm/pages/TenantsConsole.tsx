// =============================================================================
// TenantsConsole — the tenants/account surface router.
// -----------------------------------------------------------------------------
// tenants.html mounts this. Billing lives under the same surface (the Stripe
// Checkout/Portal redirects land on /tenants.html?billing=…):
//   /tenants.html                    → Tenant Admin (default)
//   /tenants.html?view=billing       → Billing & Subscription
//   /tenants.html?view=platform      → Platform control (platform administrators)
//   /tenants.html?billing=success|…  → Billing (post-checkout / portal return)
// =============================================================================

import { TenantAdmin } from './TenantAdmin';
import { PlatformControl } from './PlatformControl';
import { useHasRole } from '@crm/lib/auth-store';
import { BillingPanel } from '@crm/components/billing/BillingPanel';

export function TenantsConsole() {
  const operator = useHasRole('platform:admin');
  const p = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  if (p.get('view') === 'billing' || p.has('billing')) return <BillingPanel />;
  if (p.get('view') === 'platform' && operator) return <PlatformControl />;
  return <TenantAdmin />;
}
