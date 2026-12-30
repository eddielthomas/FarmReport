// Field visits (action-cards/visits-rules.mjs): reading changes, conflicts, the random
// sample, what the page and the export show. And: with FARM_RF2 off there are no visit
// routes, and the handlers answer 404 without touching the database.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

delete process.env.FARM_RF2;
// The kit opens no connection on import, but wants settings; these point nowhere.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGPASSWORD: 'none', PGDATABASE: 'nothing_test' });
const R = await import('../../api/v1/farm/features/action-cards/visits-rules.mjs');
const { visitRoutes } = await import('../../api/v1/farm/features/action-cards/visits.mjs');
const cards = (await import('../../api/v1/farm/features/action-cards/feature.mjs')).default;

const NOW = Date.parse('2026-12-23T15:00:00Z');
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const blank = (extra = {}) => ({
  id: '00000000-0000-4000-8000-000000000001', kind: 'requested', origin: 'observed', version: 1, created_at: '2026-12-20T10:00:00Z',
  assigned_to: null, assigned_by: null, assigned_at: null, acknowledged_by: null, acknowledged_at: null, visited_by: null, visited_at: null,
  finding: null, finding_note: null, finding_by: null, finding_at: null, action_text: null, action_by: null, action_at: null,
  recheck_due: null, recheck_by: null, recheck_at: null, reviewed_by: null, reviewed_at: null, ...extra,
});

describe('reading a change', () => {
  test('every step needs a whole-number version', () => {
    for (const version of [undefined, null, 0, -1, 1.5, '1', 2_000_000]) {
      assert.deepEqual(R.readStep('review', { version }, NOW), { error: 'version_must_be_a_whole_number' }, String(version));
    }
    assert.deepEqual(R.readStep('review', { version: 3 }, NOW), { input: { version: 3 } });
  });
  test('an unknown step, and bodies that are not objects, are refused', () => {
    assert.deepEqual(R.readStep('delete', { version: 1 }, NOW), { error: 'unknown_step' });
    assert.deepEqual(R.readStep('constructor', { version: 1 }, NOW), { error: 'unknown_step' });
    for (const body of [null, undefined, [], 'x', 1]) assert.deepEqual(R.readStep('visit', body, NOW), { error: 'invalid_body' });
  });
  test('assign takes a person or null to release', () => {
    assert.deepEqual(R.readStep('assign', { version: 1, user_id: A.toUpperCase() }, NOW).input, { version: 1, userId: A });
    assert.deepEqual(R.readStep('assign', { version: 1, user_id: null }, NOW).input, { version: 1, userId: null });
    for (const user_id of [undefined, 'bob', 5]) assert.equal(R.readStep('assign', { version: 1, user_id }, NOW).error, 'user_id_must_be_an_id_or_null');
  });
  test('a finding is one of three words, with an optional note', () => {
    const f = R.readStep('finding', { version: 2, finding: 'normal' }, NOW).input;
    assert.deepEqual([f.finding, f.note, f.atGiven, f.at], ['normal', null, false, new Date(NOW).toISOString()]);
    assert.equal(R.readStep('finding', { version: 2, finding: 'verified', note: '  Dry  patch\r\nnear the gate ' }, NOW).input.note, 'Dry  patch\nnear the gate');
    for (const finding of ['bad', 'Normal', null, undefined]) assert.equal(R.readStep('finding', { version: 1, finding }, NOW).error, 'finding_must_be_verified_normal_or_unknown');
    assert.equal(R.readStep('finding', { version: 1, finding: 'unknown', note: 'x'.repeat(1001) }, NOW).error, 'note_too_long');
    assert.equal(R.readStep('finding', { version: 1, finding: 'unknown', note: 7 }, NOW).error, 'note_must_be_text');
    assert.equal(R.readStep('finding', { version: 1, finding: 'unknown', note: '   ' }, NOW).input.note, null);
  });
  test('an action needs words, at most 500 characters', () => {
    assert.equal(R.readStep('action', { version: 1, text: 'Cleared the filter.' }, NOW).input.text, 'Cleared the filter.');
    assert.equal(R.readStep('action', { version: 1 }, NOW).error, 'text_must_be_text');
    assert.equal(R.readStep('action', { version: 1, text: ' ' }, NOW).error, 'text_is_empty');
    assert.equal(R.readStep('action', { version: 1, text: 'x'.repeat(501) }, NOW).error, 'text_too_long');
  });
  test('a time from the device: with a zone, not far ahead, not too old', () => {
    assert.equal(R.readAt('2026-12-22T08:30:00-06:00', NOW).at, '2026-12-22T14:30:00.000Z');
    assert.equal(R.readAt('2026-12-23T15:59:00Z', NOW).at, '2026-12-23T15:59:00.000Z', 'an hour of clock drift is allowed');
    assert.equal(R.readAt('2026-12-23T16:01:00Z', NOW).error, 'at_in_future');
    assert.equal(R.readAt('2025-11-01T00:00:00Z', NOW).error, 'at_too_old');
    for (const v of ['2026-12-22', '2026-12-22T08:30:00', 'yesterday', 5, '2026-13-40T00:00:00Z']) assert.equal(R.readAt(v, NOW).error, 'at_must_be_a_time_with_zone', String(v));
    assert.deepEqual(R.readStep('visit', { version: 1, at: '2026-12-22T08:30:00Z' }, NOW).input, { version: 1, at: '2026-12-22T08:30:00.000Z', atGiven: true });
  });
  test('a recheck day: a real day, not past, within a year; null takes it away', () => {
    assert.deepEqual(R.readDue('2027-01-05', NOW), { due: '2027-01-05' });
    assert.deepEqual(R.readDue('2026-12-22', NOW), { due: '2026-12-22' }, 'a day back: the farm may be behind');
    assert.deepEqual(R.readDue(null, NOW), { due: null });
    assert.equal(R.readDue('2026-12-21', NOW).error, 'due_in_past');
    assert.equal(R.readDue('2028-01-01', NOW).error, 'due_too_far');
    for (const v of ['2027-02-30', '2027-1-5', 20270105, undefined]) assert.equal(R.readDue(v, NOW).error, 'due_must_be_a_day', String(v));
    assert.equal(R.readStep('recheck', { version: 1 }, NOW).error, 'due_must_be_a_day');
  });
});

