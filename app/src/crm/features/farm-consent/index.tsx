// Data agreement: one per farm, for using the farm's own records (RF2).
// Server: api/v1/farm/features/farm-consent. Notes: docs/features/farm-consent.md.
import * as React from 'react';
import { FileCheck } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiDel, apiGet, apiPost, ApiError } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { EmptyNote } from '@crm/components/farm/Panel';
import { Button } from '@crm/components/ui/button';
import type { FeatureUi } from '../registry';

interface Change { version: string; given_at: string; given_by: string | null; revoked_at: string | null; revoked_by: string | null }
interface Consent {
  state: 'given' | 'outdated' | 'not_given';
  current_version: string;
  live: { version: string; given_at: string; given_by: string | null } | null;
  history: Change[];
  agreement_text: { version: string; draft: boolean; title: string; paragraphs: string[] };
}

const muted = 'text-[12px] text-[var(--fg-muted)]';
const failed = 'text-[13px] text-[var(--risk-high)]';
const day = (iso: string) => {
  const d = new Date(iso);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', thisYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
};
const who = (name: string | null) => name ?? 'someone no longer in this account';

const STATE_WORDS: Record<Consent['state'], string> = {
  given: 'Agreed. Report.Farm may use this farm\'s own records as described below.',
  outdated: 'Agreed to an older version of the words. Views that use this farm\'s own records need the owner to agree to the new words.',
  not_given: 'Not agreed. Views that use this farm\'s own records, such as meter and probe readings, stay empty until an owner agrees.',
};

function ConsentPanel({ farmId }: { farmId: string }) {
  const url = `/farm/farms/${farmId}/consent`;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['farm', 'consent', farmId], queryFn: () => apiGet<Consent>(url), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const owner = useHasRole('account:owner');
  const { usable } = useCapability('farm-consent');
  const [said, setSaid] = React.useState('');
  const [confirming, setConfirming] = React.useState(false);
  const change = useMutation({
    mutationFn: async (job: { run: () => Promise<unknown>; said: string }) => { await job.run(); return job.said; },
    onMutate: () => setSaid(''),
    onSuccess: async (words) => { setConfirming(false); await qc.invalidateQueries({ queryKey: ['farm', 'consent', farmId] }); setSaid(words); },
  });

  if (q.isPending) return <EmptyNote>Loading…</EmptyNote>;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>The data agreement is not available on this farm yet.</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className={failed}>Couldn't load the data agreement. Reload the page to try again.</p>;
  const d = q.data;
  const t = d.agreement_text;
  const live = d.state !== 'not_given';
  const code = change.error instanceof ApiError ? change.error.message : '';
  const error = code === 'not_the_current_version' ? 'The words changed while this page was open. Reload the page, read them again, then agree.'
    : code === 'owner_must_agree' ? 'Only an owner of the account can agree, signed in as themselves.'
    : "That didn't save. Reload the page and try again.";

  return (
    <div className="space-y-3">
      <p className="text-[13px] font-medium">{STATE_WORDS[d.state]}</p>
      {d.live && <p className={muted}>Agreed by {who(d.live.given_by)}, {day(d.live.given_at)} (version {d.live.version}).</p>}

      <section className="space-y-2 rounded-[var(--radius-lg)] border border-[var(--border)] p-3">
        <h3 className="text-[13px] font-semibold">{t.title}</h3>
        {t.draft && <p className="text-[12px] font-medium">Draft wording: not final yet.</p>}
        {t.paragraphs.map((p, i) => <p key={i} className="max-w-[75ch] text-[13px]">{p}</p>)}
        <p className={muted}>Version {t.version}.</p>
      </section>

      {owner && (
        <div className="space-y-2">
          {d.state !== 'given' && usable && (
            <Button size="sm" disabled={change.isPending} onClick={() => change.mutate({ run: () => apiPost(url, { version: t.version }), said: 'Thank you. Your agreement is saved.' })}>
              I agree, for this farm
            </Button>
          )}
          {live && !confirming && <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => setConfirming(true)}>Withdraw the agreement</Button>}
          {live && confirming && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px]">Withdraw it? Views that use this farm's own records will stop showing them.</span>
              <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => change.mutate({ run: () => apiDel(url), said: 'The agreement is withdrawn.' })}>Yes, withdraw it</Button>
              <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => setConfirming(false)}>Keep it</Button>
            </div>
          )}
        </div>
      )}
      {!owner && <p className={muted}>Only an owner of the account can agree or withdraw.</p>}
      {change.isPending && <p role="status" className={muted}>Saving…</p>}
      {said && !change.isPending && !change.isError && <p role="status" className="text-[12px] font-medium">{said}</p>}
      {change.isError && <p role="alert" className={failed}>{error}</p>}

      {d.history.length > 0 && (
        <details className="text-[12px]">
          <summary className="cursor-pointer text-[var(--fg-muted)]">Earlier changes</summary>
          <ul className="mt-1 space-y-0.5">
            {d.history.map((h, i) => (
              <li key={i}>
                Version {h.version}: agreed by {who(h.given_by)}, {day(h.given_at)}
                {h.revoked_at ? `; withdrawn by ${who(h.revoked_by)}, ${day(h.revoked_at)}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const ui: FeatureUi = {
  name: 'farm-consent',
  farmPanels: [{
    id: 'farm-consent', tab: 'overview', order: 900, title: 'Data agreement', icon: FileCheck,
    capability: 'farm-consent', reading: true, wide: true, Panel: ConsentPanel,
  }],
};
export default ui;
