// The studio's "Every week" button: it never replaces a schedule someone set on the farm page
// without asking, and when it does change one, the same people keep getting it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { farmSchedule, planWeekly, weeklyBody, ScheduleMismatch, cadenceWords, peopleWords } from '../../src/crm/pages/farm/studio/weekly-schedule.ts';

const F = 'f0000000-0000-4000-8000-000000000001';
const G = 'f0000000-0000-4000-8000-000000000002';
const row = (more) => ({ id: 's1', farm_id: F, report_type: 'field', cadence: 'monthly', recipients: ['a@x.co', 'b@x.co'], supplier_id: null, ...more });

test('nothing set up: make one', () => {
  assert.deepEqual(planWeekly([], F, 'field'), { step: 'create' });
  assert.deepEqual(planWeekly([row({ farm_id: G })], F, 'field'), { step: 'create' });
  assert.deepEqual(planWeekly([row({ report_type: 'executive-monthly' })], F, 'field'), { step: 'create' });
  assert.deepEqual(planWeekly([row({ farm_id: null })], F, 'field'), { step: 'create' });
});

test('already weekly: change nothing', () => {
  const s = row({ cadence: 'weekly' });
  assert.deepEqual(planWeekly([s], F, 'field'), { step: 'already', schedule: s });
});

test('another cadence: ask first', () => {
  for (const cadence of ['monthly', 'daily']) {
    const s = row({ cadence });
    assert.deepEqual(planWeekly([row({ farm_id: G }), s], F, 'field'), { step: 'ask', schedule: s });
  }
});

test('a supplier part is not the farm schedule a save from here would change', () => {
  assert.equal(farmSchedule([row({ supplier_id: 'x' })], F, 'field'), null);
  assert.equal(farmSchedule([row({ supplier_id: undefined })], F, 'field')?.id, 's1');
});

test('a list that could not be read is treated as nothing found only by the caller, never thrown', () => {
  for (const bad of [null, undefined, {}, 'x', [null]]) assert.equal(farmSchedule(bad, F, 'field'), null);
});

test('changing it keeps the same people; making one leaves the list to the server (the person who clicked)', () => {
  const s = row();
  const body = weeklyBody(F, 'field', s);
  assert.deepEqual(body, { farm_id: F, report_type: 'field', cadence: 'weekly', recipients: ['a@x.co', 'b@x.co'] });
  assert.notEqual(body.recipients, s.recipients);
  assert.deepEqual(weeklyBody(F, 'field', null), { farm_id: F, report_type: 'field', cadence: 'weekly' });
});

test("a question about one farm's schedule is never answered on another farm", () => {
  // The person was asked about farm F, then picked farm G before answering.
  const asked = row({ farm_id: F, cadence: 'monthly', recipients: ['ops@x.co'] });
  assert.throws(() => weeklyBody(G, 'field', asked), ScheduleMismatch);
  assert.throws(() => weeklyBody(G, 'field', asked), { message: 'schedule_mismatch' });
  // Nor on another report of the same farm, nor on a supplier part.
  assert.throws(() => weeklyBody(F, 'executive-monthly', asked), ScheduleMismatch);
  assert.throws(() => weeklyBody(F, 'field', row({ supplier_id: 'x' })), ScheduleMismatch);
  // The farm sent is always the schedule's own.
  assert.equal(weeklyBody(F, 'field', asked).farm_id, F);
});

test('plain words', () => {
  assert.equal(cadenceWords('monthly'), 'every month');
  assert.equal(cadenceWords('daily'), 'every day');
  assert.equal(cadenceWords('toString'), 'on a schedule');
  assert.equal(peopleWords([]), 'nobody');
  assert.equal(peopleWords(['a']), '1 person');
  assert.equal(peopleWords(['a', 'b']), '2 people');
});
