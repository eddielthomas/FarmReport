// The lifecycle worker's rules (api/v1/platform/account-rules.mjs): which emails go out
// when, when a lapse is recorded or cleared, and when an account is closed.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { stepsFor, daysLeft, isReadOnly, readOnlyDetail, READ_ONLY_STATES, STATES } from '../../api/v1/platform/account-rules.mjs';

const DAY = 86_400_000;
const T0 = new Date('2027-01-01T12:00:00Z');
const at = (days) => new Date(T0.getTime() + days * DAY);
const kinds = (steps) => steps.map((s) => (s.do === 'notice' ? `${s.do}:${s.kind}` : s.do));
const sentOf = (pairs) => new Map(pairs.map(([kind, key, when]) => [`${kind} ${key}`, when]));

describe('states', () => {
  test('read-only means trial ended or lapsed, nothing else', () => {
    assert.deepEqual([...READ_ONLY_STATES], ['trial_ended', 'lapsed']);
    for (const s of STATES) assert.equal(isReadOnly(s), s === 'trial_ended' || s === 'lapsed', s);
  });
  test('an unknown state does nothing', () => {
    assert.deepEqual(stepsFor({ state: 'weird' }, T0), []);
    assert.deepEqual(stepsFor(null, T0), []);
  });
  test('active and past_due accounts need nothing from the worker', () => {
    assert.deepEqual(stepsFor({ state: 'active' }, T0), []);
    assert.deepEqual(stepsFor({ state: 'past_due' }, T0), []);
  });
});

describe('trial', () => {
  const trial = { state: 'trial', trial_ends_at: at(14).toISOString() };
  test('nothing until three days before it ends', () => {
    assert.deepEqual(stepsFor(trial, at(10)), []);
    assert.deepEqual(stepsFor(trial, at(10.99)), []);
  });
  test('"ends in 3 days" from three days before, once', () => {
    const s = stepsFor(trial, at(11));
    assert.deepEqual(s, [{ do: 'notice', kind: 'trial_ending', key: trial.trial_ends_at }]);
    assert.deepEqual(stepsFor(trial, at(12), sentOf([['trial_ending', trial.trial_ends_at, at(11)]])), []);
  });
  test('ended: one email, keyed on the end date', () => {
    const ended = { ...trial, state: 'trial_ended' };
    assert.deepEqual(stepsFor(ended, at(15)), [{ do: 'notice', kind: 'trial_ended', key: trial.trial_ends_at }]);
    assert.deepEqual(stepsFor(ended, at(40), sentOf([['trial_ended', trial.trial_ends_at, at(15)]])), []);
  });
});

describe('lapse and closing', () => {
  const lapsed = { state: 'lapsed', lapsed_at: T0.toISOString(), closes_at: at(30).toISOString(), recorded_lapsed_at: T0.toISOString() };
  const key = T0.toISOString();
  test('first seen: recorded, and the lapsed email', () => {
    const s = stepsFor({ ...lapsed, recorded_lapsed_at: null }, T0);
    assert.deepEqual(s, [{ do: 'record_lapse', at: key }, { do: 'notice', kind: 'lapsed', key }]);
  });
  test('quiet between the lapse email and the warning', () => {
    assert.deepEqual(stepsFor(lapsed, at(22), sentOf([['lapsed', key, T0]])), []);
  });
  test('seven days before closing: the warning, once', () => {
    const sent = sentOf([['lapsed', key, T0]]);
    assert.deepEqual(kinds(stepsFor(lapsed, at(23), sent)), ['notice:closing_soon']);
    sent.set(`closing_soon ${key}`, at(23));
    assert.deepEqual(stepsFor(lapsed, at(29.9), sent), []);
  });
  test('closed on the day, never earlier', () => {
    const sent = sentOf([['lapsed', key, T0], ['closing_soon', key, at(23)]]);
    assert.deepEqual(kinds(stepsFor(lapsed, at(29.99), sent)), []);
    assert.deepEqual(kinds(stepsFor(lapsed, at(30), sent)), ['close']);
  });
  test('never closed without seven days of warning: a late warning moves the closing', () => {
    // The worker was down: at day 35 nothing has warned yet.
    const sent = sentOf([['lapsed', key, T0]]);
    assert.deepEqual(kinds(stepsFor(lapsed, at(35), sent)), ['notice:closing_soon']);
    sent.set(`closing_soon ${key}`, at(35));
    assert.deepEqual(kinds(stepsFor(lapsed, at(41), sent)), []);
    assert.deepEqual(kinds(stepsFor(lapsed, at(42), sent)), ['close']);
  });
  test('paying again clears the lapse; a later lapse is a new event', () => {
    assert.deepEqual(stepsFor({ state: 'active', recorded_lapsed_at: key }, at(5)), [{ do: 'clear_lapse' }]);
    const again = { ...lapsed, lapsed_at: at(60).toISOString(), closes_at: at(90).toISOString(), recorded_lapsed_at: null };
    const s = stepsFor(again, at(60), sentOf([['lapsed', key, T0]]));
    assert.deepEqual(kinds(s), ['record_lapse', 'notice:lapsed']);
    assert.equal(s[1].key, at(60).toISOString());
  });
  test('a closed account is left to the eraser', () => {
    assert.deepEqual(stepsFor({ state: 'closed', recorded_lapsed_at: key }, at(31)), []);
  });
});

