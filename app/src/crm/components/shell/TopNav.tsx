// =============================================================================
// TopNav — top app shell (S7C re-skin)
// -----------------------------------------------------------------------------
// Concept layout:
//   ┌──────────────────────────────────────────────────────────────────────┐
//   │  [Mark] RWR · COMMAND   [PillTabs cross-surface]   [θ] [tenant] [me] │
//   └──────────────────────────────────────────────────────────────────────┘
// Cross-surface links render via PillTabs styling. Tenant switcher + sign-out
// + surface-mode toggle live in the right cluster. BrandMark is the logo.
// =============================================================================

import * as React from 'react';
import { useAuthStore, useHasAnyRole, allowedSurfacesForRoles } from '@crm/lib/auth-store';
import { useTenantStore } from '@crm/lib/tenant-store';
import { signOut } from '@crm/lib/session';
import { TenantSwitcher } from './TenantSwitcher';
import { DemoPlanMenu } from './DemoPlanMenu';
import { DistrictSwitcher } from './DistrictSwitcher';
import { cn } from '@crm/lib/utils';
import { useFeatures, useMaySee } from '@crm/features/registry';
import { BrandMark } from '@crm/components/ui/brand-mark';
import { SurfaceModeToggle } from '@crm/components/ui/surface-mode-toggle';
import { fitNav, type FitPlan } from './nav-fit';
import {
  ChevronDown, Globe2, Users2, ClipboardCheck, BarChart3, Building,
  UserCog, LayoutDashboard, Headset, LogOut, Truck, ListChecks, ToggleRight, UsersRound, CreditCard, FileText, Boxes, MoreHorizontal,
} from 'lucide-react';

interface NavLink {
  href: string;
  label: string;
  icon: React.ReactNode;
  key: string;
  /** The HTML entry filename this link points at — matched against
   *  `allowedSurfacesForRoles()` (Sprint 12 single source of truth). */
  surface: string;
  /** Only for people who manage the account. */
  owner?: boolean;
  /** Only for owners and managers who see every farm (they choose which supplier's farms people see). */
  managers?: boolean;
  /** Only while the customer has this capability. */
  capability?: string;
  /** Drawn around the link; it may hide it (a feature's nav.When). */
  When?: React.ComponentType<{ children: React.ReactNode }>;
}

// Sprint 12 — link visibility is now driven by the canonical
// allowedSurfacesForRoles() allow-list, NOT by per-link role lists. This
// ensures the nav, the post-login redirect, and the inline role-gate stay in
// lockstep — change the allow-list in auth-store.ts and every UX surface
// updates together.
// NOTE: the legacy '/dashboard.html' "Map" surface (RWR water-distribution
// concept map) is intentionally NOT in the farm nav — the farm map experience
// lives in Portfolio (operations) + Farm Detail. dashboard.html is a legacy
// file pending removal.
const LINKS: NavLink[] = [
  { href: '/operations.html', label: 'Farms',      icon: <LayoutDashboard className="size-3.5" />, key: 'operations', surface: 'operations.html' },
  // The farm map and digital twins (studio.html), for customers whose plan has them.
  { href: '/studio.html', label: 'Farm map', icon: <Boxes className="size-3.5" />, key: 'studio', surface: 'operations.html', capability: 'twin-layers' },
  { href: '/tenants.html?view=platform', label: 'Control', icon: <ToggleRight className="size-3.5" />, key: 'platform', surface: 'tenants.html' },
  { href: '/sales.html',      label: 'Buyers',     icon: <Users2 className="size-3.5" />,         key: 'sales',      surface: 'sales.html' },
  { href: '/pm.html',         label: 'Programs',   icon: <ClipboardCheck className="size-3.5" />, key: 'pm',         surface: 'pm.html' },
  { href: '/analytics.html',  label: 'Analytics',  icon: <BarChart3 className="size-3.5" />,      key: 'analytics',  surface: 'analytics.html' },
  { href: '/operations.html?view=features', label: 'Features', icon: <ListChecks className="size-3.5" />, key: 'features', surface: 'operations.html' },
  { href: '/operations.html?view=reports', label: 'Reports', icon: <FileText className="size-3.5" />, key: 'reports', surface: 'operations.html', capability: 'reports' },
  { href: '/operations.html?view=team', label: 'Team', icon: <UsersRound className="size-3.5" />, key: 'team', surface: 'operations.html', managers: true },
  { href: '/operations.html?view=billing', label: 'Billing', icon: <CreditCard className="size-3.5" />, key: 'billing', surface: 'operations.html', owner: true },
  { href: '/staff.html',      label: 'Staff',      icon: <UserCog className="size-3.5" />,        key: 'staff',      surface: 'staff.html' },
  { href: '/tenants.html',    label: 'Tenants',    icon: <Building className="size-3.5" />,       key: 'tenants',    surface: 'tenants.html' },
  { href: '/customer.html',   label: 'Growers',    icon: <Headset className="size-3.5" />,        key: 'customer',   surface: 'customer.html' },
  { href: '/vendor.html',     label: 'Suppliers',  icon: <Truck className="size-3.5" />,          key: 'vendor',     surface: 'vendor.html' },
];

