// =============================================================================
// /login.html: the way in.
// -----------------------------------------------------------------------------
// Passwords are typed on Keycloak's own page, never here. This page sends people there,
// and forwards them to the right place when they come back signed in. Demo accounts show
// only when the server says it is a development server.
// =============================================================================

import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { apiGet, devLogin, ApiError } from '@crm/lib/api';
import { useAuthStore } from '@crm/lib/auth-store';
import { useTenantStore } from '@crm/lib/tenant-store';
import { clearSession, landingFor, refreshSession, signOut } from '@crm/lib/session';
import { useSurfaceMode } from '@crm/lib/surface-store';
import type { User } from '@crm/lib/types';
import { Button } from '@crm/components/ui/button';
import { Input, Label } from '@crm/components/ui/input';
import { Card, CardContent } from '@crm/components/ui/card';
import { BrandMark } from '@crm/components/ui/brand-mark';
import { SurfaceModeToggle } from '@crm/components/ui/surface-mode-toggle';

// Seeded by 300_farm_demo_accounts.sql.
const DEMO = [
  { who: 'admin', label: 'Platform admin', sees: 'Everything, including the control page' },
  { who: 'ops', label: 'Farm operations', sees: 'Adds farms, sets up zones, handles alerts' },
  { who: 'buyer', label: 'Portfolio lead', sees: 'Supplier portfolio and reports' },
  { who: 'grower', label: 'Grower', sees: 'Farms and findings' },
];

const ERRORS: Record<string, string> = {
  no_access: 'You signed in, but this email has no Report.Farm account. Ask the owner of your account to invite you.',
  try_again: 'Sign-in did not finish. Please try again.',
  not_configured: 'Sign-in is not set up on this server yet.',
  closed: 'Your account is closed. If an owner closed it, its data is kept for 30 days, then erased; if it closed because its plan ended, its data is erased the day it closes. Copies in our backups are deleted within a further 35 days. If this was a mistake, contact us.',
};

export function LoginPage() {
  useSurfaceMode();
  const params = new URLSearchParams(window.location.search);
  const [config, setConfig] = useState<{ sign_in: boolean; demo: boolean; sign_up?: boolean } | null>(null);
  const [state, setState] = useState<'checking' | 'ready' | 'no_page' | 'offline'>('checking');
  const [error, setError] = useState<string | null>(ERRORS[params.get('error') ?? ''] ?? null);
  const [demo, setDemo] = useState({ tenant: 'demo-buyer', email: '' });
  const [busy, setBusy] = useState(false);

  function land(user: User) {
    const to = landingFor(user);
    if (to) window.location.replace(to); else setState('no_page');
  }

  useEffect(() => {
    void (async () => {
      const now = await refreshSession();
      const { token, user } = useAuthStore.getState();
      // `token` exists only for development sign-ins.
      if (user && (now === 'in' || (now === 'out' && token))) return land(user);
      if (now === 'out') clearSession();
      try { setConfig(await apiGet('/auth/config')); setState('ready'); }
      catch { setState('offline'); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function demoSignIn(email: string) {
    setError(null); setBusy(true);
    try {
      const { token, user } = await devLogin(demo.tenant, email);
      useTenantStore.getState().setTenant(user.tenant_id, user.tenant_slug ?? demo.tenant, user.tenant_slug ?? demo.tenant);
      useAuthStore.getState().setSession(token, user);
      land(user);
    } catch (e) {
      setError(e instanceof ApiError ? `Demo sign-in failed: ${e.message}` : 'Demo sign-in failed.');
      setBusy(false);
    }
  }

  const next = params.get('next');
  return (
    <div className="flex min-h-screen w-full flex-col bg-[var(--bg)] text-[var(--fg)]">
      <div className="flex items-center justify-between px-4 py-4 sm:px-6">
        <a href="/" aria-label="Report.Farm home" className="flex items-center gap-2 rounded-[var(--radius-md)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          <BrandMark size={32} /><span className="text-[14px] font-semibold">Report.Farm</span>
        </a>
        <SurfaceModeToggle compact />
      </div>
      <main className="flex flex-1 items-start justify-center px-4 pb-10 pt-6 sm:items-center sm:pt-0">
        <div className="w-full max-w-md space-y-5">
          <Card><CardContent className="space-y-5 p-6">
            {state === 'checking' && <p role="status" className="text-[14px] text-[var(--fg-muted)]">Checking your sign-in…</p>}
            {state === 'offline' && <>
              <h1 className="text-[22px] font-semibold">We can't reach the server</h1>
              <Button size="lg" className="w-full" onClick={() => window.location.reload()}>Try again</Button>
            </>}
            {state === 'no_page' && <>
              <h1 className="text-[22px] font-semibold">Nothing to show yet</h1>
              <p className="text-[14px] text-[var(--fg-muted)]">You're signed in, but your account has no pages turned on. Ask the owner of your account to give you a role.</p>
              <Button size="lg" variant="outline" className="w-full" onClick={() => void signOut()}>Sign out</Button>
            </>}
            {state === 'ready' && <>
              <h1 className="text-[22px] font-semibold">Sign in to Report.Farm</h1>
              {error && <p role="alert" className="rounded-[var(--radius-md)] border border-[var(--risk-high)] px-3 py-2 text-[13px] text-[var(--risk-high)]">{error}</p>}
              {config?.sign_in && (
                <Button asChild size="lg" className="w-full">
                  <a href={`/api/v1/auth/oidc/login${next ? `?next=${encodeURIComponent(next)}` : ''}`}>Sign in <ArrowRight /></a>
                </Button>
              )}
              {!config?.sign_in && !config?.demo && !error && <p className="text-[14px] text-[var(--fg-muted)]">{ERRORS.not_configured}</p>}
              {config?.sign_up
                ? <p className="text-[13px] text-[var(--fg-muted)]">New here? <a className="underline underline-offset-2" href="/signup.html">Start a free trial</a>.</p>
                : <p className="text-[13px] text-[var(--fg-muted)]">New here? Accounts are by invitation. <a className="underline underline-offset-2" href="/contact.html">Ask us for one</a>.</p>}
            </>}
          </CardContent></Card>

          {state === 'ready' && config?.demo && (
            <Card><CardContent className="space-y-4 p-6">
              <h2 className="text-[15px] font-semibold">Demo accounts (development only)</h2>
              <div className="grid gap-2 sm:grid-cols-2">
                {DEMO.map((d) => (
                  <button key={d.who} type="button" disabled={busy} onClick={() => void demoSignIn(`${d.who}@${demo.tenant}.demo`)}
                    className="rounded-[var(--radius-lg)] border border-[var(--border)] p-3 text-left hover:border-[var(--border-strong)] hover:bg-[var(--surface-sunken)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50">
                    <span className="block text-[13px] font-medium">{d.label}</span>
                    <span className="block text-[12px] text-[var(--fg-muted)]">{d.sees}</span>
                  </button>
                ))}
              </div>
              <form className="grid gap-2 sm:grid-cols-[1fr_1.5fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); void demoSignIn(demo.email.trim()); }}>
                <div className="space-y-1"><Label htmlFor="tenant">Customer</Label>
                  <Input id="tenant" required value={demo.tenant} onChange={(e) => setDemo({ ...demo, tenant: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor="email">Email</Label>
                  <Input id="email" type="email" required value={demo.email} onChange={(e) => setDemo({ ...demo, email: e.target.value })} /></div>
                <Button type="submit" variant="outline" disabled={busy}>Go</Button>
              </form>
            </CardContent></Card>
          )}
        </div>
      </main>
    </div>
  );
}
