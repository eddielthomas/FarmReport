// What the Customers page says. The server decides; these only put its answers in words.

export interface Plan { key: string; name: string; audience?: string | null; draft: boolean }
export interface Account {
  id: string; name: string; slug: string; status: string; created_at: string | null;
  plan: { key: string; name: string; draft: boolean } | null;
  people: number | null; farms: number | null; last_sign_in: string | null;
  suspended: { at: string | null; reason: string | null } | null;
  closed?: { at: string; reason?: 'owner' | 'lapsed' | null; erase_on: string } | null;
  setup: { state: 'sent' | 'not_sent'; name: string | null; email: string; at: string | null } | null;
  yours: boolean; staff: number; can_suspend: boolean; can_reactivate: boolean;
}
export interface Listing { accounts: Account[]; more: boolean; plans: Plan[]; can_create: boolean }
export interface Opened {
  id: string; name: string; slug: string; plan: { key: string; name: string; draft: boolean };
  owner: { name: string; email: string }; setup: 'sent' | 'not_sent' | 'not_needed';
}

const REASONS: Record<string, string> = {
  invalid_body: 'Something in the form could not be read. Check each box and try again.',
  unknown_field: 'Something in the form could not be read. Reload the page and try again.',
  name_required: 'Give the company name.',
  name_too_long: 'The company name is too long: keep it under 120 letters.',
  name_format: 'Start the company name with a letter or a number.',
  owner_name_format: "Start the owner's name with a letter.",
  slug_required: 'Give a short name.',
  slug_format: 'The short name must be 3 to 40 lower-case letters, numbers and single hyphens, starting with a letter.',
  slug_reserved: 'That short name is kept for Report.Farm itself. Choose another.',
  slug_taken: 'That short name is already used by another account. Choose another.',
  plan_required: 'Choose a plan.',
  unknown_plan: 'That plan is not on offer. Reload the page to see the plans there are.',
  owner_name_required: "Give the owner's name.",
  owner_name_too_long: "The owner's name is too long: keep it under 120 letters.",
  invalid_email: "The owner's email address does not look right.",
  sign_in_not_configured: 'Sign-in is not set up on this server, so nobody could get in. Nothing was made.',
  sign_in_service_unavailable: 'The sign-in service did not answer. Try again in a minute.',
  email_not_sent: 'The sign-in service could not send the email. Try again in a minute.',
  already_set_up: 'The owner has already chosen a password, so no email is needed.',
  nothing_to_send: 'This account was not opened on this page, so there is no set-up email to send.',
  account_not_active: 'The account is suspended. Reactivate it before sending the email.',
  sent_recently: 'The set-up email went out less than five minutes ago. Give it a few minutes to arrive before sending it again.',
  holds_staff: 'Report.Farm staff belong to this account and would be locked out of it too. Open Suspend again and tick the box to go ahead.',
  reason_required: 'Say why, in a few words. It is kept with the account.',
  reason_too_long: 'Keep the reason under 300 letters.',
  your_own_account: 'You cannot suspend the account you are signed in to or working in.',
  already_suspended: 'This account is already suspended. The list has been brought up to date.',
  cannot_suspend: 'This account cannot be suspended in its present state.',
  not_suspended: 'This account is not suspended. The list has been brought up to date.',
  operator_required: 'Only Report.Farm staff can do this.',
  not_found: 'That account no longer exists. The list has been brought up to date.',
};
export const reasonText = (code: string | undefined) =>
  (code && Object.hasOwn(REASONS, code) ? REASONS[code] : 'That did not work. Try again; if it keeps failing, the server log says why.');

const STATUS: Record<string, string> = {
  active: 'Active', trial: 'Trial', suspended: 'Suspended', read_only: 'Read only', provisioning: 'Being set up',
};
/** Refusals that mean the list was out of date: once it reloads, the row they came from may change. */
export const STALE = ['already_suspended', 'not_suspended', 'not_found', 'holds_staff', 'cannot_suspend'];

export const statusText = (s: string) => (Object.hasOwn(STATUS, s) ? STATUS[s] : s);

/** "Dec 18", with the year when it is not this year. null → null, so the page says it is missing. */
export function day(iso: string | null | undefined, now = new Date()): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/** A first guess at the short name from the company name. Staff can change it. */
export const suggestSlug = (name: string) =>
  name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 40).replace(/-+$/, '');

/** The same shape the server checks (rules.mjs), so the form can say so before sending. */
export const slugLooksRight = (s: string) => s.length >= 3 && s.length <= 40 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(s);