function VisibleLinks() {
  const userRoles = useAuthStore((s) => s.user?.roles) ?? [];
  const allowed = allowedSurfacesForRoles(userRoles);
  const owner = useHasAnyRole('account:owner');
  // Someone who sees one supplier's farms manages nobody; on another account (staff) it does not apply.
  const tenantId = useTenantStore((s) => s.currentTenantId);
  const limited = useAuthStore((s) => !!s.user?.supplier_id && s.user.tenant_id === tenantId);
  const manager = useHasAnyRole('account:owner', 'farm:onboard') && !limited;
  const { views } = useFeatures();
  const maySee = useMaySee();
  const own = LINKS.filter((l) => allowed.has(l.surface) && (!l.owner || owner) && (!l.managers || manager) && (!l.capability || maySee({ capability: l.capability, reading: true })));
  if (!allowed.has('operations.html')) return own;
  // Pages that features added, after the platform's own.
  const more = views.filter((v) => v.nav && maySee(v)).sort((a, b) => a.nav!.order - b.nav!.order).map((v): NavLink => {
    const Icon = v.nav!.icon;
    return { href: `/operations.html?view=${v.view}`, label: v.nav!.label, icon: <Icon className="size-3.5" />, key: `view:${v.view}`, surface: 'operations.html', When: v.nav!.When };
  });
  return [...own, ...more];
}

const pill = (isActive: boolean) => cn(
  'inline-flex items-center gap-1.5 h-8 px-3 rounded-[var(--radius-full)] shrink-0',
  'text-[12px] font-medium whitespace-nowrap',
  'transition-colors duration-[var(--duration-fast)] ease-[var(--easing-standard)]',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]',
  isActive
    ? 'bg-[var(--fg)] text-[var(--fg-inverted)] shadow-[var(--shadow-card)] focus-visible:ring-[var(--ring)]'
    : 'bg-transparent text-[var(--fg-muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-sunken)] focus-visible:ring-[var(--ring)]',
);

/** One link in the bar. Below md only the icon shows, except for the page you are on. */
function Pill({ l, isActive, measure }: { l: NavLink; isActive: boolean; measure?: boolean }) {
  return (
    <a
      href={l.href}
      role={measure ? undefined : 'tab'}
      aria-selected={measure ? undefined : isActive}
      aria-current={!measure && isActive ? 'page' : undefined}
      aria-label={l.label}
      title={l.label}
      tabIndex={measure ? -1 : undefined}
      data-nav-key={measure ? l.key : undefined}
      className={pill(isActive)}
    >
      {l.icon}
      <span className={isActive ? 'inline' : 'hidden md:inline'}>{l.label}</span>
    </a>
  );
}

const wrapWhen = (l: NavLink, node: React.ReactElement) => (l.When ? <l.When key={l.key}>{node}</l.When> : <React.Fragment key={l.key}>{node}</React.Fragment>);

const moreButtonClass = cn(
  'inline-flex items-center gap-1 h-8 px-2.5 sm:pl-3 sm:pr-2 rounded-[var(--radius-full)] shrink-0',
  'text-[12px] font-medium whitespace-nowrap border border-[var(--border)]',
  'transition-colors duration-[var(--duration-fast)]',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]',
);

/**
 * What the More button shows: the word from sm up, and only "..." on a phone. Staff carry
 * two switchers on the right (account, demo plan), and with the word the button did not fit:
 * at 390 px it covered the theme switch and pushed the page's own link out of sight.
 * The measured copy draws the same, so the widths agree.
 */
function MoreFace({ open = false }: { open?: boolean }) {
  return (
    <>
      <MoreHorizontal className="size-4 sm:hidden" aria-hidden="true" />
      <span className="hidden sm:inline">More</span>
      <ChevronDown className={cn('hidden sm:block size-3.5 transition-transform duration-[var(--duration-fast)]', open && 'rotate-180')} aria-hidden="true" />
    </>
  );
}

/**
 * The links, as many as fit; the rest go into a "More" menu. What fits is measured, not
 * guessed from a breakpoint: the set of links changes with role, plan and feature (and a
 * nav.When can hide one after its data loads), so a fixed width would be wrong for someone.
 * A hidden copy of the row (each link inside its When, so a hidden link is simply absent)
 * is measured whenever it or the room changes; fitNav (nav-fit.ts) decides the split.
 */
