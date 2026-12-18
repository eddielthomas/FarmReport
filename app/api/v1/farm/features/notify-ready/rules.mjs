// =============================================================================
// notify-ready/rules.mjs: what the "it's ready" email says, and the order in which
// a person is marked and emailed.
// -----------------------------------------------------------------------------
// No database, no clock, no settings: feature.mjs hands those in. Who is due is decided
// there by the database's own platform.access(), the one answer to "may this customer
// use it".
// =============================================================================

// Where the email's button goes: the Features page, which lists everything the account
// can use with its limits and price. The server does not know which screen a capability
// lives on, so this is the one address that is right for every one of them.
export const featuresLink = (base) => `${String(base ?? '').replace(/\/+$/, '')}/operations.html?view=features`;

// Something in testing is on for chosen accounts, and sometimes for chosen farms only.
const TESTING = 'It is still being tested. Your account is one of the first to have it, and it may be on for only some of your farms.';

// Said of the account, not the reader: access is decided per account, and a viewer may
// only be able to look at something a manager can set up.
const ON_ONE = 'It is now on in your account.';
const ON_MANY = 'They are now on in your account.';

const words = (x) => (typeof x === 'string' ? x.trim() : '');

// items: [{ name, summary, testing }], as they were in the catalogue when the email was
// queued. Anything else on an item (its id) is never shown.
// → what renderEmail() takes, or null when nothing in the list can be named.
export function readyEmail(items, base) {
  const ready = (Array.isArray(items) ? items : [])
    .map((i) => ({ name: words(i?.name), summary: words(i?.summary), testing: i?.testing === true }))
    .filter((i) => i.name);
  if (!ready.length) return null;
  const one = ready.length === 1 ? ready[0] : null;
  const title = one ? `${one.name} is ready${one.testing ? ' for you to try' : ''}` : `${ready.length} things you asked about are ready`;
  // A missing summary is left out. Nothing is written in its place.
  const about = (i) => [...(i.summary ? [{ kind: 'paragraph', text: i.summary }] : []), ...(i.testing ? [{ kind: 'paragraph', text: TESTING }] : [])];
  return {
    subject: title,
    preheader: one ? (one.summary || ON_ONE) : ready.map((i) => i.name).join(', '),
    eyebrow: 'You asked us to tell you',
    title,
    blocks: [
      ...(one ? about(one) : ready.flatMap((i) => [{ kind: 'heading', text: i.name }, ...about(i)])),
      { kind: 'paragraph', text: one
        ? `${ON_ONE} You will find it on your Features page, with everything else in your account.`
        : `${ON_MANY} You will find them on your Features page, with everything else in your account.` },
    ],
    cta: { label: 'Open your Features page', href: featuresLink(base) },
    footerNote: 'You get this once, because you pressed "Tell me when it\'s ready".',
  };
}

// --- telling one person ---------------------------------------------------------
// The mark and the email cannot be saved together (feature.mjs says why), so the order
// is what keeps an email from going out twice:
//   1. mark    → the ids this call marked. Another worker's are not returned.
//   2. queue   → how many emails were queued, for the marked ones only
//   3. unmark  when nothing was queued, so nobody is recorded as told who was not
// person: { tenant_id, user_id, items: [{ id, … }] }
// → 1 when an email was queued, else 0. What queue() threw is thrown on, after unmarking.
export async function tellOne(person, { mark, queue, unmark }) {
  const marked = new Set(await mark(person, person.items.map((i) => i.id)));
  const mine = person.items.filter((i) => marked.has(i.id));
  if (!mine.length) return 0;
  let queued = 0; let failure = null;
  try { queued = await queue(person, mine); } catch (e) { failure = e; }
  if (queued) return 1;
  await unmark(person, mine.map((i) => i.id));
  if (failure) throw failure;
  return 0;
}

// One person failing must not stop the others. → how many people were emailed
export async function tellAll(people, steps, warn = () => {}) {
  let told = 0;
  for (const person of people) {
    try { told += await tellOne(person, steps); } catch (e) { warn(e); }
  }
  return told;
}
