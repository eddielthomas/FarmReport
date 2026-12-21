// "Close this account", for owners. Asks for the account's name, says plainly what happens.
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { apiPost, ApiError } from '@crm/lib/api';
import { clearSession } from '@crm/lib/session';
import { Button } from '@crm/components/ui/button';
import { Input, Label } from '@crm/components/ui/input';

export function CloseAccount({ account }: { account: string }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const matches = typed.trim().replace(/\s+/g, ' ').toLowerCase() === account.trim().replace(/\s+/g, ' ').toLowerCase();
  const close = useMutation({
    mutationFn: () => apiPost<{ erase_on: string }>('/account/close', { confirm: typed }),
    onSuccess: () => { clearSession(); window.location.replace('/login.html?error=closed'); },
  });
  const problem = close.error instanceof ApiError && close.error.message === 'name_does_not_match'
    ? 'That is not the account\'s name.'
    : close.error instanceof ApiError && close.error.message === 'subscription_not_cancelled'
      ? 'We could not stop your subscription just now, so the account is still open. Try again in a few minutes.'
      : close.error ? 'The account was not closed. Try again.' : null;

  return (
    <section className="mt-10 rounded-[var(--radius-2xl)] border border-[var(--border)] p-5" aria-labelledby="close-h">
      <h2 id="close-h" className="text-[16px] font-semibold">Close this account</h2>
      <p className="mt-1 max-w-[62ch] text-[13px] text-[var(--fg-muted)]">
        Everyone in it is signed out straight away and nobody can sign in again. Its farms, readings, alerts and reports
        are kept for 30 days in case this is a mistake, then erased for good;
        copies in our backups are deleted within a further 35 days. Download anything you want to keep first.
        If you pay for a plan, it stops now and you are not charged again; time already paid for is not refunded.
      </p>
      {!open ? (
        <Button className="mt-4" variant="outline" onClick={() => setOpen(true)}>Close this account…</Button>
      ) : (
        <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); if (matches && !close.isPending) close.mutate(); }}>
          <div className="max-w-sm space-y-1">
            <Label htmlFor="close-name">Type <strong>{account}</strong> to confirm</Label>
            <Input id="close-name" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} aria-invalid={!!problem} />
          </div>
          {problem && <p role="alert" className="text-[13px] text-[var(--risk-high)]">{problem}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="destructive" disabled={!matches || close.isPending}>{close.isPending ? 'Closing…' : 'Close the account'}</Button>
            <Button type="button" variant="outline" onClick={() => { setOpen(false); setTyped(''); close.reset(); }}>Keep it</Button>
          </div>
        </form>
      )}
    </section>
  );
}
