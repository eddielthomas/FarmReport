// Notification drafts: what Report.Farm would tell you about your open alerts, held here
// for review. Nothing is ever sent from this panel. The server builds and words every
// draft (api/v1/farm/features/review-drafts); this only shows it and records decisions.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MailQuestion } from 'lucide-react';
import { ApiError, apiGet, apiPost } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import type { FeatureUi } from '../registry';

type Status = 'draft' | 'accepted' | 'dismissed';
type Origin = 'observed' | 'public_reference' | 'simulated';
interface Draft {
  id: string; zone_id: string | null; zone_name: string | null; rule: string; day: string; severity: string | null;
  title: string; body: string; origin: Origin; status: Status; decided_at: string | null;
}
interface Page { drafts: Draft[]; more: boolean; sent: false; rehearsal: { staleDays: number; cooldownDays: number; note: string } }

// Words for every state, so nothing depends on colour.
const STATUS: Record<Status, string> = {
  draft: 'Waiting for your review',
  accepted: 'Accepted. Not sent: nothing is sent from here.',
  dismissed: 'Dismissed',
};
const ORIGIN: Record<Origin, string | null> = {
  observed: null,
  public_reference: 'Example from public research data. Not your farm.',
  simulated: 'Simulated example. Not your farm.',
};
const REFUSED: Record<string, string> = {
  already_decided: 'Someone already decided this draft. Reload to see it.',
  feature_not_available: 'This is paused, so nothing can be changed.',
  invalid_status: 'That choice was not understood. Try again.',
};
const refused = (e: unknown) => (e instanceof ApiError && Object.hasOwn(REFUSED, e.message) ? REFUSED[e.message] : null);
const day = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', timeZone: 'UTC', ...(ymd.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }),
});

function ReviewDraftsPanel({ farmId }: { farmId: string }) {
  const key = React.useMemo(() => ['farm', 'review-drafts', farmId], [farmId]);
  const qc = useQueryClient();
  const usable = useCapability('review-drafts').usable;
  const canAct = useHasRole('alert:manage') && usable;
  const [said, setSaid] = React.useState('');
  const [problem, setProblem] = React.useState('');
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/review-drafts`) });
  const changed = (words: string) => { setProblem(''); setSaid(words); return qc.invalidateQueries({ queryKey: key }); };
  const failed = (e: unknown) => { setSaid(''); setProblem(refused(e) ?? "Couldn't save that. Try again in a moment."); };

  const check = useMutation({
    mutationFn: () => apiPost<{ added: number }>(`/farm/farms/${farmId}/review-drafts/refresh`),
    onSuccess: (r) => changed(r.added === 0 ? 'No new drafts. Nothing was sent.' : `${r.added} new ${r.added === 1 ? 'draft' : 'drafts'} to review. Nothing was sent.`),
    onError: failed,
  });

  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the notification drafts. Reload the page to try again.</p>;
  const { drafts, more, rehearsal } = q.data;

  return (
    <div className="space-y-4">
      <p className="rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-sunken)] p-3 text-[13px] leading-relaxed text-[var(--fg)]">
        <strong>Nothing is sent from here.</strong> These are the messages Report.Farm would send about your open alerts, kept for you to read first.
      </p>
      {drafts.length === 0 ? (
        <EmptyNote>
          {canAct ? 'No drafts yet. When this farm has an open alert, a draft appears here. You can also check now.'
            : usable ? 'No drafts yet. When this farm has an open alert, a draft appears here.'
            : 'There are no drafts here.'}
        </EmptyNote>
      ) : (
        <ul>{drafts.map((d) => <Row key={d.id} d={d} farmId={farmId} canAct={canAct} changed={changed} failed={failed} />)}</ul>
      )}
      {more && <p className="text-[12px] text-[var(--fg-muted)]">These are the 100 newest drafts. Older ones are kept but not shown.</p>}
      <p role="status" className={said ? 'text-[13px] text-[var(--fg)]' : 'sr-only'}>{said}</p>
      {problem && <p role="alert" className="text-[13px] text-[var(--risk-high)]">{problem}</p>}
      {!usable && <p className="text-[12px] text-[var(--fg-muted)]">This is paused. The drafts stay readable, and no decisions can be made.</p>}
      {canAct && (
        <Button type="button" variant="outline" disabled={check.isPending} onClick={() => check.mutate()}>
          {check.isPending ? 'Checking…' : 'Check for new drafts'}
        </Button>
      )}
      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">{rehearsal.note}</p>
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(drafts.map((d) => d.origin))} />
    </div>
  );
}

function Row({ d, farmId, canAct, changed, failed }: {
  d: Draft; farmId: string; canAct: boolean; changed: (words: string) => Promise<void>; failed: (e: unknown) => void;
}) {
  const where = d.zone_name ?? 'Whole farm';
  const decide = useMutation({
    mutationFn: (status: 'accepted' | 'dismissed') => apiPost<Draft>(`/farm/farms/${farmId}/review-drafts/${d.id}`, { status }),
    onSuccess: (r) => changed(r.status === 'accepted'
      ? `Accepted the draft for ${where}. Nothing was sent.`
      : `Dismissed the draft for ${where}.`),
    onError: failed,
  });
  const label = ORIGIN[d.origin];
  return (
    <li className="break-inside-avoid border-b border-[var(--border)] py-3 first:pt-0 last:border-b-0 last:pb-0">
      <p className="text-[12px] text-[var(--fg-muted)]">
        <span className="tabular-nums">{day(d.day)}</span> · {where}
      </p>
      <p className="mt-0.5 text-[14px] font-medium text-[var(--fg)] [overflow-wrap:anywhere]">{d.title}</p>
      <p className="mt-1 text-[13px] leading-relaxed text-[var(--fg)] [overflow-wrap:anywhere]">{d.body}</p>
      {label && <p className="mt-1 text-[12px] font-medium text-[var(--fg-muted)]">{label}</p>}
      <p className="mt-1 text-[12px] text-[var(--fg-muted)]">{STATUS[d.status]}</p>
      {canAct && d.status === 'draft' && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" disabled={decide.isPending} onClick={() => decide.mutate('accepted')}>Accept draft</Button>
          <Button type="button" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate('dismissed')}>Dismiss draft</Button>
        </div>
      )}
    </li>
  );
}

const ui: FeatureUi = {
  name: 'review-drafts',
  farmPanels: [{
    id: 'review-drafts', tab: 'overview', order: 900, title: 'Notification drafts', icon: MailQuestion,
    capability: 'review-drafts', reading: true, Panel: ReviewDraftsPanel,
  }],
};
export default ui;
