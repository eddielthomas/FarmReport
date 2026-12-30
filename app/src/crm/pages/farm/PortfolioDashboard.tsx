// =============================================================================
// PortfolioDashboard — Report.Farm buyer supply-chain command surface (Screen A).
// -----------------------------------------------------------------------------
// The primary operations surface for a buyer monitoring a portfolio of supplier
// farms. Wired to the live /api/v1/farm/* API:
//   • KPI row        ← /farm/portfolio/rollup, and /farm/attention for the farms
//                      at each attention level (features/attention). Yield and
//                      revenue at risk stay "coming soon": we cannot calculate them.
//   • Supplier table ← /farm/portfolio/suppliers
//   • Alerts         ← /farm/alerts (AlertList)
//   • Farms panel    ← /farm/farms   (crops, size in acres)
// Nothing calculates a risk score or revenue at risk yet. The risk legend, the
// risk and revenue columns and the risk pills appear only once a score exists
// (farm-words.ts, docs/core/farm-wording.md); we never fabricate a signal.
// =============================================================================

import { useQuery } from '@tanstack/react-query';
import {
  Building2, TrendingDown, DollarSign, MapPinned,
  Radio, Layers, ExternalLink, Sprout, Plus, Boxes,
} from 'lucide-react';
import { ApiError, apiGet } from '@crm/lib/api';
import { farmsLoadError } from '@crm/lib/farm-access';
import { useAuthStore, useHasRole } from '@crm/lib/auth-store';
import { useTenantStore } from '@crm/lib/tenant-store';
import { AlertList } from '@crm/components/farm/AlertList';
import { HomePanels } from '@crm/components/farm/Panel';
import { PublicReferenceBanners, PublicReferenceTag } from '@crm/components/farm/PublicReferenceBanner';
import { AttentionKpi } from '@crm/features/attention/AttentionKpi';
import { KpiCard } from '@crm/components/ui/kpi-card';
import { RiskPill, RiskLegend } from '@crm/components/farm/RiskPill';
import { sizeText, revenueShown, revenueOrNull, riskShown, drawableBand, notCalculatedText } from '@crm/components/farm/farm-words';
import { useCapability } from '@crm/lib/catalogue';
import { useFeatures, useMaySee } from '@crm/features/registry';
import {
  scoreToBand, num,
  type BuyerRollup, type SupplierRollup, type FarmProfile,
} from '@crm/lib/farm-types';

const usd = (v: number) =>
  v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(1)}M`
  : v >= 1_000 ? `$${(v / 1_000).toFixed(0)}K`
  : `$${v.toFixed(0)}`;

function SectionHead({ icon, title, right }: { icon: React.ReactNode; title: string; right?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between mb-3">
      <div className="flex items-center gap-2 text-[13px] font-semibold tracking-[var(--tracking-wide)] uppercase text-[var(--fg-muted)]">
        <span className="text-[var(--accent)]">{icon}</span>{title}
      </div>
      {right}
    </div>
  );
}

function Panel({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-card)] p-5 ${className}`}>
      {children}
    </div>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] bg-[var(--surface-sunken)]/40 px-4 py-6 text-center text-[13px] text-[var(--fg-muted)]">
      {children}
    </div>
  );
}

