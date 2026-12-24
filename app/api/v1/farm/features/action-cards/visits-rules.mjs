// =============================================================================
// action-cards/visits-rules.mjs: field visits (ScoutIQ, RF2 "Notification and field loop").
// Pure: no database, no network. The clock is passed in.
// -----------------------------------------------------------------------------
// A visit is someone going to a zone to look. Each part of it is its own field with its
// own person and time: assigned, acknowledged, visited, finding (verified | normal |
// unknown), action taken, recheck due, reviewed. A visit that found nothing ("normal")
// is kept like any other: negative visits are evidence too. Nothing is ever deleted.
//
// Offline: every visit has a version. A change names the version it was made from; if
// someone else changed the visit since, the change is refused with 409 and the screen
// shows what is there now. Sending the same change again is not a conflict: it changes
// nothing and answers 200.
// =============================================================================

import { createHash } from 'node:crypto';

export const FINDINGS = Object.freeze(['verified', 'normal', 'unknown']);
export const KINDS = Object.freeze(['requested', 'sample']);
// The parts of a visit that can be recorded, in the order they usually happen.
export const STEPS = Object.freeze(['assign', 'acknowledge', 'visit', 'finding', 'action', 'recheck', 'review']);
// Steps whose time may be given by the device (recorded offline, sent later).
export const TIMED = new Set(['acknowledge', 'visit', 'finding', 'action']);

export const MAX_NOTE = 1000;          // characters in a finding's note
export const MAX_ACTION = 500;         // characters in "what was done"
export const MAX_LIST = 200;           // visits on one page, newest first
export const MAX_EXPORT = 5000;        // visits in one export
export const MAX_VISITS = 20_000;      // visits kept for one farm; a runaway script stops here
// A time recorded on a device may be a little ahead of the server's clock, or old when
// it was recorded offline. Starting points, not findings: one hour of clock drift, and
// about a season and a half of being offline or entering visits late.
export const AHEAD_MS = 60 * 60 * 1000;
export const OLDEST_DAYS = 400;
export const RECHECK_MAX_DAYS = 366;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (v) => typeof v === 'string' && UUID_RE.test(v);

// Free text from a request. Line breaks are kept; other control characters are not.
// → { text } or { error }; null or undefined → { text: null } when allowed
export function readText(v, { max, field, optional = false }) {
  if ((v === null || v === undefined) && optional) return { text: null };
  if (typeof v !== 'string') return { error: `${field}_must_be_text` };
  const text = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  if (!text) return optional ? { text: null } : { error: `${field}_is_empty` };
  if (text.length > max) return { error: `${field}_too_long` };
  return { text };
}

// The version a change was made from. → { version } or { error }
export function readVersion(v) {
  if (!Number.isInteger(v) || v < 1 || v > 1_000_000) return { error: 'version_must_be_a_whole_number' };
  return { version: v };
}

// When something happened, as the device says. Absent → now. → { at: ISO } or { error }
export function readAt(v, now) {
  if (v === undefined || v === null) return { at: new Date(now).toISOString() };
  if (typeof v !== 'string' || v.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) return { error: 'at_must_be_a_time_with_zone' };
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return { error: 'at_must_be_a_time_with_zone' };
  if (t > now + AHEAD_MS) return { error: 'at_in_future' };
  if (t < now - OLDEST_DAYS * 86_400_000) return { error: 'at_too_old' };
  return { at: new Date(t).toISOString() };
}

const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const plusDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// A recheck day. null takes the recheck away. A day back is allowed: the farm's day can
// be behind the server's. → { due } or { error }
export function readDue(v, now) {
  if (v === null) return { due: null };
  if (!isDay(v)) return { error: 'due_must_be_a_day' };
  const today = new Date(now).toISOString().slice(0, 10);
  if (v < plusDays(today, -1)) return { error: 'due_in_past' };
  if (v > plusDays(today, RECHECK_MAX_DAYS)) return { error: 'due_too_far' };
  return { due: v };
}

// What a change asks for, read from the request body for one step.
// → { input } or { error }. `input` holds only the step's own values.
export function readStep(step, body, now) {
  if (!STEPS.includes(step)) return { error: 'unknown_step' };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalid_body' };
  const v = readVersion(body.version);
  if (v.error) return v;
  const input = { version: v.version };
  if (TIMED.has(step)) {
    const a = readAt(body.at, now);
    if (a.error) return a;
    input.at = a.at; input.atGiven = body.at !== undefined && body.at !== null;
  }
  if (step === 'assign') {
    if (body.user_id !== null && !isId(body.user_id)) return { error: 'user_id_must_be_an_id_or_null' };
    input.userId = body.user_id === null ? null : body.user_id.toLowerCase();
  } else if (step === 'finding') {
    if (!FINDINGS.includes(body.finding)) return { error: 'finding_must_be_verified_normal_or_unknown' };
    const n = readText(body.note, { max: MAX_NOTE, field: 'note', optional: true });
    if (n.error) return n;
    input.finding = body.finding; input.note = n.text;
  } else if (step === 'action') {
    const t = readText(body.text, { max: MAX_ACTION, field: 'text' });
    if (t.error) return t;
    input.text = t.text;
  } else if (step === 'recheck') {
    if (!Object.hasOwn(body, 'due')) return { error: 'due_must_be_a_day' };
    const d = readDue(body.due, now);
    if (d.error) return d;
    input.due = d.due;
  }
  return { input };
}

