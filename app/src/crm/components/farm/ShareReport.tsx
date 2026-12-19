// Links that let someone without an account read one report.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiDel, apiGet, apiPost } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';

interface Link { id: string; expires_at: string; views: number; last_viewed_at: string | null }
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

// note: anything else the reader of this kind of report should know before sharing it.
export function ShareReport({ reportId, note }: { reportId: string; note?: string }) {
  const qc = useQueryClient(); const key = ['report-share', reportId];
  const [days, setDays] = React.useState(30);
  const [copied, setCopied] = React.useState<'yes' | 'by hand' | null>(null);
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Link[]>(`/farm/reports/${reportId}/share`) });
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const make = useMutation({ mutationFn: () => apiPost<{ token: string }>(`/farm/reports/${reportId}/share`, { days }), onMutate: () => setCopied(null), onSuccess: refresh });
  const stop = useMutation({ mutationFn: (id: string) => apiDel(`/farm/reports/share/${id}`), onSettled: refresh });
  const url = make.data ? `${window.location.origin}/report.html#share=${make.data.token}` : null;
  return (
    <section className="rounded-[var(--radius-lg)] border border-[var(--border-strong)] bg-[var(--surface)] p-4 text-[13px]">
      <h2 className="text-[14px] font-semibold">Share this report</h2>
      <p className="mt-1 text-[var(--fg-muted)]">Anyone with the link can read this one report without signing in. Your notes are not in it.</p>
      {note && <p className="mt-1 text-[var(--fg-muted)]">{note}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label>Works for <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="h-9 rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2">
          <option value={7}>7 days</option><option value={30}>30 days</option><option value={90}>90 days</option></select></label>
        <Button disabled={make.isPending} onClick={() => make.mutate()}>{make.isPending ? 'Making…' : 'Make a link'}</Button>
      </div>
      {make.isError && <p role="alert" className="mt-2 text-[var(--risk-high)]">{(make.error as ApiError).message === 'report_too_old_to_share' ? 'This report was made before sharing existed. Make a new one to share it.' : "That didn't work. Try again."}</p>}
      {url && (
        <div className="mt-3">
          <label className="block">Copy this now. For safety we can't show it again.
            <input id="share-url" readOnly value={url} onFocus={(e) => e.target.select()} className="mt-1 block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[12px]" /></label>
          <div className="mt-2 flex items-center gap-2" aria-live="polite">
            <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(url).then(() => setCopied('yes'), () => { (document.getElementById('share-url') as HTMLInputElement | null)?.select(); setCopied('by hand'); })}>Copy link</Button>
            {copied === 'yes' && 'Copied.'}{copied === 'by hand' && 'Press Ctrl+C to copy the selected link.'}
          </div>
        </div>
      )}
      {!!q.data?.length && (
        <ul className="mt-4">{q.data.map((l) => (
          <li key={l.id} className="flex items-center justify-between gap-3 border-t border-[var(--border)] py-2">
            <span>Works until {day(l.expires_at)}. {l.views === 0 ? 'Not opened yet.' : `Opened ${l.views} ${l.views === 1 ? 'time' : 'times'}, last on ${day(l.last_viewed_at!)}.`}</span>
            <Button size="sm" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate(l.id)}>Stop link</Button>
          </li>))}</ul>
      )}
      {stop.isError && <p role="alert" className="text-[var(--risk-high)]">The link could not be stopped. Try again.</p>}
    </section>
  );
}
