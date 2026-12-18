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

export type FarmTab = 'overview' | 'crop' | 'weather' | 'water' | 'land' | 'reports';

interface Gated {
  /** Catalogue id, e.g. 'action-cards'. Shown only to customers who can use it. */
  capability: string;
  /** Also show while the capability is paused: what people already have stays readable. */
  reading?: boolean;
}
export interface FarmPanel extends Gated {
  id: string; tab: FarmTab; order: number; title: string; icon: LucideIcon;
  /** Take the full width instead of half. */
  wide?: boolean;
  Panel: React.ComponentType<{ farmId: string }>;
}
export interface HomePanel extends Gated { id: string; order: number; title: string; icon: LucideIcon; Panel: React.ComponentType }
export interface PageView {
  /** /operations.html?view=<view> */
  view: string;
  capability?: string; reading?: boolean;
  /** Any of these roles. 'account:owner' for owners, 'platform:admin' for staff pages. */
  roles?: string[];
  View: React.ComponentType;
  /** A link in the top bar. */
  nav?: { label: string; icon: LucideIcon; order: number };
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

/** Tells whether this customer and this person may see something. */
export function useMaySee() {
  const catalogue = useCatalogue();
  const roles = useAuthStore((s) => s.user?.roles) ?? [];
  return React.useCallback((x: { capability?: string; reading?: boolean; roles?: string[] }) => {
    if (x.roles && !roles.includes('platform:admin') && !x.roles.some((r) => roles.includes(r))) return false;
    if (!x.capability) return true;
    const status = catalogue.data?.find((c) => c.id === x.capability)?.status;
    return status === 'available' || (!!x.reading && status === 'paused');
  }, [catalogue.data, roles]);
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