describe('what may be recorded, and when a change is the same again', () => {
  test('a finding, an action or a review needs the visit first; acknowledging needs someone assigned', () => {
    const v = blank();
    assert.deepEqual(['acknowledge', 'visit', 'finding', 'action', 'review', 'assign', 'recheck'].map((s) => R.blocked(v, s)),
      ['nobody_assigned', null, 'not_visited_yet', 'not_visited_yet', 'no_finding_yet', null, null]);
    const seen = blank({ visited_at: '2026-12-22T10:00:00Z', assigned_to: A });
    assert.deepEqual(['acknowledge', 'finding', 'action', 'review'].map((s) => R.blocked(seen, s)), [null, null, null, 'no_finding_yet']);
    assert.equal(R.blocked({ ...seen, finding: 'normal' }, 'review'), null);
  });
  test('the same change again is the same, whoever sends it and whatever version it names', () => {
    const v = blank({ assigned_to: A, visited_by: A, visited_at: '2026-12-22T10:00:00Z', finding: 'normal', finding_note: null, finding_at: '2026-12-22T10:05:00Z', recheck_due: '2027-01-05', recheck_at: '2026-12-22T10:06:00Z', action_text: 'Nothing.' });
    const read = (step, body) => R.readStep(step, { version: 1, ...body }, NOW).input;
    assert.equal(R.isSame(v, 'assign', read('assign', { user_id: A }), B), true);
    assert.equal(R.isSame(v, 'assign', read('assign', { user_id: B }), B), false);
    assert.equal(R.isSame(v, 'visit', read('visit', {}), A), true);
    assert.equal(R.isSame(v, 'visit', read('visit', {}), B), false, 'someone else visiting is news');
    assert.equal(R.isSame(v, 'visit', read('visit', { at: '2026-12-22T10:00:00Z' }), A), true);
    assert.equal(R.isSame(v, 'visit', read('visit', { at: '2026-12-22T11:00:00Z' }), A), false, 'a corrected time is a change');
    assert.equal(R.isSame(v, 'finding', read('finding', { finding: 'normal' }), B), true);
    assert.equal(R.isSame(v, 'finding', read('finding', { finding: 'normal', note: 'Fine.' }), A), false);
    assert.equal(R.isSame(v, 'finding', read('finding', { finding: 'verified' }), A), false);
    assert.equal(R.isSame(v, 'recheck', read('recheck', { due: '2027-01-05' }), A), true);
    assert.equal(R.isSame(v, 'recheck', read('recheck', { due: null }), A), false);
    assert.equal(R.isSame(blank(), 'recheck', read('recheck', { due: null }), A), true);
    assert.equal(R.isSame(blank(), 'assign', read('assign', { user_id: null }), A), true);
    assert.equal(R.isSame(v, 'action', read('action', { text: 'Nothing.' }), A), true);
    assert.equal(R.isSame(blank(), 'review', read('review', {}), A), false);
    assert.equal(R.isSame(blank({ reviewed_by: A, reviewed_at: '2026-12-22T12:00:00Z' }), 'review', read('review', {}), A), true);
  });
  test('each step writes its own columns, with its own person and time', () => {
    const by = A;
    const cols = (step, body) => R.columnsFor(step, R.readStep(step, { version: 1, ...body }, NOW).input, by);
    assert.deepEqual(cols('assign', { user_id: B }), { assigned_to: B, assigned_by: A, assigned_at: R.NOW, acknowledged_by: null, acknowledged_at: null });
    assert.deepEqual(cols('assign', { user_id: null }), { assigned_to: null, assigned_by: A, assigned_at: null, acknowledged_by: null, acknowledged_at: null });
    assert.deepEqual(Object.keys(cols('visit', {})), ['visited_by', 'visited_at']);
    assert.deepEqual(Object.keys(cols('finding', { finding: 'unknown' })), ['finding', 'finding_note', 'finding_by', 'finding_at']);
    assert.deepEqual(Object.keys(cols('action', { text: 'x' })), ['action_text', 'action_by', 'action_at']);
    assert.deepEqual(cols('review', {}), { reviewed_by: A, reviewed_at: R.NOW });
    // Text that says "now" is text, not the clock.
    assert.equal(cols('action', { text: 'now' }).action_text, 'now');
    assert.equal(typeof R.NOW, 'symbol');
  });
  test('the stage, from the furthest part recorded', () => {
    assert.equal(R.stage(blank()), 'unassigned');
    assert.equal(R.stage(blank({ assigned_to: A })), 'assigned');
    assert.equal(R.stage(blank({ assigned_to: A, acknowledged_at: 'x' })), 'acknowledged');
    assert.equal(R.stage(blank({ visited_at: 'x' })), 'visited');
    assert.equal(R.stage(blank({ visited_at: 'x', finding: 'normal' })), 'found');
    assert.equal(R.stage(blank({ visited_at: 'x', finding: 'normal', reviewed_at: 'x' })), 'reviewed');
  });
});

