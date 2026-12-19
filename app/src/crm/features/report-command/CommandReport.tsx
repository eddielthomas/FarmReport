// "Operations command center": the morning view as it stood when the report was made.
// The same page for the customer, for paper, and for someone who opened a shared link.
// The stored report holds farm names only, never ids. Signed in to the account, each
// name links to the farm of that name when exactly one has it; on a shared link it does not.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import { useAuthStore } from '@crm/lib/auth-store';
import { ReportDoc, ReportSection } from '@crm/components/farm/ReportDoc';
import type { StoredReport } from '../registry';
import { at, CountBoxes, NOT_CHECKED, partsOf, shown, zoneWords, type Command, type FarmLink } from './shared';

function useNameLinks(): FarmLink {
  const signedIn = useAuthStore((s) => !!s.user);
  const shared = typeof window !== 'undefined' && window.location.hash.startsWith('#share=');
  const farms = useQuery({
    queryKey: ['farm', 'farms'], enabled: signedIn && !shared, retry: false,
    queryFn: () => apiGet<{ id: string; name: string }[]>('/farm/farms'),
  });
  return React.useMemo(() => {
    const byName = new Map<string, string | null>();
    for (const f of farms.data ?? []) byName.set(f.name, byName.has(f.name) ? null : f.id);   // two of a name: no link
    return (l) => { const id = byName.get(l.farm); return id ? `/operations.html?farm=${encodeURIComponent(id)}` : null; };
  }, [farms.data]);
}

export function CommandReport({ r }: { r: StoredReport }) {
  const c = r.sections as unknown as Command;
  const link = useNameLinks();
  const parts = partsOf(c, link);
  return (
    <ReportDoc
      r={r} heading={c.account ?? 'Your account'} kind="Operations command center"
      facts={[`${c.farms.toLocaleString('en-US')} ${c.farms === 1 ? 'farm' : 'farms'}`, `as of ${at(c.as_of, c.tz)}`]}
      missing={c.missing} sources={c.sources}
    >
      <ReportSection title="This morning">
        <p>How your farms stood at {at(c.as_of, c.tz)}, when this report was made, with what needs action first. {zoneWords(c)} It is made from what we held at that moment, whatever period is shown above.</p>
        <div className="mt-3 break-inside-avoid"><CountBoxes counts={c.counts} atLeast={!!c.alerts_capped} /></div>
      </ReportSection>

      {parts.map((p) => (
        <ReportSection key={p.key} title={`${p.title} (${shown(p.count, !!c.alerts_capped && ['new', 'weather', 'open'].includes(p.key))})`}>
          {p.count === null ? <p>{NOT_CHECKED}</p>
            : p.count === 0 ? <p>Nothing.</p>
            : p.groups ? p.groups.map((g) => (
              <div key={g.title} className="mt-2 break-inside-avoid">
                <h3 className="text-[14px] font-semibold">{g.title} ({g.count.toLocaleString('en-US')})</h3>
                {g.lines.length ? <ul className="text-[13px]">{g.lines}</ul> : <p className="text-[13px]">Nothing.</p>}
              </div>))
            : <ul className="text-[13px]">{p.lines}</ul>}
        </ReportSection>
      ))}

      <ReportSection title="How this is put together">
        <ul className="list-disc space-y-1 pl-5 text-[13px]">{c.method.map((m) => <li key={m}>{m}</li>)}</ul>
      </ReportSection>
    </ReportDoc>
  );
}
