// =============================================================================
// DemoPlanMenu: "Switch demo plan", for Report.Farm staff during a sales demonstration.
// -----------------------------------------------------------------------------
// Lists the seven demo accounts (one per plan) that scripts/demo/load-portfolio.mjs made,
// and moves the staff member into one with the existing staff account switch (the same
// setTenant call TenantSwitcher makes). It shows only to platform staff (TopNav checks
// the role) and only while the demo switch is on: with it off, the server's
// /farm/demo/accounts lists nothing and this draws nothing. Notes: docs/core/demo-portfolio.md.
// =============================================================================

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Check, Presentation } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { useTenantStore } from '@crm/lib/tenant-store';
import { useAuthStore } from '@crm/lib/auth-store';
import { cn } from '@crm/lib/utils';

// --- pure: who sees the menu, tested in tests/unit/demo-portfolio.test.mjs ---
interface DemoAccount { scenario: string; plan: string; id: string; slug: string; display_name: string }
/** Platform staff only, and only once the server listed demo accounts (it answers 404 with
 *  the demo switch off, so nothing is listed). */
export const isStaff = (roles: readonly string[] | null | undefined): boolean => !!roles?.includes('platform:admin');
export const demoMenuShown = (roles: readonly string[] | null | undefined, accounts: readonly DemoAccount[] | null | undefined): boolean =>
  isStaff(roles) && !!accounts?.length;
// --- end pure ---

export function DemoPlanMenu() {
  const { user } = useAuthStore();
  const staff = isStaff(user?.roles);
  const { currentTenantSlug, setTenant } = useTenantStore();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const q = useQuery({
    queryKey: ['demo-portfolio', 'accounts'], enabled: staff, retry: false, staleTime: 5 * 60_000,
    queryFn: () => apiGet<DemoAccount[]>('/farm/demo/accounts'),
  });

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') { setOpen(false); triggerRef.current?.focus(); } }
    if (open) window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // Not staff, the switch off (404), or nothing loaded yet: no menu at all.
  if (!demoMenuShown(user?.roles, q.data) || !q.data) return null;

  const go = (a: DemoAccount) => {
    setOpen(false);
    if (a.slug === currentTenantSlug) return;
    setTenant(a.id, a.slug, a.display_name);
    // The page may be showing a farm that is not in the other account.
    window.location.assign('/operations.html');
  };

  return (
    <div className="relative">
      {/* Below lg the words are hidden and below sm the arrow too: the top bar has no room beside the links. */}
      <button ref={triggerRef} type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}
        aria-label="Switch demo plan" title="Switch demo plan"
        className={cn('inline-flex h-9 items-center gap-1.5 lg:gap-2 rounded-[var(--radius-full)] border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 lg:px-3 text-[12px] font-medium text-[var(--fg)] hover:bg-[var(--surface-sunken)]',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]')}>
        <Presentation className="size-3.5 text-[var(--fg-muted)]" aria-hidden />
        <span className="hidden lg:inline">Switch demo plan</span>
        <ChevronDown className="hidden sm:block size-3 text-[var(--fg-muted)]" aria-hidden />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <ul role="listbox" aria-label="Demo accounts"
            className="absolute right-0 top-11 z-50 min-w-[240px] rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--fg)] shadow-[var(--shadow-popover)]">
            <li role="presentation" className="px-2 pb-1.5 pt-1 text-[12px] text-[var(--fg-muted)]">Demo accounts. Their farms are public reference properties, not customers.</li>
            {q.data.map((a) => {
              const here = a.slug === currentTenantSlug;
              return (
                <li key={a.id} role="option" aria-selected={here}>
                  <button type="button" onClick={() => go(a)}
                    className="flex w-full items-center gap-2 rounded-[var(--radius-md)] px-2 py-1.5 text-left text-[13px] hover:bg-[var(--surface-sunken)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                    <Check className={cn('size-3.5 shrink-0', here ? '' : 'opacity-0')} aria-hidden />
                    <span>{a.display_name}</span>{here && <span className="sr-only">(current)</span>}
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
