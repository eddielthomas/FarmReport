// Notification drafts: the kit's rehearsal suppression and the words. Made-up data only.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  digest, compose, withoutCoordinates, clean, draftKey, stateKey, daysBetween, isDay,
  STALE_DAYS, COOLDOWN_DAYS, MAX_BODY, REHEARSAL_NOTE,
} from '../../api/v1/farm/features/review-drafts/rules.mjs';

const SCOPE = ['tenant-a', 'farm-1'];
const ASOF = '2026-08-30';
const Z1 = '11111111-1111-1111-1111-111111111111'; const Z2 = '22222222-2222-2222-2222-222222222222';
const alert = (over = {}) => ({ id: 'a1', zoneId: Z1, rule: 'greenness-drop', day: '2026-08-29', severity: 'medium', origin: 'observed', ...over });
const run = (alerts, state = new Map(), asof = ASOF, scope = SCOPE) => digest(alerts, state, asof, scope);

describe('the kit\'s rehearsal defaults', () => {
  test('are 14 and 7 days, and the note says they are rehearsal settings and nothing is sent', () => {
    assert.deepEqual([STALE_DAYS, COOLDOWN_DAYS], [14, 7]);
    assert.match(REHEARSAL_NOTE, /Nothing is sent/);
    assert.match(REHEARSAL_NOTE, /starting points/);
  });
  test('an alert 14 days old is drafted; 15 days old is left out', () => {
    assert.equal(run([alert({ day: '2026-08-16' })]).drafts.length, 1);
    assert.equal(run([alert({ day: '2026-08-15' })]).drafts.length, 0);
  });
  test('the same rule and zone is drafted once in 7 days', () => {
    const first = run([alert({ day: '2026-08-23' })]);
    assert.equal(first.drafts.length, 1);
    const state = first.state;
    assert.deepEqual([...state], [[stateKey(Z1, 'greenness-drop'), '2026-08-23']]);
    assert.equal(run([alert({ id: 'a2', day: '2026-08-29' })], state).drafts.length, 0, '6 days later: suppressed');
    assert.equal(run([alert({ id: 'a3', day: '2026-08-30' })], state).drafts.length, 1, '7 days later: drafted');
    assert.equal(run([alert({ id: 'a0', day: '2026-08-20' })], state).drafts.length, 0, 'an older one than drafted: suppressed');
  });
  test('another zone, another rule or a farm-wide alert is its own', () => {
    const state = run([alert()]).state;
    const r = run([alert({ id: 'b', zoneId: Z2 }), alert({ id: 'c', rule: 'heat' }), alert({ id: 'd', zoneId: null })], state);
    assert.deepEqual(r.drafts.map((d) => [d.zoneId, d.rule]).sort(), [[null, 'greenness-drop'], [Z1, 'heat'], [Z2, 'greenness-drop']].sort());
  });
  test('the state is per customer and farm only through its scope: the draft key differs', () => {
    assert.notEqual(draftKey(['t1', 'f1'], Z1, 'r', ASOF), draftKey(['t2', 'f1'], Z1, 'r', ASOF));
    assert.notEqual(draftKey(['t1', 'f1'], Z1, 'r', ASOF), draftKey(['t1', 'f2'], Z1, 'r', ASOF));
    assert.equal(draftKey(['t1', 'f1'], Z1, 'r', ASOF), draftKey(['t1', 'f1'], Z1.toUpperCase(), 'r', ASOF));
    assert.match(draftKey(SCOPE, null, 'r', ASOF), /^[0-9a-f]{64}$/);
  });
  test('of several open alerts of one rule on one zone, the newest is drafted', () => {
    const r = run([alert({ id: 'old', day: '2026-08-20' }), alert({ id: 'new', day: '2026-08-28' }), alert({ id: 'mid', day: '2026-08-25' })]);
    assert.deepEqual(r.drafts.map((d) => [d.alertId, d.day]), [['new', '2026-08-28']]);
  });
  test('running again with the state it gave changes nothing', () => {
    const one = run([alert(), alert({ id: 'b', zoneId: Z2 })]);
    const again = run([alert(), alert({ id: 'b', zoneId: Z2 })], one.state);
    assert.deepEqual([again.drafts.length, again.state.size], [0, 0]);
  });
  test('a day after today, an unknown origin or a broken row is skipped', () => {
    const r = run([alert({ day: '2026-08-31' }), alert({ id: 'x', zoneId: Z2, origin: 'made-up' }), null, { rule: 'r' }, alert({ id: 'y', day: 'yesterday' }), alert({ id: 'z', rule: '' })]);
    assert.equal(r.drafts.length, 0);
  });
  test('the origin travels with the draft, so the screen can filter it', () => {
    assert.deepEqual(run([alert({ origin: 'simulated' })]).drafts.map((d) => d.origin), ['simulated']);
  });
  test('it refuses a missing operating day or scope, as the kit does', () => {
    assert.throws(() => digest([], new Map(), '2026-02-30', SCOPE));
    assert.throws(() => digest([], new Map(), ASOF, ['only-one']));
    assert.throws(() => digest([], new Map(), ASOF, ['', 'f']));
  });
});

describe('days', () => {
  test('are calendar days', () => {
    assert.equal(daysBetween('2026-02-28', '2026-03-01'), 1);
    assert.equal(daysBetween('2026-03-07', '2026-03-09'), 2);
    assert.equal(isDay('2026-02-29'), false);
    assert.equal(isDay('2028-02-29'), true);
  });
});

describe('the words', () => {
  test('no coordinates survive', () => {
    for (const s of [
      'Low greenness at 41.58731, -93.62501', 'Check 41.6, -93.6 today', 'Pivot at lat 41.6 lon -93.6',
      'Near 41°35\'N 93°37\'W', 'At 41.5873N 93.6250W', 'Spot -93.625012', 'latitude: 41.6', 'lng=-93.62',
    ]) {
      const out = withoutCoordinates(s);
      assert.doesNotMatch(out, /\d{1,3}\.\d|°|\blat\b|\blon\b|lng/i, `${s} → ${out}`);
      assert.match(out, /location left out/);
    }
  });
  test('ordinary numbers stay', () => {
    assert.equal(withoutCoordinates('Greenness fell 0.12 over 2 passes, 3 zones, 2.5 inches of rain'), 'Greenness fell 0.12 over 2 passes, 3 zones, 2.5 inches of rain');
  });
  test('a draft says what, where and to open the app; missing parts are left out, never invented', () => {
    const full = compose({ title: 'Center Pivot A lost greenness', summary: 'It fell at 41.58731, -93.62501.', zoneName: 'Center Pivot A', farmName: 'Test Farm' });
    assert.equal(full.title, 'Center Pivot A lost greenness');
    assert.match(full.body, /^Center Pivot A lost greenness \(Center Pivot A, Test Farm\)\. It fell at \[location left out\]/);
    assert.match(full.body, /Open Report\.Farm to see the details\.$/);
    const bare = compose({ title: null, summary: null, zoneName: null, farmName: null });
    assert.deepEqual(bare, { title: 'An alert', body: 'An alert. Open Report.Farm to see the details.' });
    assert.doesNotMatch(JSON.stringify(bare), /null|undefined/);
  });
  test('long words are cut on a word, and control characters go', () => {
    const b = compose({ title: 'T', summary: 'word '.repeat(400), zoneName: 'Z', farmName: 'F' }).body;
    assert.ok(b.length <= MAX_BODY);
    assert.equal(clean('a\u0000b\nc', 10), 'a b c');
    assert.equal(clean('   ', 10), null);
    assert.equal(clean(7, 10), null);
  });
});