describe('words', () => {
  test('days left round up and stop at zero', () => {
    assert.equal(daysLeft(at(14), at(0)), 14);
    assert.equal(daysLeft(at(14), at(13.2)), 1);
    assert.equal(daysLeft(at(14), at(20)), 0);
    assert.equal(daysLeft(null, at(0)), null);
  });
  test('the refusal says what still works and what to do', () => {
    const t = readOnlyDetail({ state: 'trial_ended' });
    assert.match(t, /free trial has ended/);
    assert.match(t, /export your data/);
    const l = readOnlyDetail({ state: 'lapsed', closes_at: '2027-01-31T12:00:00Z' });
    assert.match(l, /until Jan 31, 2027, when it will be closed/);
  });
});

describe('emails say only what is true', () => {
  test('"trial ending" names the day, not a count of days that may be wrong by the time it is sent', async () => {
    const T = await import('../../api/v1/email/templates.mjs');
    const out = JSON.stringify(T.accountTrialEnding({ account: 'Acme', ends_on: '2027-01-04T12:00:00Z' }));
    assert.match(out, /January 4, 2027/);
    assert.doesNotMatch(out, /\d+ days left/);
  });
  // Owner decision of 2026-12-28: a lapsed account is closed and erased on day 30.
  test('a lapsed account is told it is closed and erased the same day, not 30 days later', async () => {
    const T = await import('../../api/v1/email/templates.mjs');
    for (const mail of [T.accountLapsed({ account: 'Acme', close_on: '2027-01-31T12:00:00Z' }),
      T.accountClosingSoon({ account: 'Acme', close_on: '2027-01-31T12:00:00Z' })]) {
      const out = JSON.stringify(mail);
      assert.match(out, /January 31, 2027/);
      assert.match(out, /erased that same day/);
      assert.doesNotMatch(out, /30 days later/);
    }
    const failed = JSON.stringify(T.accountPaymentFailed({ account: 'Acme', next_try: null }));
    assert.match(failed, /30 days after that it is closed and everything in it is erased/);
    const closed = JSON.stringify(T.accountClosed({ account: 'Acme', erase_on: '2027-01-31', reason: 'lapsed', cancelled: false }));
    assert.match(closed, /erased for good today, January 31, 2027/);
    assert.match(closed, /backups are deleted within a further 35 days/);
    assert.doesNotMatch(closed, /kept until|reply to this email before then/);
    const own = JSON.stringify(T.accountClosed({ account: 'Acme', erase_on: '2027-03-02', by: 'pat@x.example', reason: 'owner' }));
    assert.match(own, /kept until March 2, 2027/, "an owner's close keeps its 30 days");
    assert.match(readOnlyDetail({ state: 'lapsed', closes_at: '2027-01-31T12:00:00Z' }), /closed and its data erased/);
  });
});
