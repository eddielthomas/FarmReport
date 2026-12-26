// The start-page panel: offers from other companies that fit one of this customer's
// farms, each with the reason. It appears only when something fits.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { apiGet, apiPost } from '@crm/lib/api';

interface Offer { id: string; name: string; summary: string; url: string; paid: boolean; why: string[] }

// The page draws a card and a title around every start-page panel. With nothing to
// show, that card is hidden too, and comes back if there is something later.
function useHideCard(hide: boolean) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const card = ref.current?.closest('section');
    if (!card) return undefined;
    card.hidden = hide;
    return () => { card.hidden = false; };
  }, [hide]);
  return ref;
}

const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'their website'; } };

export function ShelfPanel() {
  const q = useQuery({
    queryKey: ['farm', 'partner-shelf'], queryFn: () => apiGet<{ offers: Offer[] }>('/farm/partner-shelf'),
    staleTime: 10 * 60_000, retry: false,
  });
  // While loading, and when the list cannot be read, nothing is known to fit: show nothing.
  // The server stores https links only; anything else is not drawn as a link here either.
  const offers = (q.data?.offers ?? []).filter((o) => o.url.startsWith('https://'));
  const ref = useHideCard(offers.length === 0);

  // One count for each offer on each visit to this page, and nothing about who opened it.
  const counted = React.useRef(new Set<string>());
  const opened = (o: Offer) => {
    if (counted.current.has(o.id)) return;
    counted.current.add(o.id);
    apiPost(`/farm/partner-shelf/offers/${o.id}/click`).catch(() => { /* the link still opens */ });
  };

  return (
    <div ref={ref}>
      {offers.length > 0 && (
        <>
          <ul className="space-y-3">
            {offers.map((o) => (
              <li key={o.id} className="rounded-[var(--radius-lg)] border border-[var(--border)] p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <span className="min-w-0 break-words text-[14px] font-semibold text-[var(--fg)]">{o.name}</span>
                  {o.paid && <span className="shrink-0 rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-1.5 py-0.5 text-[12px] font-medium text-[var(--fg)]">Paid placement</span>}
                </div>
                <p className="mt-1 break-words text-[13px] text-[var(--fg)]">{o.summary}</p>
                <p className="mt-2 text-[12px] text-[var(--fg-muted)]"><span className="font-medium text-[var(--fg)]">Why you see this: </span>{o.why.join(' ')}</p>
                <a href={o.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
                  onClick={() => opened(o)} onAuxClick={(e) => { if (e.button === 1) opened(o); }}
                  className="mt-2 inline-flex max-w-full items-center gap-1 break-all text-[13px] font-medium text-[var(--fg)] underline underline-offset-2">
                  Go to {host(o.url)}<ExternalLink className="size-3.5 shrink-0" aria-hidden /><span className="sr-only"> (opens in a new tab)</span>
                </a>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[12px] text-[var(--fg-muted)]">
            These links go to other companies' websites. They were picked by simple rules from what is on your farm pages. Nobody has checked that a product suits your land.
            We tell these companies nothing about you or your farm. We only count how often each link is opened.
          </p>
        </>
      )}
    </div>
  );
}