function FittedLinks({ links, active }: { links: NavLink[]; active: string | null }) {
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const measureRef = React.useRef<HTMLDivElement>(null);
  const [plan, setPlan] = React.useState<FitPlan | null>(null);
  const linkKeys = links.map((l) => l.key).join();

  React.useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const row = measureRef.current;
    if (!wrap || !row) return undefined;
    const measure = () => {
      const drawn = [...row.querySelectorAll<HTMLElement>('[data-nav-key]')].map((el) => ({ key: el.dataset.navKey!, width: el.offsetWidth }));
      const more = row.querySelector<HTMLElement>('[data-nav-more]')?.offsetWidth ?? 0;
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      const next = fitNav(drawn, wrap.clientWidth, gap, more, active);
      setPlan((prev) => (prev && prev.shown.join() === next.shown.join() && prev.menu.join() === next.menu.join() ? prev : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(wrap);
    ro.observe(row);
    return () => ro.disconnect();
  }, [active, linkKeys]);

  const byKey = new Map(links.map((l) => [l.key, l]));
  // Until the first measure, draw every link as before.
  const shown = plan ? plan.shown.map((k) => byKey.get(k)).filter((l): l is NavLink => !!l) : links;
  const menu = plan ? plan.menu.map((k) => byKey.get(k)).filter((l): l is NavLink => !!l) : [];

  return (
    <div ref={wrapRef} className="relative flex items-center gap-1 min-w-0 flex-1">
      {/* The hidden copy that is measured. Not seen, not focusable, not read out. */}
      <div aria-hidden="true" className="absolute inset-0 overflow-hidden invisible pointer-events-none">
        <div ref={measureRef} className="flex items-center gap-1 w-max">
          {links.map((l) => wrapWhen(l, <Pill l={l} isActive={l.key === active} measure />))}
          <span data-nav-more className={moreButtonClass}><MoreFace /></span>
        </div>
      </div>
      <div role="tablist" aria-label="Surfaces" className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
        {shown.map((l) => wrapWhen(l, <Pill l={l} isActive={l.key === active} />))}
      </div>
      {menu.length > 0 && <MoreMenu links={menu} />}
    </div>
  );
}

/** The "More" button and its menu of the links that did not fit. */
function MoreMenu({ links }: { links: NavLink[] }) {
  const [open, setOpen] = React.useState(false);
  const [pos, setPos] = React.useState<{ top: number; left: number } | null>(null);
  const btnRef = React.useRef<HTMLButtonElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const focusFirst = React.useRef<'first' | 'last'>('first');
  const id = React.useId();
  const menuId = `more-menu-${id.replace(/:/g, '')}`;

  const items = () => [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  const close = (refocus: boolean) => { setOpen(false); if (refocus) btnRef.current?.focus(); };

  // Place the menu under the button, kept inside the screen.
  React.useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const b = btnRef.current?.getBoundingClientRect();
    const w = menuRef.current?.offsetWidth ?? 192;
    if (b) setPos({ top: b.bottom + 6, left: Math.max(8, Math.min(b.right - w, window.innerWidth - w - 8)) });
  }, [open]);
  // Once it is placed (and so visible), focus the first item, or the last after ArrowUp.
  React.useEffect(() => {
    if (!open || !pos) return;
    const all = items();
    (focusFirst.current === 'last' ? all[all.length - 1] : all[0])?.focus();
  }, [open, pos]);

  // Close on a click or touch outside, and when the window changes size.
  React.useEffect(() => {
    if (!open) return undefined;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !btnRef.current?.contains(t)) setOpen(false);
    };
    const resize = () => setOpen(false);
    document.addEventListener('pointerdown', down, true); // capture: the map may stop it bubbling
    window.addEventListener('resize', resize);
    return () => { document.removeEventListener('pointerdown', down, true); window.removeEventListener('resize', resize); };
  }, [open]);

  const onButtonKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      focusFirst.current = e.key === 'ArrowUp' ? 'last' : 'first';
      if (open) { const all = items(); (e.key === 'ArrowUp' ? all[all.length - 1] : all[0])?.focus(); } else setOpen(true);
    }
  };
  const onMenuKey = (e: React.KeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => { e.preventDefault(); all[(i + all.length) % all.length]?.focus(); };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(all.length - 1);
    else if (e.key === 'Escape') { e.preventDefault(); close(true); }
    else if (e.key === 'Tab') setOpen(false); // let focus move on to the next thing
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label="More pages"
        title="More pages"
        onClick={() => { focusFirst.current = 'first'; setOpen((o) => !o); }}
        onKeyDown={onButtonKey}
        className={cn(moreButtonClass, open
          ? 'bg-[var(--surface-sunken)] text-[var(--fg)]'
          : 'bg-[var(--surface)] text-[var(--fg-muted)] hover:text-[var(--fg)] hover:bg-[var(--surface-sunken)]')}
      >
        <MoreFace open={open} />
      </button>
      <div
        ref={menuRef}
        id={menuId}
        role="menu"
        aria-label="More pages"
        hidden={!open}
        onKeyDown={onMenuKey}
        style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, visibility: 'hidden' }}
        className={cn(
          'fixed z-[60] min-w-[12rem] max-w-[calc(100vw-16px)] max-h-[calc(100vh-80px)] overflow-y-auto p-1',
          'rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--fg)] shadow-[var(--shadow-card)]',
        )}
      >
        {links.map((l) => wrapWhen(l, (
          <a
            href={l.href}
            role="menuitem"
            tabIndex={-1}
            onClick={() => setOpen(false)}
            className={cn(
              'flex items-center gap-2 h-10 px-3 rounded-[var(--radius-sm)] text-[13px] font-medium whitespace-nowrap',
              'text-[var(--fg)] hover:bg-[var(--surface-sunken)] focus:bg-[var(--surface-sunken)] focus:outline-none',
              'focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
            )}
          >
            {l.icon}
            {l.label}
          </a>
        )))}
      </div>
    </>
  );
}