// Can this step be recorded on this visit now? → null, or the reason it cannot.
// A finding, an action or a review needs the visit first; a review needs a finding;
// acknowledging needs someone assigned.
export function blocked(visit, step) {
  // Once reviewed, the record is settled: only a recheck date may still be set.
  // (An identical retry never gets here: isSame answers first.)
  if (visit.reviewed_at && step !== 'recheck') return 'already_reviewed';
  if (step === 'acknowledge' && !visit.assigned_to) return 'nobody_assigned';
  if ((step === 'finding' || step === 'action') && !visit.visited_at) return 'not_visited_yet';
  if (step === 'review' && !visit.finding) return 'no_finding_yet';
  return null;
}

const sameId = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
const sameTime = (a, b) => (a ? new Date(a).getTime() : null) === (b ? new Date(b).getTime() : null);

// Is this change already what is stored? Then it changes nothing, whatever version it
// names (a retry, a second click, the same change sent again after coming back online).
export function isSame(visit, step, input, by) {
  switch (step) {
    case 'assign': return sameId(visit.assigned_to, input.userId) && (input.userId !== null || !visit.assigned_at);
    case 'acknowledge': return !!visit.acknowledged_at && sameId(visit.acknowledged_by, by) && (!input.atGiven || sameTime(visit.acknowledged_at, input.at));
    case 'visit': return !!visit.visited_at && sameId(visit.visited_by, by) && (!input.atGiven || sameTime(visit.visited_at, input.at));
    case 'finding': return visit.finding === input.finding && (visit.finding_note ?? null) === input.note && (!input.atGiven || sameTime(visit.finding_at, input.at));
    case 'action': return visit.action_text === input.text && (!input.atGiven || sameTime(visit.action_at, input.at));
    case 'recheck': return (visit.recheck_due ?? null) === input.due && (input.due !== null || !visit.recheck_at);
    case 'review': return !!visit.reviewed_at && sameId(visit.reviewed_by, by);
    default: return false;
  }
}

// Stands for "the database's clock now" in columnsFor. A symbol, so no text a person
// types can be mistaken for it.
export const NOW = Symbol('now');

// The columns a step writes, and their values. `by` is the person (null: staff).
// Assigning someone new, or releasing the visit, clears the acknowledgement: the new
// person has not seen it yet. The audit log keeps what was there before.
export function columnsFor(step, input, by) {
  switch (step) {
    case 'assign': return input.userId === null
      ? { assigned_to: null, assigned_by: by, assigned_at: null, acknowledged_by: null, acknowledged_at: null }
      : { assigned_to: input.userId, assigned_by: by, assigned_at: NOW, acknowledged_by: null, acknowledged_at: null };
    case 'acknowledge': return { acknowledged_by: by, acknowledged_at: input.at };
    case 'visit': return { visited_by: by, visited_at: input.at };
    case 'finding': return { finding: input.finding, finding_note: input.note, finding_by: by, finding_at: input.at };
    case 'action': return { action_text: input.text, action_by: by, action_at: input.at };
    case 'recheck': return input.due === null
      ? { recheck_due: null, recheck_by: by, recheck_at: null }
      : { recheck_due: input.due, recheck_by: by, recheck_at: NOW };
    case 'review': return { reviewed_by: by, reviewed_at: NOW };
    default: throw new Error(`visits: unknown step ${step}`);
  }
}

// Where a visit is, in one word the screen turns into words.
export function stage(v) {
  if (v.reviewed_at) return 'reviewed';
  if (v.finding) return 'found';
  if (v.visited_at) return 'visited';
  if (v.acknowledged_at) return 'acknowledged';
  if (v.assigned_to) return 'assigned';
  return 'unassigned';
}

