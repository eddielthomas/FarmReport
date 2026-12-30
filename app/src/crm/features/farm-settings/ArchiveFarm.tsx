// "Archive this farm" in Farm details, and the owners' list of archived farms with Restore.
// Deleting a farm archives it (693_core__farm-archive.sql): it is hidden everywhere and
// nothing runs for it; its reports and credits are kept; an owner can restore it.
// docs/features/farm-settings.md
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiDel, apiGet, apiPost } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';

function archiveRefusal(e: unknown): string {
  if (!(e instanceof ApiError)) return "The farm wasn't archived. Check your connection and try again.";
  if (e.status === 404) return 'This farm is no longer here. It may already have been archived. Reload the page.';
  if (e.status === 402 || e.status === 403) return "Your account doesn't allow you to archive this farm. Ask an owner of the account.";
  return "The farm wasn't archived. Try again in a minute; if it keeps failing, reload the page.";
}

export function ArchiveFarm({ farmId, name }: { farmId: string; name: string }) {
  const [asking, setAsking] = React.useState(false);
  const archive = useMutation({
    mutationFn: () => apiDel<{ id: string; archived: true }>(`/farm/farms/${farmId}`),
    onSuccess: () => window.location.assign('/operations.html'),
  });
  if (!asking) {
    return <Button size="sm" variant="ghost" onClick={() => { archive.reset(); setAsking(true); }}>Archive this farm</Button>;
  }
  return (
    <div role="group" aria-label="Archive this farm" className="space-y-2 rounded-[var(--radius-lg)] border border-[var(--border-strong)] p-3">
      <p className="max-w-[75ch] text-[13px]">
        Archive {name}? It disappears from your farm list, portfolio, alerts and reports, and nothing is scanned, scheduled or
        emailed for it. Reports already made and credits already used are kept. An owner of the account can restore it, with
        everything it had, from the start page.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={archive.isPending} onClick={() => archive.mutate()}>{archive.isPending ? 'Archiving…' : 'Archive the farm'}</Button>
        <Button size="sm" variant="ghost" disabled={archive.isPending} onClick={() => setAsking(false)}>Keep it</Button>
      </div>
      {archive.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{archiveRefusal(archive.error)}</p>}
    </div>
  );
}

interface Archived { id: string; name: string; supplier_name: string | null; archived_at: string; archived_by_name: string | null; reports: number }

function restoreRefusal(e: unknown): string {
  if (!(e instanceof ApiError)) return "The farm wasn't restored. Check your connection and try again.";
  if (e.message === 'plan_limit_reached') return "Your plan has no room for this farm. Archive another farm or choose a larger plan, then restore it.";
  if (e.status === 404) return 'This farm is no longer archived. Reload the page.';
  if (e.status === 403) return 'Only an owner of the account can restore a farm.';
  return "The farm wasn't restored. Try again in a minute; if it keeps failing, reload the page.";
}
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

// Home panel, for owners.
export function ArchivedFarms() {
  const owner = useHasRole('account:owner');
  const qc = useQueryClient();
  const key = ['farm', 'archived-farms'];
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Archived[]>('/farm/farms/archived'), enabled: owner });
  const [done, setDone] = React.useState<string | null>(null);
  const restore = useMutation({
    mutationFn: (f: Archived) => apiPost<{ id: string; name?: string }>(`/farm/farms/${f.id}/restore`),
    onSuccess: async (_r, f) => { setDone(`${f.name} is back, with everything it had.`); await qc.invalidateQueries({ queryKey: ['farm'] }); },
  });
  if (!owner) return <EmptyNote>An owner of your account can see and restore archived farms here.</EmptyNote>;
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load the archived farms. Reload the page to try again.</p>;
  return (
    <div className="space-y-3">
      {done && <p role="status" className="text-[12px] text-[var(--fg-muted)]">{done}</p>}
      {q.data.length === 0
        ? <EmptyNote>No archived farms. A farm someone deletes is kept here, so an owner can bring it back.</EmptyNote>
        : (
          <ul className="divide-y divide-[var(--border)]">
            {q.data.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0 text-[13px]">
                  <div className="break-words font-semibold">{f.name}</div>
                  <div className="text-[12px] text-[var(--fg-muted)]">
                    Archived {day(f.archived_at)}{f.archived_by_name ? ` by ${f.archived_by_name}` : ''}
                    {f.supplier_name ? `. Supplier: ${f.supplier_name}` : ''}. {f.reports === 1 ? '1 report kept' : `${f.reports} reports kept`}.
                  </div>
                </div>
                <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => { setDone(null); restore.mutate(f); }}>Restore</Button>
              </li>
            ))}
          </ul>
        )}
      {restore.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{restoreRefusal(restore.error)}</p>}
      <p className="text-[12px] text-[var(--fg-muted)]">An archived farm doesn't count toward your plan's limits. It is removed for good only if the account is closed.</p>
    </div>
  );
}