export function TopNav({ active }: { active: string }) {
  const { user, accounts } = useAuthStore();
  const accountName = useTenantStore((s) => s.currentTenantName);
  const links = VisibleLinks();
  // Links into a view of a page win over the page itself.
  const here = window.location.pathname + window.location.search;
  const activeKey = links.find((l) => l.href.includes('?') && here.startsWith(l.href))?.key
    ?? links.find((l) => !l.href.includes('?') && l.key === active)?.key ?? null;

  return (
    <nav
      className={cn(
        'h-14 flex items-center justify-between px-3 sm:px-4',
        'border-b border-[var(--border)] bg-[var(--bg-elevated)]',
        'text-[var(--fg)] z-50 gap-2',
      )}
      role="navigation"
      aria-label="Primary"
    >
      {/* ---- LEFT — brand + cross-surface tabs ---------------------------- */}
      <div className="flex items-center gap-3 sm:gap-4 min-w-0 flex-1">
        <a
          href="/"
          className="flex items-center gap-2 shrink-0 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] rounded-[var(--radius-md)]"
          aria-label="Report.Farm home"
        >
          <BrandMark size={28} />
          <span className="hidden sm:flex flex-col leading-none">
            <span className="text-[12px] font-semibold tracking-[var(--tracking-tight)] text-[var(--fg)]">
              Report.Farm
            </span>
            <span className="text-[9px] tracking-[var(--tracking-widest)] uppercase text-[var(--fg-muted)]">
              Mission Control
            </span>
          </span>
        </a>

        <div className="hidden sm:block h-6 w-px bg-[var(--border)]" />

        <FittedLinks links={links} active={activeKey} />
      </div>

      {/* ---- RIGHT — surface toggle · tenant switcher · user chip --------- */}
      <div className="flex items-center gap-2 shrink-0">
        <SurfaceModeToggle compact />
        {/* Sprint A5.1 — district switcher renders only when the user carries
            an org claim (parent-org tenant); standalone tenants are unaffected. */}
        <DistrictSwitcher />
        {((user?.roles ?? []).includes('platform:admin') || accounts.length > 1) && <TenantSwitcher />}
        {/* Staff only, and only while the demo switch is on (docs/core/demo-portfolio.md). */}
        {(user?.roles ?? []).includes('platform:admin') && <DemoPlanMenu />}
        {user && (
          <div className="flex items-center gap-2">
            <div className="hidden sm:flex flex-col items-end leading-tight">
              <span className="text-[12px] font-medium text-[var(--fg)]">
                {user.display_name ?? user.email}
              </span>
              <span className="text-[11px] text-[var(--fg-muted)]">{accountName}</span>
            </div>
            {/* Only a letter, and not read out; on a phone the room goes to the links. */}
            <div
              aria-hidden="true"
              className={cn(
                'hidden sm:flex size-9 rounded-[var(--radius-full)]',
                'bg-[var(--accent)] text-[var(--fg-on-accent)]',
                'items-center justify-center text-[13px] font-semibold',
                'border border-[var(--border)] shadow-[var(--shadow-soft)]',
              )}
            >
              {user.email.charAt(0).toUpperCase()}
            </div>
            <button
              type="button"
              onClick={() => void signOut()}
              aria-label="Sign out"
              title="Sign out"
              className={cn(
                'inline-flex items-center justify-center size-9 rounded-[var(--radius-full)]',
                'border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)]',
                'hover:bg-[var(--surface-sunken)] hover:text-[var(--red)]',
                'transition-colors duration-[var(--duration-fast)]',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]',
              )}
            >
              <LogOut className="size-4" />
            </button>
          </div>
        )}
      </div>
    </nav>
  );
}
