// Regional trends, the farm's side: say yes to adding this farm, or stop. Off until an owner says yes.
// Server: api/v1/farm/features/regional-intel. Notes: docs/features/regional-intel.md.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiDel, apiGet, apiPost, ApiError } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { EmptyNote } from '@crm/components/farm/Panel';
import { Button } from '@crm/components/ui/button';
import { ShowAllZones, useListLimit } from '@crm/components/farm/ZoneListLimit';
import { STATE_WORDS, addLine, dayName, errorWords, ruleWords, who, type Add, type Share } from './words';

const muted = 'text-[12px] text-[var(--fg-muted)]';
const failed = 'text-[13px] text-[var(--risk-high)]';

export function SharePanel({ farmId }: { farmId: string }) {
  const url = `/farm/farms/${farmId}/regional-share`;
  const key = ['farm', 'regional-share', farmId];
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Share>(url), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const owner = useHasRole('account:owner');
  const { usable } = useCapability('regional-intel');
  const [said, setSaid] = React.useState('');
  const [confirming, setConfirming] = React.useState(false);
  const change = useMutation({
    mutationFn: async (job: { run: () => Promise<unknown>; said: string }) => { await job.run(); return job.said; },
    onMutate: () => setSaid(''),
    onSuccess: async (words) => { setConfirming(false); await qc.invalidateQueries({ queryKey: key }); setSaid(words); },
  });

  if (q.isPending) return <EmptyNote>Loading…</EmptyNote>;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>Regional trends are not available on this farm yet.</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className={failed}>Couldn't load regional trends for this farm. Reload the page to try again.</p>;
  const d = q.data;
  const t = d.agreement_text;
  const live = d.state !== 'not_given';
  const code = change.error instanceof ApiError ? change.error.message : '';

  return (
    <div className="space-y-3">
      <p className="text-[13px] font-medium">{STATE_WORDS[d.state]}</p>
      {d.live && <p className={muted}>Yes given by {who(d.live.given_by)}, {dayName(d.live.given_at)} (version {d.live.version}).</p>}
      {d.state === 'given' && !d.data_agreement && (
        <p className="text-[13px]">This farm has not given its data agreement, so only greenness from satellite pictures is added. Meter and probe numbers are not.</p>
      )}

      <section className="space-y-2 rounded-[var(--radius-lg)] border border-[var(--border)] p-3">
        <h3 className="text-[13px] font-semibold">{t.title}</h3>
        {t.draft && <p className="text-[12px] font-medium">Draft wording: not approved yet.</p>}
        {t.paragraphs.map((p, i) => <p key={i} className="max-w-[75ch] text-[13px]">{p}</p>)}
        <p className={muted}>Version {t.version}.</p>
      </section>

      {owner && (
        <div className="space-y-2">
          {d.state !== 'given' && usable && (
            <Button size="sm" disabled={change.isPending} onClick={() => change.mutate({ run: () => apiPost(url, { version: t.version }), said: 'Saved. This farm will be added from now on.' })}>
              Yes, add this farm
            </Button>
          )}
          {live && !confirming && <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => setConfirming(true)}>Stop adding this farm</Button>}
          {live && confirming && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px]">Stop? This farm's numbers are removed straight away and it is left out of every result from now on.</span>
              <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => change.mutate({ run: () => apiDel(url), said: 'Stopped. This farm\'s numbers are removed.' })}>Yes, stop</Button>
              <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => setConfirming(false)}>Keep adding it</Button>
            </div>
          )}
        </div>
      )}
      {!owner && <p className={muted}>Only an owner of the account can say yes or stop.</p>}
      {change.isPending && <p role="status" className={muted}>Saving…</p>}
      {said && !change.isPending && !change.isError && <p role="status" className="text-[12px] font-medium">{said}</p>}
      {change.isError && <p role="alert" className={failed}>{errorWords(code)}</p>}

      <section className="space-y-1">
        <h3 className="text-[13px] font-semibold">What this farm adds</h3>
        {d.adds.length === 0
          ? <p className={muted}>{d.state === 'given' ? 'Nothing yet. Numbers appear after the next update, once a zone has its crop and growth stage set and a clear reading since you said yes.' : 'Nothing.'}</p>
          : <Adds adds={d.adds} />}
        <p className={muted}>{ruleWords(d.rule)} Only your own account sees this farm's numbers.</p>
      </section>

      {d.history.length > 0 && (
        <details className="text-[12px]">
          <summary className="cursor-pointer text-[var(--fg-muted)]">Earlier changes</summary>
          <ul className="mt-1 space-y-0.5">
            {d.history.map((h, i) => (
              <li key={i}>
                Version {h.version}: yes from {who(h.given_by)}, {dayName(h.given_at)}
                {h.revoked_at ? `; stopped by ${who(h.revoked_by)}, ${dayName(h.revoked_at)}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// The first 10 (newest first, as the server sends them), the rest behind one button.
function Adds({ adds }: { adds: Add[] }) {
  const top = useListLimit(adds);
  return (
    <>
      <ul id={top.listId} className="space-y-0.5 text-[13px] tabular-nums">
        {top.shown.map((a) => <li key={`${a.month}|${a.crop}|${a.stage}|${a.metric}`}>{addLine(a)}</li>)}
      </ul>
      <ShowAllZones limit={top} noun="numbers" order="newest first" />
    </>
  );
}
