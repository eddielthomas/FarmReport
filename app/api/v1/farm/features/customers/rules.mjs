// =============================================================================
// customers/rules.mjs: what the staff page accepts, and what may be done to an account.
// -----------------------------------------------------------------------------
// Pure: no database, no network. feature.mjs does what these decide.
// =============================================================================

// Statuses in which an account's people can sign in (middleware/session.mjs).
export const LIVE = ['active', 'trial'];

export const SLUG_MIN = 3;
export const SLUG_MAX = 40;
export const NAME_MAX = 120;
export const REASON_MIN = 3;
export const REASON_MAX = 300;
// A set-up email that went out this recently is not sent again: it may still be on its
// way, and repeats would flood the owner's inbox. A starting point, not a studied one.
export const RESEND_GAP_MINUTES = 5;

// Short names we keep for ourselves: they would collide with our own addresses if a
// short name ever becomes part of a web address. A starting list, not a studied one.
export const RESERVED = ['admin', 'api', 'app', 'auth', 'billing', 'help', 'login', 'mail', 'platform',
  'report-farm', 'reportfarm', 'staff', 'status', 'support', 'www'];

const SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
// The server reads anything of this shape as an account's id, never as its short name.
const ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PLAN_KEY = /^[a-z][a-z0-9_-]{0,31}$/;
// The same test as the sign-up page (auth-signup.mjs): no markup or quote characters,
// and a domain made of proper labels. The address goes to Keycloak and into emails.
const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
// A name that starts like a spreadsheet formula would run as one if it is ever exported.
const FORMULA_START = /^[=+\-@]/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const isPlain = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
// One line of text: outer spaces gone, runs of spaces and line breaks made one space.
const tidy = (v) => v.replace(/\s+/g, ' ').trim();

// → null when the short name can be used, or why not.
export function checkSlug(slug) {
  if (typeof slug !== 'string' || slug === '') return 'slug_required';
  if (slug.length < SLUG_MIN || slug.length > SLUG_MAX || !SLUG.test(slug) || ID_SHAPE.test(slug)) return 'slug_format';
  if (RESERVED.includes(slug)) return 'slug_reserved';
  return null;
}

// Takes only the named fields, and only text. → { value } or { error }
function fields(body, names) {
  if (!isPlain(body)) return { error: 'invalid_body' };
  for (const k of Object.keys(body)) if (!names.includes(k)) return { error: 'unknown_field' };
  const value = {};
  for (const k of names) {
    if (!Object.hasOwn(body, k)) { value[k] = ''; continue; }
    if (typeof body[k] !== 'string') return { error: 'invalid_body' };
    value[k] = tidy(body[k]);
  }
  return { value };
}

// The form for a new account.
// → { value: { name, slug, plan, ownerName, ownerEmail } } or { error: 'reason_in_snake_case' }
export function checkNewAccount(body) {
  const { value: f, error } = fields(body, ['name', 'slug', 'plan', 'owner_name', 'owner_email']);
  if (error) return { error };
  if (Object.values(f).some((v) => CONTROL.test(v))) return { error: 'invalid_body' };

  if (f.name.length < 2) return { error: 'name_required' };
  if (f.name.length > NAME_MAX) return { error: 'name_too_long' };
  if (FORMULA_START.test(f.name)) return { error: 'name_format' };

  const slug = f.slug.toLowerCase();
  const badSlug = checkSlug(slug);
  if (badSlug) return { error: badSlug };

  if (!f.plan) return { error: 'plan_required' };
  if (!PLAN_KEY.test(f.plan)) return { error: 'unknown_plan' };

  if (!f.owner_name) return { error: 'owner_name_required' };
  if (f.owner_name.length > NAME_MAX) return { error: 'owner_name_too_long' };
  if (FORMULA_START.test(f.owner_name)) return { error: 'owner_name_format' };

  const ownerEmail = f.owner_email.toLowerCase();
  if (!EMAIL.test(ownerEmail) || ownerEmail.length > 254) return { error: 'invalid_email' };

  return { value: { name: f.name, slug, plan: f.plan, ownerName: f.owner_name, ownerEmail } };
}

// The suspend form: why (it goes into the record, so it must say something), and, when
// Report.Farm staff belong to the account, that staff said yes to signing them out too.
// → { value: { reason, confirmStaff } } or { error }
export function checkSuspend(body) {
  if (!isPlain(body)) return { error: 'invalid_body' };
  const { confirm_staff: confirm, ...rest } = body;
  if (Object.hasOwn(body, 'confirm_staff') && typeof confirm !== 'boolean') return { error: 'invalid_body' };
  const { value: f, error } = fields(rest, ['reason']);
  if (error) return { error };
  if (CONTROL.test(f.reason)) return { error: 'invalid_body' };
  if (f.reason.length < REASON_MIN) return { error: 'reason_required' };
  if (f.reason.length > REASON_MAX) return { error: 'reason_too_long' };
  return { value: { reason: f.reason, confirmStaff: confirm === true } };
}
// → { value: reason } or { error }
export function checkReason(body) {
  const { value, error } = checkSuspend(body);
  return error ? { error } : { value: value.reason };
}

