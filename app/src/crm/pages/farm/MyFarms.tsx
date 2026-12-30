// The start page for customers whose plan has no supplier portfolio: their own farms.
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import { farmsLoadError } from '@crm/lib/farm-access';
import { useHasRole } from '@crm/lib/auth-store';
import { AlertList, useAlertFeatures } from '@crm/components/farm/AlertList';
import { HomePanels } from '@crm/components/farm/Panel';
import { RiskPill } from '@crm/components/farm/RiskPill';
import { Button } from '@crm/components/ui/button';
import { PublicReferenceBanners, PublicReferenceTag } from '@crm/components/farm/PublicReferenceBanner';
import type { FarmProfile } from '@crm/lib/farm-types';

const ACRES_PER_HA = 2.47105;

export function MyFarms() {
  const q = useQuery({ queryKey: ['farm', 'farms'], queryFn: () => apiGet<FarmProfile[]>('/farm/farms') });
  const canAdd = useHasRole('farm:onboard');
  const alerts = useAlertFeatures().readable;
  const add = canAdd && <Button asChild><a href="/operations.html?view=onboard">Add a farm</a></Button>;
  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[960px] px-5 py-6 sm:px-8">
        <header className="flex items-center justify-between gap-4">
          <h1 className="font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">My farms</h1>
          {!!q.data?.length && add}
        </header>
        {q.isLoading && <p className="mt-8 text-[13px] text-[var(--fg-muted)]">Loading…</p>}
        {q.isError && <p role="alert" className="mt-8 text-[13px] text-[var(--risk-high)]">{farmsLoadError(q.error)}</p>}
        {q.data?.length === 0 && (
          <div className="mt-8 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-6">
            <p className="text-[15px] font-semibold">No farms yet</p>
            <p className="mb-4 mt-1 max-w-[65ch] text-[13px] text-[var(--fg-muted)]">
              {canAdd ? 'Add your first farm by drawing its boundary on the map.' : 'Ask an owner or manager of this account to add one.'}
            </p>
            {add}
          </div>
        )}
        {/* Public reference farms (sales demonstration) say what they are: docs/core/demo-portfolio.md. */}
        {!!q.data?.length && <div className="mt-6"><PublicReferenceBanners items={q.data} /></div>}
        {!!q.data?.length && (
          <ul className="mt-6 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] px-5">
            {q.data.map((f) => (
              <li key={f.id} className="border-t border-[var(--border)] first:border-t-0">
                <a href={`/operations.html?farm=${f.id}`} className="flex items-center justify-between gap-4 py-4 hover:text-[var(--accent)]">
                  <span className="min-w-0">
                    <span className="block truncate text-[14px] font-semibold">{f.name}</span>
                    <span className="block truncate text-[12px] tabular-nums text-[var(--fg-muted)]">
                      {[f.total_area_ha != null && `${Math.round(Number(f.total_area_ha) * ACRES_PER_HA).toLocaleString()} acres`, f.crops.join(', ')].filter(Boolean).join(' · ')}
                    </span>
                    <PublicReferenceTag reference={f.public_reference} />
                  </span>
                  {f.latest_risk_band && <RiskPill band={f.latest_risk_band} />}
                </a>
              </li>
            ))}
          </ul>
        )}
        {alerts && !!q.data?.length && (
          <section className="mt-8"><h2 className="mb-3 text-[18px] font-semibold">Alerts</h2><AlertList /></section>
        )}
        <div className="mt-8"><HomePanels /></div>
      </div>
    </div>
  );
}