// The random sample. A "sample" visit goes to a zone with no open or acknowledged alert
// and no unfinished visit, chosen at random, so that quiet zones are looked at too and
// missed problems can be counted (RF2: "Randomly sample unflagged areas as well").
//
// How the randomness is made and recorded: the server draws 16 random bytes
// (crypto.randomBytes, the operating system's generator) as the seed. The zones that
// could be chosen are sorted by id; the chosen one is number (seed as a whole number)
// mod (how many there were). The seed, the count and a SHA-256 of the sorted ids are
// stored with the visit, so anyone can redo the choice and see it was not picked by hand.
//   zoneIds  the ids that could be chosen    seedHex  32 hex characters
// → { zoneId, index, pool, poolDigest } or null when there is nothing to choose from
export function pickSample(zoneIds, seedHex) {
  if (!/^[0-9a-f]{32}$/.test(String(seedHex))) throw new Error('visits: the seed must be 32 hex characters');
  const ids = [...new Set(zoneIds.map((z) => String(z).toLowerCase()))].sort();
  if (!ids.length) return null;
  const index = Number(BigInt(`0x${seedHex}`) % BigInt(ids.length));
  return { zoneId: ids[index], index, pool: ids.length, poolDigest: poolDigest(ids) };
}
export const poolDigest = (sortedIds) => createHash('sha256').update(sortedIds.join(',')).digest('hex');

// Open visits first (no finding yet), the soonest recheck first, then the newest.
export function rank(visits) {
  return [...visits].sort((a, b) => {
    const ao = a.finding ? 1 : 0; const bo = b.finding ? 1 : 0;
    if (ao !== bo) return ao - bo;
    const ad = a.recheck_due ?? '9999-12-31'; const bd = b.recheck_due ?? '9999-12-31';
    if (ad !== bd) return ad < bd ? -1 : 1;
    const at = new Date(a.created_at).getTime(); const bt = new Date(b.created_at).getTime();
    if (at !== bt) return bt - at;
    return String(a.id) < String(b.id) ? -1 : 1;
  });
}

const iso = (t) => (t ? new Date(t).toISOString() : null);
const dayOf = (d) => (d == null ? null : typeof d === 'string' ? d.slice(0, 10) : new Date(d).toISOString().slice(0, 10));

// One visit as the farm's page shows it. `names` maps a user id to the name colleagues
// see; staff (null) are 'Report.Farm staff'; someone who has left is null.
export function shapeVisit(v, names) {
  const who = (id) => (id === null || id === undefined ? 'Report.Farm staff' : (names.get(String(id).toLowerCase()) ?? null));
  const mark = (by, at) => (at ? { by: who(by), at: iso(at) } : null);
  return {
    id: v.id, zone_id: v.zone_id ?? null, zone_name: v.zone_name ?? null, alert_id: v.alert_id ?? null, follows_id: v.follows_id ?? null,
    kind: v.kind, origin: v.origin, version: v.version, stage: stage(v), created_at: iso(v.created_at),
    sample: v.kind === 'sample' ? { pool: v.sample_pool, seed: v.sample_seed, pool_digest: v.sample_pool_digest } : null,
    assigned: v.assigned_to ? { to: names.get(String(v.assigned_to).toLowerCase()) ?? null, to_id: v.assigned_to, by: who(v.assigned_by), at: iso(v.assigned_at) } : null,
    acknowledged: mark(v.acknowledged_by, v.acknowledged_at),
    visited: mark(v.visited_by, v.visited_at),
    finding: v.finding ? { value: v.finding, note: v.finding_note ?? null, by: who(v.finding_by), at: iso(v.finding_at) } : null,
    action: v.action_text ? { text: v.action_text, by: who(v.action_by), at: iso(v.action_at) } : null,
    recheck: v.recheck_due ? { due: dayOf(v.recheck_due), by: who(v.recheck_by), at: iso(v.recheck_at) } : null,
    reviewed: mark(v.reviewed_by, v.reviewed_at),
  };
}

// One visit as it leaves the account in an export. No people (not their names, not
// their ids), no notes and no "what was done" text: an export can be passed on, and
// those are private. No ids either; `follows` is the number of the earlier visit in the
// same export, or null.
export function exportVisit(v, { zoneName = null, number, followsNumber = null }) {
  return {
    number, zone: zoneName, kind: v.kind, origin: v.origin, stage: stage(v), follows: followsNumber,
    created_at: iso(v.created_at), assigned_at: iso(v.assigned_at), acknowledged_at: iso(v.acknowledged_at), visited_at: iso(v.visited_at),
    finding: v.finding ?? null, finding_at: iso(v.finding_at), note_recorded: !!v.finding_note,
    action_recorded: !!v.action_text, action_at: iso(v.action_at),
    recheck_due: dayOf(v.recheck_due), reviewed_at: iso(v.reviewed_at),
    sample: v.kind === 'sample' ? { pool: v.sample_pool, seed: v.sample_seed, pool_digest: v.sample_pool_digest } : null,
  };
}

export const EXPORT_LEAVES_OUT = Object.freeze([
  "people's names and ids", 'notes', 'the words of what was done', 'ids of visits, zones and alerts', 'photos (not collected)',
]);