// May this be done to an account in this status? → null, or why not.
// `mine`: it is the account the staff member is signed in to or working in. Suspending
// that one would end their own session, and with it the only way to undo it.
// `staff`: how many Report.Farm staff belong to it. Suspending it locks them out of it
// too, so it needs `staffConfirmed`: staff must say yes to that on purpose.
export function refusal(action, status, mine = false, staff = 0, staffConfirmed = false) {
  if (action === 'suspend') {
    if (mine) return 'your_own_account';
    if (status === 'suspended') return 'already_suspended';
    if (!LIVE.includes(status)) return 'cannot_suspend';
    return staff > 0 && !staffConfirmed ? 'holds_staff' : null;
  }
  if (action === 'reactivate') return status === 'suspended' ? null : 'not_suspended';
  throw new Error(`unknown action ${action}`);
}

// What became of the owner's set-up email, as scripts/grant-access.mjs words it:
// someone who already has a password needs none.
export const setupOutcome = ({ hasPassword, emailed }) => (hasPassword ? 'not_needed' : emailed ? 'sent' : 'not_sent');

// Was the set-up email sent too recently to send again? `minutesAgo` is null when it
// never went out, and then it may always be sent.
export const sentRecently = (state, minutesAgo) =>
  state === 'sent' && typeof minutesAgo === 'number' && minutesAgo >= 0 && minutesAgo < RESEND_GAP_MINUTES;

// Why a closed account was closed: 'lapsed' (the lifecycle worker closed it after its paid
// plan lapsed) or 'owner'. The close records it twice (iam/close-account.mjs closeIn):
// erase_grace_days 0 is only ever set for a lapse (since 672), and the account.close audit
// event carries reason 'lapsed' (`close_reason`; older closes too). Neither: its owner.
export const closeReason = (r) => (r.erase_grace_days === 0 || r.close_reason === 'lapsed' ? 'lapsed' : 'owner');
export const CLOSED_WORDS = { owner: 'Closed by its owner', lapsed: 'Closed: its paid plan lapsed' };

// One row of the list, as the page gets it. `mine` is the staff member's own accounts.
// Anything we do not know is null, never a made-up value.
export function shape(r, mine = []) {
  const yours = mine.includes(r.id);
  // The set-up email matters only until the first owner has signed in.
  const waiting = r.owner_email && !r.owner_signed_in && (r.email_state === 'sent' || r.email_state === 'not_sent');
  const why = r.closed_at ? closeReason(r) : null;
  return {
    id: r.id, name: r.name, slug: r.slug, status: r.status, created_at: r.created_at ?? null,
    plan: r.plan_key ? { key: r.plan_key, name: r.plan_name, draft: r.plan_status === 'draft' } : null,
    people: r.people ?? null, farms: r.farms ?? null, last_sign_in: r.last_sign_in ?? null,
    suspended: r.status === 'suspended' ? { at: r.suspended_at ?? r.closed_at ?? null, reason: r.suspended_reason ?? (why ? CLOSED_WORDS[why] : null) } : null,
    // Closed: erased erase_grace_days later unless reactivated (iam/close-account.mjs): 30
    // for an owner's close, 0 for one closed after its plan lapsed; 30 when not recorded.
    closed: r.closed_at ? { at: r.closed_at, reason: why,
      erase_on: new Date(new Date(r.closed_at).getTime() + (Number.isInteger(r.erase_grace_days) ? r.erase_grace_days : 30) * 86400_000).toISOString() } : null,
    setup: waiting ? { state: r.email_state, name: r.owner_name, email: r.owner_email, at: r.email_at ?? null } : null,
    yours, staff: r.staff ?? 0,
    // Offered when it may be done; the page asks the extra question when staff are in it.
    can_suspend: refusal('suspend', r.status, yours, r.staff ?? 0, true) === null,
    can_reactivate: refusal('reactivate', r.status, yours) === null,
  };
}

// The open live connections (chat/socket.mjs, which keeps the account on socket.data)
// that belong to an account, so suspending it can close them at once. Pure.
export const liveOf = (sockets, accountId) =>
  (Array.isArray(sockets) ? sockets : []).filter((s) => accountId && s?.data?.tenant?.id === accountId);
