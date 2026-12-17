// Signing in and out. The browser never holds the key to the session: it is in a cookie
// that scripts cannot read. What is kept here is only who the person is, for display.
import { useAuthStore, allowedSurfacesForRoles, primarySurfaceForRoles, sanitizeNextUrl } from './auth-store';
import { useTenantStore } from './tenant-store';
import { disconnectFieldSocket } from './field-socket';
import type { Account, User } from './types';

interface SessionReply { authenticated: boolean; user?: User; accounts?: Account[] }

// Asks the server who is signed in. 'unknown' means it could not be reached.
export async function refreshSession(): Promise<'in' | 'out' | 'unknown'> {
  let s: SessionReply;
  try {
    const r = await fetch('/api/v1/auth/session', { cache: 'no-store' });
    if (!r.ok) return 'unknown';
    s = (await r.json()).data;
  } catch { return 'unknown'; }
  if (!s.authenticated || !s.user) return 'out';
  useAuthStore.getState().setSession(null, s.user, s.accounts ?? []);
  // Platform administrators may be looking at another customer; everyone else is where
  // the server says they are.
  const { currentTenantId, setTenant } = useTenantStore.getState();
  if (!currentTenantId || (currentTenantId !== s.user.tenant_id && !s.user.roles.includes('platform:admin'))) {
    setTenant(s.user.tenant_id, s.user.tenant_slug ?? '', s.user.tenant_name ?? s.user.tenant_slug);
  }
  return 'in';
}

export function clearSession(): void {
  disconnectFieldSocket();
  useAuthStore.getState().clear();
  useTenantStore.getState().clear();
}

export async function signOut(): Promise<void> {
  let url = '/login.html';
  try {
    const r = await fetch('/api/v1/auth/logout', { method: 'POST', headers: { 'x-report-farm': '1' } });
    url = (await r.json()).data?.url ?? url;
  } catch { /* still forget them here */ }
  clearSession();
  window.location.replace(url);
}

// Where to go after signing in: where they were headed if they may, else their own start
// page. Null when their roles open no page at all.
export function landingFor(user: User): string | null {
  const next = new URLSearchParams(window.location.search).get('next');
  const page = sanitizeNextUrl(next);
  if (page && page !== 'login.html' && allowedSurfacesForRoles(user.roles).has(page)) {
    return `/${page}${next?.match(/\?[^#]*/)?.[0] ?? ''}`;
  }
  const own = primarySurfaceForRoles(user.roles);
  return own === 'login.html' ? null : `/${own}`;
}