describe('the random sample', () => {
  const zones = ['00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
  test('the zone is (seed mod count) of the ids in order, so anyone can redo it', () => {
    const seed = '0000000000000000000000000000000a';   // 10 mod 3 = 1
    const pick = R.pickSample(zones, seed);
    assert.deepEqual([pick.zoneId, pick.index, pick.pool], ['00000000-0000-4000-8000-000000000002', 1, 3]);
    assert.equal(pick.poolDigest, R.poolDigest([...zones].sort()));
    assert.match(pick.poolDigest, /^[0-9a-f]{64}$/);
    assert.deepEqual(R.pickSample([...zones].reverse(), seed), pick, 'the order they came in does not matter');
    assert.deepEqual(R.pickSample([...zones, zones[0].toUpperCase()], seed), pick, 'a zone twice counts once');
  });
  test('nothing to choose from gives nothing; a bad seed is a fault', () => {
    assert.equal(R.pickSample([], randomBytes(16).toString('hex')), null);
    for (const s of ['', 'xyz', '0'.repeat(31), 'A'.repeat(32)]) assert.throws(() => R.pickSample(zones, s));
  });
  test('every zone can be chosen, about equally often', () => {
    const counts = new Map(zones.map((z) => [z, 0]));
    for (let i = 0; i < 3000; i++) { const p = R.pickSample(zones, randomBytes(16).toString('hex')); counts.set(p.zoneId, counts.get(p.zoneId) + 1); }
    for (const [z, n] of counts) assert.ok(n > 850 && n < 1150, `${z}: ${n}`);
  });
});

describe('what is shown', () => {
  const names = new Map([[A, 'Ana'], [B, 'Ben']]);
  const done = blank({
    zone_id: 'z1', zone_name: 'North block', kind: 'sample', sample_seed: 'a'.repeat(32), sample_pool: 4, sample_pool_digest: 'b'.repeat(64),
    assigned_to: A, assigned_by: B, assigned_at: '2026-12-20T10:00:00Z', acknowledged_by: A, acknowledged_at: '2026-12-20T11:00:00Z',
    visited_by: A, visited_at: '2026-12-21T09:00:00Z', finding: 'normal', finding_note: 'Ana saw nothing at the gate.', finding_by: A, finding_at: '2026-12-21T09:10:00Z',
    action_text: 'Told Ben.', action_by: A, action_at: '2026-12-21T09:20:00Z', recheck_due: '2027-01-04', recheck_by: B, recheck_at: '2026-12-21T12:00:00Z',
    reviewed_by: null, reviewed_at: '2026-12-22T08:00:00Z',
  });
  test('the page: each part with its own person and time; staff unnamed; someone gone is null', () => {
    const v = R.shapeVisit({ ...done, visited_by: '00000000-0000-4000-8000-0000000000ff' }, names);
    assert.deepEqual(v.assigned, { to: 'Ana', to_id: A, by: 'Ben', at: '2026-12-20T10:00:00.000Z' });
    assert.deepEqual(v.visited, { by: null, at: '2026-12-21T09:00:00.000Z' });
    assert.deepEqual(v.finding, { value: 'normal', note: 'Ana saw nothing at the gate.', by: 'Ana', at: '2026-12-21T09:10:00.000Z' });
    assert.deepEqual(v.recheck, { due: '2027-01-04', by: 'Ben', at: '2026-12-21T12:00:00.000Z' });
    assert.deepEqual(v.reviewed, { by: 'Report.Farm staff', at: '2026-12-22T08:00:00.000Z' });
    assert.deepEqual(v.sample, { pool: 4, seed: 'a'.repeat(32), pool_digest: 'b'.repeat(64) });
    assert.equal(v.stage, 'reviewed');
    const empty = R.shapeVisit(blank(), names);
    for (const k of ['assigned', 'acknowledged', 'visited', 'finding', 'action', 'recheck', 'reviewed', 'sample']) assert.equal(empty[k], null, k);
  });
  test('the export: no names, no ids of people, no notes, no words of what was done, no ids at all', () => {
    const e = R.exportVisit(done, { number: 3, zoneName: 'North block', followsNumber: 1 });
    const text = JSON.stringify(e);
    for (const secret of ['Ana', 'Ben', A, B, 'gate', 'Told', 'z1', done.id]) assert.ok(!text.includes(secret), secret);
    assert.deepEqual([e.number, e.zone, e.follows, e.finding, e.note_recorded, e.action_recorded, e.recheck_due, e.stage], [3, 'North block', 1, 'normal', true, true, '2027-01-04', 'reviewed']);
    const none = R.exportVisit(blank(), { number: 1 });
    assert.deepEqual([none.finding, none.visited_at, none.note_recorded, none.action_recorded, none.recheck_due, none.sample], [null, null, false, false, null, null]);
    assert.ok(R.EXPORT_LEAVES_OUT.some((x) => /photos/.test(x)));
  });
  test('ranked: open visits first, soonest recheck first, then newest', () => {
    const v = (id, extra) => blank({ id, ...extra });
    const order = R.rank([
      v('a', { finding: 'normal', created_at: '2026-12-22T00:00:00Z' }),
      v('b', { created_at: '2026-12-19T00:00:00Z' }),
      v('c', { created_at: '2026-12-21T00:00:00Z' }),
      v('d', { recheck_due: '2027-01-01', created_at: '2026-12-01T00:00:00Z' }),
    ]).map((x) => x.id);
    assert.deepEqual(order, ['d', 'c', 'b', 'a']);
  });
});

describe('FARM_RF2 off', () => {
  const fakeRes = () => {
    const r = { status: null, body: '' };
    r.writeHead = (s) => { r.status = s; return r; };
    r.setHeader = () => {}; r.write = (b) => { r.body += b; };
    r.end = (b) => { r.body += b ?? ''; };
    return r;
  };
  test('action cards keep their four routes and add no visit route', () => {
    assert.equal(cards.routes.length, 4);
    assert.ok(!cards.routes.some((r) => r.path.includes('/visits')));
    assert.equal(visitRoutes.length, 6);
  });
  test('every visit handler answers 404 without touching the database', async () => {
    const req = { url: '/x', headers: {}, tenant: { get id() { throw new Error('the database was asked'); } } };
    for (const r of visitRoutes) {
      const res = fakeRes();
      await r.handler(req, res, { farmId: A, visitId: B, step: 'visit' });
      assert.equal(res.status, 404, `${r.method} ${r.path}`);
    }
  });
  test('reads need view, people and changes need managers, the export needs reports', () => {
    const by = Object.fromEntries(visitRoutes.map((r) => [`${r.method} ${r.path}`, [r.capability, r.needs, !!r.reading]]));
    assert.deepEqual(by['GET /farm/farms/:farmId/visits'], ['action-cards', 'view', true]);
    assert.deepEqual(by['GET /farm/farms/:farmId/visits/people'], ['action-cards', 'alerts', true]);
    assert.deepEqual(by['GET /farm/farms/:farmId/visits/export'], ['action-cards', 'reports', true]);
    for (const k of ['POST /farm/farms/:farmId/visits', 'POST /farm/farms/:farmId/visits/sample', 'PUT /farm/farms/:farmId/visits/:visitId/:step(slug)']) assert.deepEqual(by[k], ['action-cards', 'alerts', false], k);
  });
});

test('a reviewed visit is settled: only a recheck date may still be set', () => {
  const v = { assigned_to: 'u', visited_at: '2026-12-20T10:00:00Z', finding: 'normal', reviewed_at: '2026-12-21T10:00:00Z' };
  for (const step of ['assign', 'acknowledge', 'visit', 'finding', 'action', 'review']) assert.equal(R.blocked(v, step), 'already_reviewed', step);
  assert.equal(R.blocked(v, "recheck"), null);
});
