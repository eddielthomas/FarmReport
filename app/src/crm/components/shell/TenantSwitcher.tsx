// =============================================================================
// TenantSwitcher — tenant dropdown in the top-right cluster (S7C re-skin)
// -----------------------------------------------------------------------------
// Trigger is a pill that matches the SurfaceModeToggle / sign-out button. The
// dropdown panel uses the new surface tokens, with focusable rows + a tiny
// "current tenant" check indicator.
// =============================================================================

import { useEffect, useState, useRef } from 'react';
import { apiGet } from '@crm/lib/api';
import { switchTenant } from '@crm/lib/orgs';
import { useTenantStore } from '@crm/lib/tenant-store';
import { useAuthStore } from '@crm/lib/auth-store';
import type { Tenant } from '@crm/lib/types';
import { ChevronDown, Building2, Check } from 'lucide-react';
import { cn } from '@crm/lib/utils';

interface KnownTenant { id?: string; slug: string; display_name: string; }

export function TenantSwitcher() {
  const { currentTenantSlug, currentTenantName, setTenant } = useTenantStore();
  const { user, accounts } = useAuthStore();
  // Platform administrators can look at any customer. Everyone else moves between the
  // accounts they belong to.
  const operator = !!user?.roles.includes('platform:admin');
  const [open, setOpen] = useState(false);
  const [tenants, setTenants] = useState<KnownTenant[]>([]);
  const choices = operator ? tenants : accounts.map((a) => ({ slug: a.slug, display_name: a.name }));
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!operator) return;
    apiGet<Tenant[]>('/tenants')
      .then((rows) => {
        if (rows.length > 0) setTenants(rows.map((t) => ({ id: t.id, slug: t.slug, display_name: t.display_name })));
      })
      .catch(() => { /* non-admin → silent */ });
  }, [operator]);

  // Esc closes; clicking outside closes.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { setOpen(false); triggerRef.current?.focus(); }
    }
    if (open) window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  async function switchTo(t: KnownTenant) {
    setOpen(false);
    if (t.slug === currentTenantSlug) return;
    try {
      if (operator && t.id) setTenant(t.id, t.slug, t.display_name);
      else await switchTenant(t.slug);
      // The page may be showing a farm that is not in the other account.
      window.location.assign('/operations.html');
    } catch (err) {
      console.error('[tenant-switch] failed:', err);
    }
  }

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        // Below lg the name is hidden and below sm the arrow too (the top bar has no room), so the name is said here.
        aria-label={`Account: ${currentTenantName ?? currentTenantSlug ?? 'choose an account'}`}
        title={currentTenantName ?? currentTenantSlug ?? 'Choose an account'}
        className={cn(
          'inline-flex items-center gap-1.5 lg:gap-2 h-9 px-2.5 lg:px-3 rounded-[var(--radius-full)]',
          'border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)]',
          'hover:bg-[var(--surface-sunken)]',
          'transition-colors duration-[var(--duration-fast)]',
          'text-[12px] font-medium',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]',
        )}
      >
        <Building2 className="size-3.5 text-[var(--fg-muted)]" />
        <span className="hidden lg:inline max-w-[12ch] truncate">
          {currentTenantName ?? currentTenantSlug ?? 'Choose an account'}
        </span>
        <ChevronDown className="hidden sm:block size-3 text-[var(--fg-muted)]" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <ul
            role="listbox"
            className={cn(
              'absolute right-0 top-11 z-50 min-w-[220px] p-1.5',
              'rounded-[var(--radius-lg)] border border-[var(--border)]',
              'bg-[var(--surface-elevated)] text-[var(--fg)]',
              'shadow-[var(--shadow-popover)]',
            )}
          >
            <li
              role="presentation"
              className="px-2 pt-1 pb-1.5 text-[10px] uppercase tracking-[var(--tracking-wide)] text-[var(--fg-muted)]"
            >
              Switch account
            </li>
            {choices.map((t) => {
              const active = currentTenantSlug === t.slug;
              return (
                <li key={t.slug} role="option" aria-selected={active}>
                  <button
                    type="button"
                    onClick={() => switchTo(t)}
                    className={cn(
                      'w-full text-left flex items-start gap-2 px-2 py-1.5 rounded-[var(--radius-md)]',
                      'hover:bg-[var(--surface-sunken)] transition-colors duration-[var(--duration-fast)]',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                    )}
                  >
                    <Check
                      className={cn(
                        'size-3.5 mt-0.5 shrink-0',
                        active ? 'text-[var(--accent-strong)]' : 'opacity-0',
                      )}
                    />
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium text-[var(--fg)] truncate">
                        {t.display_name}
                      </div>
                      <div className="text-[10px] text-[var(--fg-muted)] font-mono">{t.slug}</div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
