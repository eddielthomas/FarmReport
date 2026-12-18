// =============================================================================
// ops-health/rules.mjs: what counts as wrong, and what may be shown.
// -----------------------------------------------------------------------------
// Pure: no database and no clock of its own. feature.mjs reads the rows; these decide
// which numbers mean trouble, check what a list was asked for, and clean every row
// before it leaves the server.
//
// The limits are starting points. Each one follows how the platform's own code behaves
// (the file is named beside it), not experience of running it with customers.
// See docs/features/ops-health.md.
// =============================================================================

export const LIMITS = {
  scan_stuck_hours: 6,        // scans/engine.mjs calls a run abandoned after six hours
  forecast_old_hours: 12,     // weather/weather.mjs stops using a forecast after twelve
  land_stuck_minutes: 10,     // land/land.mjs lets another lookup take over after ten minutes
  email_wait_minutes: 20,     // email/drain.mjs: five tries take about fifteen minutes
  email_set_aside_days: 7,    // how long a message that was set aside stays on the page
  event_behind_minutes: 5,    // platform/events.mjs hands events over every five seconds
  report_late_hours: 1,       // past the schedule's own day, week or month
  hold_overdue_hours: 6,      // billing/credits.mjs gives a hold back after six hours
};

// Each check, the kinds of row behind its numbers, and the limit its query uses.
export const SECTIONS = {
  scans: { kinds: ['failed', 'skipped', 'stuck'], limit: 'scan_stuck_hours' },
  forecasts: { kinds: ['old', 'failed'], limit: 'forecast_old_hours' },
  land: { kinds: ['failed', 'stuck'], limit: 'land_stuck_minutes' },
  emails: { kinds: ['waiting', 'retrying', 'set_aside'], limit: 'email_set_aside_days' },
  events: { kinds: ['failing', 'behind'], limit: 'event_behind_minutes' },
  reports: { kinds: ['skipped', 'late', 'empty'], limit: 'report_late_hours' },
  credits: { kinds: ['overdue', 'open'], limit: 'hold_overdue_hours' },
};
export const SECTION_IDS = Object.keys(SECTIONS);

const SCAN_OUTCOMES = ['complete', 'failed', 'skipped', 'running'];
const LAND_PARTS = ['soil', 'crops', 'terrain'];
export const MAX_LIST = 200;
export const DEFAULT_LIST = 100;

// --- what is wrong ----------------------------------------------------------------
// → the numbers in a section that mean something is wrong, by key. Empty: nothing is.
// Not every number is trouble: a scan that failed last week and has run since is
// history, mail waiting for its first try is normal, and credits held for work that is
// still running are how it should be.
export function wrongIn(id, s, now = Date.now()) {
  const some = (...kinds) => kinds.filter((k) => (s?.counts?.[k] ?? 0) > 0);
  if (id === 'scans') return [...['failed', 'skipped'].filter((k) => (s?.outcomes?.[k]?.day ?? 0) > 0), ...some('stuck')];
  if (id === 'forecasts') return some('old', 'failed');
  if (id === 'land') return some('failed', 'stuck');
  if (id === 'emails') {
    const since = s?.oldest_waiting_at ? new Date(s.oldest_waiting_at).getTime() : NaN;
    return [...some('set_aside'), ...(now - since > LIMITS.email_wait_minutes * 60_000 ? ['oldest'] : [])];
  }
  if (id === 'events') return some('failing', 'behind');
  if (id === 'reports') return some('skipped', 'late');
  if (id === 'credits') return some('overdue');
  return [];
}

// → how many checks found something, and how many could not be run. The page may say
// "nothing wrong" only when both are zero: a check that did not run proves nothing.
export function overall(sections) {
  return {
    wrong: sections.filter((s) => !s.unavailable && s.wrong.length > 0).length,
    unchecked: sections.filter((s) => s.unavailable).length,
  };
}

// --- what a list was asked for ------------------------------------------------------
// ?kind=<one of the section's kinds>&limit=<1 to 200>. Anything else is refused.
// → { kind, kinds, limit } or { error }
export function listQuery(id, params) {
  if (!Object.hasOwn(SECTIONS, id)) return { error: 'unknown_section' };
  const { kinds } = SECTIONS[id];
  for (const key of params.keys()) if (key !== 'kind' && key !== 'limit') return { error: 'unknown_parameter' };
  if (params.getAll('kind').length > 1) return { error: 'invalid_kind' };
  if (params.getAll('limit').length > 1) return { error: 'invalid_limit' };
  const kind = params.get('kind');
  if (kind !== null && !kinds.includes(kind)) return { error: 'invalid_kind' };
  const asked = params.get('limit');
  if (asked !== null && !(/^[1-9]\d{0,2}$/.test(asked) && Number(asked) <= MAX_LIST)) return { error: 'invalid_limit' };
  return { kind, kinds: kind ? [kind] : kinds, limit: asked === null ? DEFAULT_LIST : Number(asked) };
}

