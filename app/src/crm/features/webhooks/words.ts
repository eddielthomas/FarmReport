// The words the webhooks page uses for what the server says. Server: api/v1/farm/features/webhooks/.
import { ApiError } from '@crm/lib/api';

/** Why an address could not be added or changed, said to the owner. */
const REFUSED: Record<string, string> = {
  invalid_body: 'Type the full address, starting with https://.',
  invalid_address: 'That is not an address we can use. Type it in full, such as https://hooks.example.com/report-farm, with no spaces and nothing after a #.',
  https_only: 'The address must start with https://. We never send your data over plain http.',
  port_443_only: 'Take the port number out of the address. We only send to the standard https port (443).',
  name_not_number: 'Use a name such as hooks.example.com, not a number such as 203.0.113.5.',
  no_sign_in_in_address: 'Take the user name and password out of the address. Every message is signed instead, so your system can tell it came from us.',
  name_not_found: 'We could not find that name on the internet. Check the spelling, or ask whoever runs that system.',
  address_refused: 'That name leads to a private or reserved network address. We only send to addresses on the public internet.',
  too_many_addresses: 'You already have as many addresses as an account can have. Remove one to add another.',
  our_own_address: 'That address belongs to Report.Farm itself. Use the address of your own system.',
  body_too_large: 'That address is too long. Use one of at most 500 characters.',
  already_added: 'That address is already on your list.',
  webhooks_not_ready: 'Addresses cannot be added yet: Report.Farm has not finished setting this up. Nothing was saved. Please ask us.',
  too_many_messages: 'Too many messages were sent from your account in the last minute. Wait a minute and try again.',
  own_account_only: "Only the account's own owners can change where its data goes. Report.Farm staff can look but not change.",
  account_owner_required: 'Only an owner of this account can do this.',
  on_must_be_true_or_false: 'That change could not be made. Reload the page and try again.',
  not_found: 'That address is no longer on the list. Reload the page.',
};
export const refused = (e: unknown, fallback: string) =>
  (e instanceof ApiError && Object.hasOwn(REFUSED, e.message) ? REFUSED[e.message] : fallback);

/** Why one try failed. `status` is what the address answered, if it answered. */
const FAILED: Record<string, string> = {
  timeout: 'No answer within 8 seconds',
  connection_failed: 'Could not connect',
  certificate: 'Its https certificate could not be trusted',
  redirect: 'It answered with a redirect, which we do not follow',
  name_not_found: 'The name could not be found',
  address_refused: 'The name led to a private or reserved network address',
  message_too_large: 'The message was too large to send',
  secret_unreadable: 'Not sent: a problem on our side, not yours. Please tell us',
  our_own_address: 'The address belongs to Report.Farm itself',
  expired: 'Not sent: it waited more than two days',
  interrupted: 'Cut off by a restart on our side',
};
export function failure(error: string | null, status: number | null) {
  if (error && /^http_\d{3}$/.test(error)) return `Your system answered ${status ?? error.slice(5)}`;
  if (error && Object.hasOwn(FAILED, error)) return FAILED[error];
  return error ? 'Failed' : null;
}

export const EVENT_WORDS: Record<string, string> = {
  'alert.created.v1': 'New alert',
  'alert.updated.v1': 'Alert changed',
  'report.created.v1': 'New report',
  'webhook.test.v1': 'Test message',
};
export const eventWords = (type: string) => (Object.hasOwn(EVENT_WORDS, type) ? EVENT_WORDS[type] : type);

/** "Dec 18, 2:04 PM" in the reader's own time. */
export function when(iso: string | null) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
