// Small data credits, one look everywhere: muted 11px text under what they credit, readable
// in both themes. The words and when they apply are in credit-words.ts (pure, unit tested).
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import type { FarmProfile } from '@crm/lib/farm-types';
import { copernicusNotice, OSM_COPYRIGHT_URL, OSM_CREDIT, researchCredit } from './credit-words';

const link = 'underline underline-offset-2 hover:text-[var(--fg)]';

export function CreditNote({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <p data-credit="" className={`text-[11px] leading-relaxed text-[var(--fg-muted)] ${className}`}>{children}</p>;
}

/** "Contains modified Copernicus Sentinel data [years]", the years taken from the readings shown. */
export function CopernicusCredit({ dates, className }: { dates: ReadonlyArray<string | Date | null | undefined>; className?: string }) {
  const notice = copernicusNotice(dates);
  return notice ? <CreditNote className={className}>{notice}</CreditNote> : null;
}

export function OpenStreetMapCredit({ className }: { className?: string }) {
  return (
    <CreditNote className={className}>
      Outline from <a className={link} href={OSM_COPYRIGHT_URL} target="_blank" rel="noreferrer">{OSM_CREDIT}</a>.
    </CreditNote>
  );
}

/**
 * The research data credit (Gallipoli, CC BY 4.0) on screens that show it: the citation stored
 * on the farm, the licence link and the changes made. Draws nothing on any other farm, and
 * nothing while `shown` is false. Reads the farm the farm page has already loaded.
 */
export function ResearchDataCredit({ farmId, shown }: { farmId: string; shown: boolean }) {
  const farm = useQuery({ queryKey: ['farm', 'profile', farmId], queryFn: () => apiGet<FarmProfile>(`/farm/farms/${farmId}`), enabled: shown && !!farmId });
  const credit = researchCredit((farm.data as { custom_context?: unknown } | undefined)?.custom_context, shown);
  if (!credit) return null;
  return (
    <div data-credit="research" className="space-y-1 border-t border-[var(--border)] pt-2 text-[11px] leading-relaxed text-[var(--fg-muted)]">
      <p><span className="font-medium text-[var(--fg)]">Data credit.</span> {credit.citation}</p>
      <p>
        Licence: <a className={link} href={credit.licenceUrl} target="_blank" rel="noreferrer">{credit.licence}</a>.
        {' '}Changes made: {credit.changes}
        {credit.orcid && <> {credit.orcid.name}: ORCID <a className={link} href={credit.orcid.url} target="_blank" rel="noreferrer">{credit.orcid.id}</a>.</>}
      </p>
    </div>
  );
}
