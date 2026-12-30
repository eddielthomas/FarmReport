// One line above the farm screens about the account's payment state: days left in the
// trial, a trial that ended, a payment that failed, or a plan that ended and the day the
// account closes. Owners get the link to billing; others are told who can act.
// Nothing shows while it loads, if it cannot be loaded, or when all is well: the pages work
// without it, and the server still refuses what the account may not do, in words.
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';

type State = 'trial' | 'trial_ended' | 'active' | 'past_due' | 'lapsed' | 'closed';
interface AccountStatus {
  state: State; read_only: boolean; trial_ends_at: string | null; closes_at: string | null; days_left: number | null;
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

// → [status word, sentence, what an owner's link says] or null when there is nothing to say.
export function bannerWords(s: AccountStatus): [string, string, string] | null {
  if (s.state === 'trial' && s.trial_ends_at && s.days_left != null) {
    return ['Free trial', `${days(s.days_left)} left, until ${day(s.trial_ends_at)}.`, 'Choose a plan'];
  }
  if (s.state === 'trial_ended') {
    return ['Read-only', 'Your free trial has ended. You can still see, share and export everything, but nothing new is made until you choose a plan.', 'Choose a plan'];
  }
  if (s.state === 'past_due') {
    return ['Payment failed', "Your last payment didn't go through. Everything keeps working while we try again.", 'Update your card'];
  }
  if (s.state === 'lapsed' && s.closes_at) {
    return ['Read-only', `Your plan has ended. You can still see, share and export everything. The account will be closed and its data erased on ${day(s.closes_at)} unless you choose a plan.`, 'Choose a plan'];
  }
  return null;
}

export function AccountBanner() {
  const q = useQuery({ queryKey: ['account', 'status'], queryFn: () => apiGet<AccountStatus>('/account/status'), staleTime: 5 * 60_000, retry: false });
  const owner = useHasRole('account:owner');
  const words = q.data ? bannerWords(q.data) : null;
  if (!words) return null;
  const [label, line, action] = words;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--border)] bg-[var(--surface-sunken)] px-4 py-2 text-[13px] text-[var(--fg)]">
      <span className="shrink-0 rounded-full border border-[var(--border-strong)] px-2 py-0.5 text-[12px] font-medium">{label}</span>
      <span className="min-w-0">{line}</span>
      {owner
        ? <a href="/operations.html?view=billing" className="font-medium text-[var(--accent)] underline">{action}</a>
        : <span className="text-[var(--fg-muted)]">An account owner can change this.</span>}
    </div>
  );
}
