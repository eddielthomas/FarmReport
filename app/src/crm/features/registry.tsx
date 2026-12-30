/// <reference types="vite/client" />
// =============================================================================
// features/registry.tsx: where features add their screens.
// -----------------------------------------------------------------------------
// A feature is a folder here, src/crm/features/<name>/, whose index.tsx default-exports
// a FeatureUi: panels on a farm's page, panels on the start page, pages of its own, and
// layouts for its reports. Nothing else in the app is edited to add one.
// The contract and an example: docs/14_BUILDING_FEATURES.md.
//
// A feature that fails to load, or a panel that throws, is left out. The page stays up.
// The server decides what a customer may use; hiding a panel here is only tidiness.
// =============================================================================

import * as React from 'react';
import type { LucideIcon } from 'lucide-react';
import { useAuthStore } from '@crm/lib/auth-store';
import { useCatalogue } from '@crm/lib/catalogue';
import { useTenantStore } from '@crm/lib/tenant-store';

export type FarmTab = 'overview' | 'crop' | 'weather' | 'water' | 'land' | 'reports';

interface Gated {
  /** Catalogue id, e.g. 'action-cards'. Shown only to customers who can use it. */
  capability: string;
  /** Also show while the capability is paused: what people already have stays readable. */
  reading?: boolean;
}
/** Who in the account it is for. Hiding is only tidiness: the server refuses the rest. */
interface Audience {
  /** Any of these roles. 'farm:onboard' for managers and owners, 'account:owner' for owners,
   *  'platform:admin' for staff pages. Staff always pass. */
  roles?: string[];
  /** For people who see every supplier. Hidden from someone limited to one supplier's farms,
   *  because what it shows or changes covers the whole account (docs/core/suppliers.md). */
  wholeAccount?: boolean;
}
export interface FarmPanel extends Gated, Audience {
  id: string; tab: FarmTab; order: number; title: string; icon: LucideIcon;
  /** Take the full width instead of half. */
  wide?: boolean;
  Panel: React.ComponentType<{ farmId: string }>;
}
export interface HomePanel extends Gated, Audience { id: string; order: number; title: string; icon: LucideIcon; Panel: React.ComponentType }
export interface PageView extends Audience {
  /** /operations.html?view=<view> */
  view: string;
  capability?: string; reading?: boolean;
  View: React.ComponentType;
  /** A link in the top bar. `When`, if given, is drawn around the link: it renders its
   *  children to show the link, or nothing to hide it (for a link that depends on the
   *  person's own data, such as whether they have anything to download). Ask the server
   *  once at most per page load (react-query, a long staleTime), and never per render.
   *  Hiding is only tidiness: the server still decides. */
  nav?: { label: string; icon: LucideIcon; order: number; When?: React.ComponentType<{ children: React.ReactNode }> };
}
export interface StoredReport {
  id?: string; farm_id?: string | null; title: string; period_start: string; period_end: string; created_at: string;
  sections: { version: 2; kind: string } & Record<string, unknown>;
}
export interface ReportKind extends Gated {
  /** The same kind as in the feature's server module. */
  kind: string; label: string;
  /** One line under the label: what the reader gets. */
  about: string;
  scope: 'farm' | 'account';
  /** The whole document below the page's own buttons. It is also what a shared link shows. */
  Report: React.ComponentType<{ r: StoredReport }>;
  /** Replaces the usual "period and button" when making one needs more, such as an outline. */
  Make?: React.ComponentType<{ farmId?: string; onMade: (reportId: string) => void }>;
}
export interface FeatureUi { name: string; farmPanels?: FarmPanel[]; homePanels?: HomePanel[]; views?: PageView[]; reports?: ReportKind[] }

// --- loading --------------------------------------------------------------------
const loaders = import.meta.glob<{ default: FeatureUi }>('./*/index.tsx');
let loaded: FeatureUi[] | null = null;
const waiting = new Set<() => void>();

void Promise.all(Object.entries(loaders).map(async ([path, load]) => {
  const name = path.split('/')[1];
  try {
    const ui = (await load()).default;
    if (ui?.name !== name) throw new Error(`its name must be "${name}"`);
    return ui;
  } catch (e) {
    console.error(`[features] ${name} was left out:`, e);
    return null;
  }
})).then((all) => {
  loaded = all.filter((f): f is FeatureUi => !!f).sort((a, b) => a.name.localeCompare(b.name));
  waiting.forEach((tell) => tell());
});

const subscribe = (tell: () => void) => { waiting.add(tell); return () => { waiting.delete(tell); }; };

/** Every feature's screens. `ready` is false for a moment after the page opens. */
export function useFeatures() {
  const features = React.useSyncExternalStore(subscribe, () => loaded);
  return React.useMemo(() => {
    const all = features ?? [];
    return {
      ready: features !== null,
      farmPanels: all.flatMap((f) => f.farmPanels ?? []).sort((a, b) => a.order - b.order),
      homePanels: all.flatMap((f) => f.homePanels ?? []).sort((a, b) => a.order - b.order),
      views: all.flatMap((f) => f.views ?? []),
      reports: all.flatMap((f) => f.reports ?? []),
    };
  }, [features]);
}

// --- pure: the rule itself (tests/unit/join-screens.test.mjs loads this part) ---
export interface Showable { capability?: string; reading?: boolean; roles?: string[]; wholeAccount?: boolean }
export interface Viewer {
  roles: readonly string[];
  /** Limited to one supplier's farms in the account being looked at. */
  limited: boolean;
  /** This customer's status for the thing's capability; undefined until the catalogue answers. */
  status?: string;
}
/** Whether this person may see a panel or page. Unknown means no. */
export function maySeeFor(x: Showable, who: Viewer): boolean {
  const staff = who.roles.includes('platform:admin');
  if (x.roles && !staff && !x.roles.some((r) => who.roles.includes(r))) return false;
  if (x.wholeAccount && who.limited && !staff) return false;
  if (!x.capability) return true;
  return who.status === 'available' || (!!x.reading && who.status === 'paused');
}
// --- end pure ---

const NO_ROLES: string[] = [];

/** Tells whether this customer and this person may see something. */
export function useMaySee() {
  const catalogue = useCatalogue();
  const roles = useAuthStore((s) => s.user?.roles) ?? NO_ROLES;
  // Someone limited to one supplier, in their own account (staff looking at another customer are not).
  // Until the account is known (just after sign-in) they count as limited: hiding is the safe side.
  const tenantId = useTenantStore((s) => s.currentTenantId);
  const limited = useAuthStore((s) => !!s.user?.supplier_id && (!tenantId || s.user.tenant_id === tenantId));
  return React.useCallback((x: Showable) => maySeeFor(x, {
    roles, limited, status: x.capability ? catalogue.data?.find((c) => c.id === x.capability)?.status : undefined,
  }), [catalogue.data, roles, limited]);
}

/** Keeps one broken panel from taking the page down. */
export class Guard extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { console.error('[features] a panel failed:', e); }
  render() {
    return this.state.failed
      ? <p role="alert" className="py-6 text-center text-[13px] text-[var(--fg-muted)]">This part could not be shown. Reload the page to try again.</p>
      : this.props.children;
  }
}