export function PortfolioDashboard() {
  // Someone who sees one supplier's farms is not shown the buyer's totals: their part would
  // read as the whole. The server refuses them (whole_account_only); not asked, not retried.
  const tenantId = useTenantStore((s) => s.currentTenantId);
  const limited = useAuthStore((s) => !!s.user?.supplier_id && s.user.tenant_id === tenantId);
  const rollup = useQuery({ queryKey: ['farm', 'rollup'], enabled: !limited, queryFn: () => apiGet<BuyerRollup>('/farm/portfolio/rollup'),
    retry: (n, e) => !(e instanceof ApiError && e.message === 'whole_account_only') && n < 1 });
  const suppliers = useQuery({ queryKey: ['farm', 'suppliers'], queryFn: () => apiGet<SupplierRollup[]>('/farm/portfolio/suppliers') });
  const farms = useQuery({ queryKey: ['farm', 'farms'], queryFn: () => apiGet<FarmProfile[]>('/farm/farms') });
  // Only operator roles can register a farm (farm:onboard); hide the CTA from
  // watch-only roles so they aren't led into a form whose final step 403s.
  const canOnboard = useHasRole('farm:onboard');
  // The farm map is linked only for customers who can use it.
  const farmMap = useCapability('twin-layers').usable;
  // The suppliers page (features/supplier-admin), linked only for those it is shown to.
  const { views } = useFeatures();
  const maySee = useMaySee();
  const supplierPage = views.find((v) => v.view === 'supplier-admin');
  const manageSuppliers = !!supplierPage && maySee(supplierPage);

  const r = rollup.data;
  const partOnly = limited || (rollup.error instanceof ApiError && rollup.error.message === 'whole_account_only');
  const wholeOnly = 'Shown to people who see every supplier';
  // No figure until the rollup has answered: a 0 would be a number we do not have.
  const known = (v: Parameters<typeof num>[0]) => (r ? num(v) : '—');
  const supplierCount = known(r?.supplier_count);
  const farmCount = known(r?.farm_count);
  const regionCount = known(r?.region_count);
  const revAtRisk = revenueOrNull(r?.revenue_at_risk_usd);
  // Until some score exists there is nothing to explain or to show per row.
  const showRisk = riskShown([...(suppliers.data ?? []).map((s) => s.max_risk_score), ...(farms.data ?? []).map((f) => f.latest_risk_score)])
    || (farms.data ?? []).some((f) => drawableBand(f.latest_risk_band) != null);
  const showRevenue = revenueShown((suppliers.data ?? []).map((s) => s.revenue_at_risk_usd));
  // The rollup failed for a reason other than "whole account only": say so, not a bare dash.
  const rollupFailed = rollup.isError && !partOnly;
  const rollupNote = 'Couldn\'t load these totals. Reload the page to try again.';

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[1500px] px-5 sm:px-8 py-6 space-y-6">

        {/* Header */}
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-[11px] uppercase tracking-[var(--tracking-widest)] text-[var(--fg-subtle)]">
              Supply-Chain Intelligence
            </div>
            <h1 className="text-[26px] sm:text-[30px] font-semibold tracking-[var(--tracking-tight)] font-[var(--font-display)]">
              {partOnly ? 'Your farms' : r ? (r.buyer_name ? `${r.buyer_name} — Portfolio` : 'Portfolio') : 'Portfolio'}
            </h1>
          </div>
          <div className="flex items-center gap-4">
            {showRisk && <RiskLegend />}
            {farmMap && (
              <a
                href="/studio.html"
                className="inline-flex items-center gap-1.5 rounded-[var(--radius-full)] border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] px-3.5 py-2 text-[13px] font-semibold hover:border-[var(--accent)] hover:text-[var(--accent)] transition-all duration-[var(--duration-fast)]"
              >
                <Boxes className="size-4" /> Farm map
              </a>
            )}
            {canOnboard && (
              <a
                href="/operations.html?view=onboard"
                className="inline-flex items-center gap-1.5 rounded-[var(--radius-full)] bg-[var(--accent)] text-[var(--fg-on-accent)] px-3.5 py-2 text-[13px] font-semibold shadow-[var(--shadow-accent)] hover:brightness-110 transition-all duration-[var(--duration-fast)]"
              >
                <Plus className="size-4" /> Add a farm
              </a>
            )}
          </div>
        </header>

        {/* Public reference farms (sales demonstration) say what they are: docs/core/demo-portfolio.md. */}
        <PublicReferenceBanners items={farms.data} />

        {/* KPI row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <KpiCard
            icon={<Building2 className="size-4" />} label="Suppliers"
            value={partOnly ? '—' : supplierCount} tint="accent"
            {...(partOnly ? { footnote: wholeOnly } : rollupFailed ? { footnote: rollupNote } : {
              primary: { label: 'Sourcing regions', value: regionCount },
              // Counted from farms that have a supplier; the Farms panel below counts every farm.
              secondary: { label: 'Farms with a supplier', value: farmCount },
            })}
          />
          {/* How many farms are at each attention level today: counts, not a score. */}
          <AttentionKpi />
          <KpiCard
            icon={<TrendingDown className="size-4" />} label="Yield at Risk"
            value="—" tint="orange" footnote="Coming soon"
          />
          <KpiCard
            icon={<DollarSign className="size-4" />} label="Revenue at Risk"
            value={revAtRisk !== null ? usd(revAtRisk) : '—'} tint="red"
            footnote={partOnly ? wholeOnly : revAtRisk !== null ? 'Total across your suppliers' : 'Coming soon'}
          />
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          {/* Suppliers under monitoring */}
          <Panel className="xl:col-span-2">
            <SectionHead icon={<Layers className="size-4" />} title="Suppliers" right={manageSuppliers ? (
              <a href="/operations.html?view=supplier-admin" className="text-[13px] font-medium text-[var(--accent)] hover:underline">Add or rename suppliers</a>
            ) : undefined} />
            {suppliers.isLoading ? (
              <EmptyNote>Loading suppliers…</EmptyNote>
            ) : suppliers.isError ? (
              <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load your suppliers. Reload the page to try again.</p>
            ) : (suppliers.data?.length ?? 0) === 0 ? (
              <EmptyNote>No suppliers yet. Add your suppliers and their farms to see them here.</EmptyNote>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="text-[11px] uppercase tracking-[var(--tracking-wide)] text-[var(--fg-subtle)] text-left">
                      <th className="font-medium py-2 pr-3">Supplier</th>
                      <th className="font-medium py-2 pr-3">Region</th>
                      <th className="font-medium py-2 pr-3">Farms</th>
                      {showRisk && <th className="font-medium py-2 pr-3">Risk</th>}
                      {showRevenue && <th className="font-medium py-2 pr-3 text-right">Revenue at risk</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {suppliers.data!.map((s) => {
                      const band = scoreToBand(s.max_risk_score);
                      const rev = revenueOrNull(s.revenue_at_risk_usd);
                      return (
                        <tr key={s.supplier_id} className="border-t border-[var(--border)] hover:bg-[var(--surface-sunken)]/50 transition-colors duration-[var(--duration-fast)]">
                          <td className="py-2.5 pr-3 font-medium text-[var(--fg)]">{s.supplier_name}</td>
                          <td className="py-2.5 pr-3 text-[var(--fg-muted)]">{s.region_name ?? '—'}</td>
                          <td className="py-2.5 pr-3 tabular-nums text-[var(--fg-muted)]">{num(s.farm_count)}</td>
                          {showRisk && <td className="py-2.5 pr-3"><RiskPill band={band} score={s.max_risk_score != null ? num(s.max_risk_score) : null} size="sm" /></td>}
                          {showRevenue && <td className="py-2.5 pr-3 tabular-nums text-right text-[var(--fg)]">{rev !== null ? usd(rev) : 'Not known'}</td>}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel>
            <SectionHead icon={<Radio className="size-4" />} title="Alerts" />
            <AlertList />
          </Panel>
        </div>

        {/* Farms panel */}
        <Panel>
          <SectionHead
            icon={<MapPinned className="size-4" />} title="Farms"
            right={<span className="text-[11px] text-[var(--fg-subtle)]">{farms.data ? `${farms.data.length} farm${farms.data.length === 1 ? '' : 's'}` : ''}</span>}
          />
          {farms.isLoading ? (
            <EmptyNote>Loading farms…</EmptyNote>
          ) : farms.isError ? (
            <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">{farmsLoadError(farms.error)}</p>
          ) : (farms.data?.length ?? 0) === 0 ? (
            <EmptyNote>No farms yet.{canOnboard ? ' Use Add a farm to draw or import its boundary.' : ' An owner or manager can add one.'}</EmptyNote>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {farms.data!.map((f) => (
                <a key={f.id} href={`/operations.html?farm=${f.id}`} className="block rounded-[var(--radius-lg)] border border-[var(--border)] p-4 hover:border-[var(--accent)] hover:shadow-[var(--shadow-accent)] transition-all duration-[var(--duration-normal)] ease-[var(--easing-spring)]">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold text-[14px] flex items-center gap-1.5"><Sprout className="size-4 text-[var(--risk-healthy)]" />{f.name}</div>
                      <div className="text-[11px] text-[var(--fg-muted)] mt-0.5">{f.supplier_name ?? 'Direct'}</div>
                      <PublicReferenceTag reference={f.public_reference} />
                    </div>
                    {showRisk && <RiskPill band={f.latest_risk_band ?? scoreToBand(f.latest_risk_score)} score={f.latest_risk_score != null ? num(f.latest_risk_score) : null} size="sm" />}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {f.crops.map((c) => (
                      <span key={c} className="rounded-[var(--radius-full)] bg-[var(--surface-sunken)] px-2 py-0.5 text-[11px] text-[var(--fg-muted)] capitalize">{c}</span>
                    ))}
                  </div>
                  <div className="mt-3 flex items-center justify-between text-[11px] text-[var(--fg-subtle)]">
                    <span className="tabular-nums">{sizeText(f.total_area_ha)}</span>
                    <span className="inline-flex items-center gap-1 text-[var(--accent)]">Open <ExternalLink className="size-3" /></span>
                  </div>
                </a>
              ))}
            </div>
          )}
        </Panel>

        <HomePanels />

        <p className="text-center text-[11px] text-[var(--fg-subtle)] pb-4">
          {/* Only what is still true: once a risk score or revenue figure exists, it is not "not calculated". */}
          {notCalculatedText(showRisk, showRevenue)} Crop health is on each farm's page.
        </p>
      </div>
    </div>
  );
}