// --- what may be shown --------------------------------------------------------------
// Error text is written by other programs and can carry anything: an address, a key, a
// signed link. Staff need the gist, not the secret.
export function scrub(text, max = 240) {
  if (text == null) return null;
  const s = String(text).replace(/\s+/g, ' ').trim()
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[hidden]@')                        // a name and password in an address
    .replace(/(\bhttps?:\/\/[^\s?#]+)[?#]\S*/gi, '$1?[hidden]')                              // whatever follows the ? of a link
    .replace(/(\bhttps?:\/\/(?:hooks\.slack\.com\/services|discord(?:app)?\.com\/api\/webhooks|[^\s/]+\/webhooks?)\/)[^\s?#]+/gi, '$1[hidden]')   // a webhook's secret is its path
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]+/gi, '$1 [hidden]')
    .replace(/\b([\w-]*(?:token|secret|passw(?:or)?d|key|authorization|signature|credential)[\w-]*)(["']?\s*[:=]\s*["']?)[^\s"'&,;)]+/gi, '$1$2[hidden]')
    .replace(/\b((?:api[ _-]?)?(?:token|secret|key|password))(\s+)(?=[\w.~+/=-]{12,})(?=[^\s]*[A-Z\d_])[\w.~+/=-]+/gi, '$1$2[hidden]')   // "token abc…" with no : or =
    .replace(/\beyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,}/g, '[hidden]')                            // a signed token
    .replace(/\b(?:re|sk|pk|rk|whsec|ghp|gho|ghs|github_pat)_[A-Za-z0-9_-]{8,}/g, '[hidden]')  // the usual shapes of an API key
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{8,}/g, '[hidden]')                                    // a Slack token
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[hidden]')                                    // an AWS access key
    .replace(/\b(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{24,}\b/g, '[hidden]')                        // long ids, hashes and keys
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[hidden]');                                         // any run of 32 or more, digits or not
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// 'jane.doe@example.com' → 'j…@example.com': enough to tell a typo or a dead domain.
export function maskEmail(address) {
  if (address == null) return null;
  const m = /^([^@\s])[^@\s]*@([^@\s]+\.[^@\s]+)$/.exec(String(address).trim());
  return m ? `${m[1]}…@${m[2].toLowerCase()}` : '[hidden]';
}

const when = (v) => { const t = v == null ? NaN : new Date(v).getTime(); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const words = (v, max = 160) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

// One row of a list, as it leaves the server. Every field is named here: a column added
// to a query later does not reach the page by accident. What we do not have is null.
const ROW = {
  scans: (r) => ({ at: when(r.at), customer: words(r.customer), farm: words(r.farm), scan: words(r.scan), error: scrub(r.error), needed: num(r.needed), available: num(r.available) }),
  forecasts: (r) => ({ at: when(r.at), customer: words(r.customer), farm: words(r.farm), error: scrub(r.error), next_try_at: when(r.next_try_at) }),
  land: (r) => ({ at: when(r.at), customer: words(r.customer), farm: words(r.farm), field: words(r.field),
    parts: (Array.isArray(r.parts) ? r.parts : []).filter((p) => LAND_PARTS.includes(p)), next_try_at: when(r.next_try_at) }),
  emails: (r) => ({ at: when(r.at), customer: words(r.customer), about: words(r.about, 60), to: maskEmail(r.to),
    attempts: num(r.attempts), error: scrub(r.error), next_try_at: when(r.next_try_at) }),
  events: (r) => {
    const name = String(r.subscriber ?? ''); const cut = name.indexOf(':');
    return { at: when(r.at), feature: words(cut < 0 ? name : name.slice(0, cut), 60), event: words(cut < 0 ? '' : name.slice(cut + 1), 80),
      waiting: num(r.waiting) ?? 0, failures: num(r.failures) ?? 0, error: scrub(r.error), next_try_at: when(r.next_try_at) };
  },
  reports: (r) => ({ at: when(r.at), customer: words(r.customer), farm: words(r.farm), report: words(r.report, 60), cadence: words(r.cadence, 20),
    reason: words(r.reason, 60), next_try_at: when(r.next_try_at), since: when(r.since), unclaimed: r.unclaimed === true }),
  credits: (r) => ({ at: when(r.at), customer: words(r.customer), farm: words(r.farm), work: words(r.work), held: num(r.held), charged: r.charged === true }),
};

export function tidy(id, row) {
  if (!Object.hasOwn(ROW, id) || !SECTIONS[id].kinds.includes(row?.kind)) return null;
  return { kind: row.kind, ...ROW[id](row) };
}

// What one query returned → the section as the page gets it.
export function section(id, got, now = Date.now()) {
  const { kinds } = SECTIONS[id];
  const s = {
    id,
    counts: Object.fromEntries(kinds.map((k) => [k, num(got?.counts?.[k]) ?? 0])),   // counted, so a missing kind is a true zero
    rows: (Array.isArray(got?.rows) ? got.rows : []).map((r) => tidy(id, r)).filter(Boolean),
  };
  if (id === 'scans') s.outcomes = Object.fromEntries(SCAN_OUTCOMES.map((o) => [o, { day: num(got?.outcomes?.[o]?.day) ?? 0, week: num(got?.outcomes?.[o]?.week) ?? 0 }]));
  if (id === 'emails') s.oldest_waiting_at = when(got?.oldest_waiting_at);            // null: nothing is waiting
  if (id === 'events') s.subscribers = num(got?.subscribers) ?? 0;
  if (id === 'credits') s.credits_overdue = num(got?.credits_overdue) ?? 0;
  s.wrong = wrongIn(id, s, now);
  return s;
}
