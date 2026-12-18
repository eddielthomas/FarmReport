// "Did the fix work?": the rule that compares a zone before and after an action.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkSeries } from '../../api/v1/farm/crop-series.mjs';
import {
  judge, describe as words, isDay, dayIn, plusDays, cleanWhat, clip, CAVEAT, VERDICTS, REAL, BEFORE_DAYS, NORMAL_DAYS, WATCH_DAYS, MAX_WHAT,
} from '../../api/v1/farm/features/fix-check/rules.mjs';

const ACTED = '2026-07-01';
const at = (offset) => new Date(Date.parse(`${ACTED}T17:00:00Z`) + offset * 86_400_000).toISOString();
// [days from the action, value], … → checked the way the platform checks them
const series = (...p) => checkSeries(p.map(([offset, value]) => ({ date: at(offset), value })));
const on = (offset) => plusDays(ACTED, offset);
const check = (s, today = on(12)) => judge(s, ACTED, today, checkSeries);
const DROPPED = [[-30, 0.75], [-12, 0.74], [-6, 0.45], [-2, 0.46]];
const say = (s, today = on(12), how = {}) => words(check(s, today), ACTED, { today, ...how });

describe('a zone that had dropped before the action', () => {
  test('came back: two clear passes after, both near where it was', () => {
    const c = check(series(...DROPPED, [5, 0.72], [10, 0.74]));
    assert.deepEqual(c, {
      state: 'came_back', before: { date: at(-2), value: 0.46 }, normal: { date: at(-30), value: 0.75 },
      after: [{ date: at(5), value: 0.72 }, { date: at(10), value: 0.74 }], passes: 2, held: false, until: '2026-08-12', final: false,
      earlier: 3, back: null,
    });
  });
  test('still low: no better, worse, or only part of the way back', () => {
    for (const after of [[[5, 0.48], [10, 0.5]], [[5, 0.4], [10, 0.38]], [[5, 0.58], [10, 0.6]]]) {
      assert.equal(check(series(...DROPPED, ...after)).state, 'still_low', JSON.stringify(after));
    }
  });
  test('the pass that claims less decides, and exactly at the limit counts', () => {
    assert.equal(check(series(...DROPPED, [5, 0.72], [10, 0.66])).state, 'still_low');
    assert.equal(check(series(...DROPPED, [5, 0.66], [10, 0.72])).state, 'still_low');
    assert.equal(check(series(...DROPPED, [5, 0.7], [10, 0.7])).state, 'came_back');
  });
  test('the two newest passes count, so a slow recovery is seen', () => {
    const c = check(series(...DROPPED, [4, 0.5], [9, 0.6], [14, 0.71], [19, 0.73]), on(20));
    assert.deepEqual([c.state, c.passes, c.after.map((r) => r.value)], ['came_back', 4, [0.71, 0.73]]);
  });
  test('where it was is the highest reading of the sixty days before, and no older', () => {
    assert.equal(check(series([-NORMAL_DAYS, 0.8], [-10, 0.5], [-3, 0.5], [5, 0.52], [10, 0.5])).normal.value, 0.8);
    const c = check(series([-NORMAL_DAYS - 1, 0.8], [-10, 0.5], [-3, 0.5], [5, 0.52], [10, 0.5]));
    assert.deepEqual([c.state, c.normal], ['no_real_change', null]);
  });
});

describe('a zone that had not dropped', () => {
  test('no real change when both passes stay within 0.10', () => {
    assert.equal(check(series([-20, 0.6], [-3, 0.62], [6, 0.6], [12, 0.66])).state, 'no_real_change');
    assert.equal(check(series([-3, 0.62], [6, 0.7], [12, 0.61])).state, 'no_real_change');
  });
  test('went up or went down only when both passes say so', () => {
    assert.equal(check(series([-20, 0.4], [-3, 0.42], [6, 0.55], [12, 0.6])).state, 'went_up');
    assert.equal(check(series([-20, 0.4], [-3, 0.42], [6, 0.47], [12, 0.6])).state, 'no_real_change');
    assert.equal(check(series([-20, 0.7], [-3, 0.7], [6, 0.58], [12, 0.55])).state, 'went_down');
    assert.equal(check(series([-20, 0.7], [-3, 0.7], [6, 0.65], [12, 0.55])).state, 'no_real_change');
    assert.equal(check(series([-3, 0.5], [6, 0.6], [12, 0.6])).state, 'went_up', 'exactly 0.10 counts');
  });
  test('a rise is never called a recovery', () => {
    const c = check(series([-20, 0.4], [-3, 0.42], [6, 0.7], [12, 0.75]));
    assert.deepEqual([c.state, c.normal], ['went_up', null]);
  });
  test('haze before the action is not a drop', () => {
    const s = series([-12, 0.75], [-6, 0.45], [-1, 0.74], [5, 0.73], [10, 0.75]);
    assert.equal(s[1].status, 'rejected');
    const c = check(s);
    assert.deepEqual([c.state, c.before.value, c.normal], ['no_real_change', 0.74, null]);
  });
});

describe('before there is a verdict', () => {
  test('no clear pass, then too early, then a verdict', () => {
    assert.deepEqual([check(series(...DROPPED)).state, check(series(...DROPPED)).passes], ['no_clear_pass', 0]);
    const one = check(series(...DROPPED, [5, 0.72]));
    assert.deepEqual([one.state, one.passes, one.after], ['too_early', 1, [{ date: at(5), value: 0.72 }]]);
    assert.equal(check(series(...DROPPED, [5, 0.72], [10, 0.74])).state, 'came_back');
  });
  test('a sharp drop after the action waits for a second pass, and says so', () => {
    const alone = check(series(...DROPPED, [5, 0.2]));
    assert.deepEqual([alone.state, alone.passes, alone.held], ['no_clear_pass', 0, true]);
    const later = check(series(...DROPPED, [5, 0.72], [10, 0.74], [15, 0.4]), on(16));
    assert.deepEqual([later.state, later.passes, later.held, later.after.map((r) => r.value)], ['came_back', 2, true, [0.72, 0.74]]);
    const agreed = check(series(...DROPPED, [5, 0.72], [10, 0.74], [15, 0.4], [20, 0.41]), on(21));
    assert.deepEqual([agreed.state, agreed.held], ['still_low', false]);
  });
  test('haze after the action is left out', () => {
    const c = check(series(...DROPPED, [5, 0.72], [10, 0.3], [15, 0.74]), on(16));
    assert.deepEqual([c.state, c.passes, c.after.map((r) => r.value)], ['came_back', 2, [0.72, 0.74]]);
  });
  test('a pass on the day of the action is before it; the next day is after', () => {
    const c = check(series([-10, 0.5], [0, 0.52], [1, 0.5]));
    assert.deepEqual([c.state, c.before.date, c.passes], ['too_early', at(0), 1]);
  });
});

describe('when nothing can be said', () => {
  test('no trusted reading in the three weeks before the action', () => {
    for (const s of [series(), series([5, 0.7], [10, 0.7]), series([-BEFORE_DAYS - 1, 0.7], [5, 0.7], [10, 0.7])]) {
      const c = check(s);
      assert.deepEqual([c.state, c.before, c.normal], ['no_baseline', null, null]);
    }
    assert.equal(check(series([-BEFORE_DAYS, 0.7], [5, 0.7], [10, 0.7])).state, 'no_real_change');
  });
  test('the watch ends after six weeks: later passes are not about the action', () => {
    const late = series(...DROPPED, [WATCH_DAYS + 1, 0.74], [WATCH_DAYS + 6, 0.75]);
    assert.deepEqual([check(late, on(WATCH_DAYS)).state, check(late, on(WATCH_DAYS)).final], ['no_clear_pass', false]);
    assert.deepEqual([check(late, on(WATCH_DAYS + 7)).state, check(late, on(WATCH_DAYS + 7)).final], ['no_verdict', true]);
    assert.equal(check(series(...DROPPED, [5, 0.72], [WATCH_DAYS + 1, 0.74]), on(60)).state, 'no_verdict');
    const kept = check(series(...DROPPED, [5, 0.5], [WATCH_DAYS, 0.5], [50, 0.8], [55, 0.8]), on(60));
    assert.deepEqual([kept.state, kept.final, kept.passes], ['still_low', true, 2]);
  });
  test('a reading with no number is not a reading', () => {
    const s = [...series(...DROPPED, [5, 0.72]), { date: at(10), value: null, status: 'ok' }, { date: at(11), value: NaN, status: 'ok' }, { date: 'soon', value: 0.7, status: 'ok' }];
    assert.deepEqual([check(s).state, check(s).passes], ['too_early', 1]);
  });
});

test('never a verdict on fewer than two trusted passes after the action', () => {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const seen = new Set();
  for (let i = 0; i < 4000; i++) {
    // A season that drifts, with a jump now and then, seen every few days or every few weeks.
    const gap = 1 + Math.floor(rnd() * 25);
    const points = [];
    let v = 0.2 + rnd() * 0.6;
    for (let d = -80 + Math.floor(rnd() * 110); d <= 70 - Math.floor(rnd() * 80); d += 1 + Math.floor(rnd() * gap)) {
      v = Math.min(0.95, Math.max(0.05, v + (rnd() - 0.5) * 0.12 + (rnd() < 0.12 ? (rnd() - 0.5) * 0.8 : 0)));
      points.push([d, Number(v.toFixed(3))]);
    }
    const s = series(...points);
    const today = on(Math.floor(rnd() * 70));
    const c = judge(s, ACTED, today, checkSeries);
    seen.add(c.state);
    // As known at the end of the watch: passes after it neither confirm nor throw out one inside it.
    const trusted = checkSeries(s.filter((r) => r.date.slice(0, 10) <= on(WATCH_DAYS)).map(({ date, value }) => ({ date, value })))
      .filter((r) => r.status === 'ok' && r.date.slice(0, 10) > ACTED);
    assert.equal(c.passes, trusted.length);
    if (VERDICTS.includes(c.state)) {
      assert.ok(trusted.length >= 2 && c.before, `${c.state} on ${trusted.length} passes`);
      assert.deepEqual(c.after, trusted.slice(-2).map(({ date, value }) => ({ date, value })));
      assert.equal(!!c.normal, c.state === 'came_back' || c.state === 'still_low');
    } else assert.ok(trusted.length < 2 || !c.before, `${c.state} with ${trusted.length} passes`);
    const w = words(c, ACTED, { today, fromAlert: i % 2 === 0 });
    assert.ok(w.label && w.text && !/undefined|NaN|null|\[object/.test(w.text), w.text);
  }
  assert.deepEqual([...seen].sort(), [...VERDICTS, 'too_early', 'no_clear_pass', 'no_verdict', 'no_baseline'].sort());
});

describe('the words', () => {
  test('say what was measured and that the cause is not known', () => {
    const w = say(series(...DROPPED, [5, 0.72], [10, 0.74]));
    assert.equal(w.label, 'Came back');
    assert.equal(w.text, 'Greenness fell from 0.75 on Jun 1 to 0.46 on Jun 29, before you acted. After, it was 0.72 on Jul 6 and 0.74 on Jul 11: '
      + 'back near where it was. This does not prove your action caused it. New passes can still change this until Aug 12.');
    assert.match(say(series([-20, 0.4], [-3, 0.42], [6, 0.55], [12, 0.6])).text, /When you acted it was not 0\.10 or more below its highest reading of the 60 days before, so this is a rise, not a recovery\. This does not prove your action caused it/);
    assert.match(say(series([-20, 0.7], [-3, 0.7], [6, 0.58], [12, 0.55])).text, /lower\. This does not say why/);
    assert.match(CAVEAT, /coming back does not prove your action worked/);
    assert.match(CAVEAT, /weather and the season/);
  });
  test('a finished verdict no longer says it can change', () => {
    assert.doesNotMatch(say(series(...DROPPED, [5, 0.48], [10, 0.5]), on(50)).text, /can still change/);
    assert.match(say(series(...DROPPED, [5, 0.48], [10, 0.5])).text, /still below where it was\. New passes can still change this until Aug 12\./);
  });
  test('waiting says what is missing and until when', () => {
    assert.deepEqual(say(series(...DROPPED)), { label: 'No clear pass yet', text: 'Greenness was 0.46 on Jun 29, before you acted. No clear pass we trust has followed yet. A verdict needs two by Aug 12.' });
    const one = say(series(...DROPPED, [5, 0.72]));
    assert.equal(one.label, 'Too early to say');
    assert.match(one.text, /One clear pass has followed: 0\.72 on Jul 6\. One is not enough, because haze can look like a change/);
    assert.match(say(series(...DROPPED, [5, 0.2])).text, /The newest pass shows a sharp drop\. It will count once another clear pass agrees\.$/);
    assert.deepEqual(say(series(...DROPPED, [5, 0.72]), on(50)), { label: 'No verdict', text: 'Greenness was 0.46 on Jun 29, before you acted. Fewer than two clear passes followed by Aug 12, so there is no verdict.' });
    assert.deepEqual(say(series()), { label: 'Nothing to compare with', text: 'There is no greenness reading we trust from the 21 days up to Jul 1, so we do not know how green the zone was when you acted.' });
  });
  test('no real change names the size that counts', () => {
    assert.match(say(series([-3, 0.62], [6, 0.6], [12, 0.66])).text, /A difference under 0\.10 is not counted as a change\./);
    assert.equal(REAL, 0.1);
  });
});

describe('what people type', () => {
  test('a date must be a real day', () => {
    assert.deepEqual(['2026-07-01', '2024-02-29'].map(isDay), [true, true]);
    for (const bad of ['2026-02-30', '2026-13-01', '26-07-01', '2026-7-1', '2026-07-01T00:00:00Z', '', null, undefined, 20260701, {}, ['2026-07-01']]) {
      assert.equal(isDay(bad), false, JSON.stringify(bad));
    }
  });
  test('what was done is trimmed, and empty or very long text is refused', () => {
    assert.equal(cleanWhat('  Fixed   the\n pivot '), 'Fixed the pivot');
    assert.equal(cleanWhat('Fixed\u0000the\tpivot\u0007'), 'Fixed the pivot');
    assert.equal(cleanWhat('x'.repeat(MAX_WHAT)).length, MAX_WHAT);
    for (const bad of ['', '   ', 'x'.repeat(MAX_WHAT + 1), 5, null, undefined, {}, ['a']]) assert.equal(cleanWhat(bad), null, JSON.stringify(bad));
  });
  test('the day at the farm, or in UTC when its time zone is not known', () => {
    const evening = new Date('2026-12-04T02:00:00Z');
    assert.deepEqual([dayIn('America/Chicago', evening), dayIn('UTC', evening), dayIn('Not/AZone', evening), dayIn('', evening)],
      ['2026-12-03', '2026-12-04', '2026-12-04', '2026-12-04']);
    assert.deepEqual([plusDays('2026-12-31', 1), plusDays('2026-03-01', -1)], ['2027-01-01', '2026-02-28']);
  });
});

// Found by review, 2026-12-18. Each of these was wrong before.
describe('review fixes', () => {
  test('came back needs a rise of at least 0.10, not only to be near the old level', () => {
    const small = check(series([-30, 0.6], [-3, 0.5], [6, 0.55], [12, 0.56]));
    assert.equal(small.state, 'still_low');
    assert.match(words(small, ACTED, { today: on(12) }).text, /close to where it was, but a rise under 0\.10 is not counted as coming back\./);
    assert.equal(check(series([-30, 0.6], [-3, 0.5], [6, 0.6], [12, 0.61])).state, 'came_back', 'a rise of exactly 0.10 counts');
    assert.equal(check(series([-3, 0.5], [6, 0.55], [12, 0.56])).state, 'no_real_change', 'the same rise with no drop before');
  });
  test('passes that disagree are not called a difference under 0.10', () => {
    const t = say(series([-20, 0.4], [-3, 0.42], [6, 0.47], [12, 0.6])).text;
    assert.match(t, /After, it was 0\.47 on Jul 7 and 0\.60 on Jul 13\. The two passes after do not agree on a change of 0\.10 or more, so it is not counted as one\./);
    assert.doesNotMatch(t, /A difference under/);
    assert.match(say(series([-3, 0.62], [6, 0.6], [12, 0.66])).text, /A difference under 0\.10 is not counted as a change\./);
    const split = say(series(...DROPPED, [5, 0.72], [10, 0.66])).text;
    assert.match(split, /only one of the two is back near where it was, so it is not counted as back\./);
  });
  test('a rise says what was looked at, and never claims a look at nothing', () => {
    const one = check(series([-3, 0.5], [6, 0.62], [12, 0.63]));
    assert.deepEqual([one.state, one.earlier], ['went_up', 0]);
    const t1 = words(one, ACTED, { today: on(12) }).text;
    assert.match(t1, /We have no earlier reading to tell whether it had dropped before you acted, so this is called a rise, not a recovery\./);
    assert.doesNotMatch(t1, /We saw no drop/);
    // A confirmed drop inside the 60 days that had recovered by the day of the action.
    const t2 = say(series([-50, 0.7], [-30, 0.4], [-25, 0.42], [-5, 0.7], [6, 0.82], [12, 0.85])).text;
    assert.match(t2, /When you acted it was not 0\.10 or more below its highest reading of the 60 days before/);
    assert.doesNotMatch(t2, /no drop/);
  });
  test('a final verdict does not change after the watch, and promises nothing', () => {
    const early = check(series(...DROPPED, [5, 0.72], [10, 0.74], [40, 0.4]), on(45));
    const late = check(series(...DROPPED, [5, 0.72], [10, 0.74], [40, 0.4], [50, 0.41]), on(51));
    assert.deepEqual([early.state, early.final, early.held], ['came_back', true, true]);
    assert.deepEqual(late, early, 'a pass after the watch changes nothing');
    const t = words(late, ACTED, { today: on(51) }).text;
    assert.doesNotMatch(t, /can still change|will count/);
    assert.match(t, /The last pass by Aug 12 showed a sharp drop that no other pass confirmed by then, so it is not counted\./);
    // A held drop that a pass long after confirms (or never confirms): still final, still the same.
    const p3 = check(series(...DROPPED, [5, 0.72], [10, 0.74], [40, 0.4], [65, 0.41]), on(70));
    assert.deepEqual([p3.state, p3.final], ['came_back', true]);
    assert.doesNotMatch(words(p3, ACTED, { today: on(70) }).text, /newest pass|will count/);
    // During the watch the same drop is still promised to count once it is agreed.
    assert.match(say(series(...DROPPED, [5, 0.72], [10, 0.74], [40, 0.4]), on(41)).text, /New passes can still change this until Aug 12\. The newest pass shows a sharp drop\. It will count once another clear pass agrees\.$/);
  });
  test('judge needs the platform check, so the watch can be read as it stood', () => {
    assert.throws(() => judge(series(...DROPPED), ACTED, on(12)), TypeError);
  });
  test('an action made by closing an alert says the alert was closed, not that you acted', () => {
    const c = check(series(...DROPPED, [5, 0.72], [10, 0.74]));
    const t = words(c, ACTED, { today: on(12), fromAlert: true }).text;
    assert.match(t, /^Greenness fell from 0\.75 on Jun 1 to 0\.46 on Jun 29, before the alert was closed\./);
    assert.doesNotMatch(t, /before you acted/);
    assert.match(t, /dated the day the alert was closed, which may be later than the work\. If the work was done earlier, an owner or manager can remove it and record the day it was done\.$/);
    assert.match(words(check(series()), ACTED, { fromAlert: true }).text, /when the alert was closed\./);
    assert.match(words(check(series([-3, 0.5], [6, 0.62], [12, 0.63])), ACTED, { fromAlert: true }).text, /dropped before the alert was closed/);
    assert.doesNotMatch(words(c, ACTED, { today: on(12) }).text, /alert/);
  });
  test('dates from another year say the year', () => {
    const old = '2025-07-01';
    const a = (o) => new Date(Date.parse(`${old}T17:00:00Z`) + o * 86_400_000).toISOString();
    const s = checkSeries([[-30, 0.75], [-12, 0.74], [-6, 0.45], [-2, 0.46], [5, 0.72], [10, 0.74]].map(([o, value]) => ({ date: a(o), value })));
    const t = words(judge(s, old, '2026-12-18', checkSeries), old, { today: '2026-12-18' }).text;
    assert.match(t, /^Greenness fell from 0\.75 on Jun 1, 2025 to 0\.46 on Jun 29, 2025, before you acted\. After, it was 0\.72 on Jul 6, 2025 and 0\.74 on Jul 11, 2025: back near/);
    assert.doesNotMatch(say(series(...DROPPED, [5, 0.72], [10, 0.74])).text, /2026/, 'this year needs no year');
  });
  test('came back and then fell again is said, not called still low', () => {
    const c = check(series(...DROPPED, [5, 0.72], [10, 0.74], [25, 0.5], [30, 0.48]), on(31));
    assert.deepEqual([c.state, c.back], ['still_low', { date: at(5), value: 0.72 }]);
    const w = words(c, ACTED, { today: on(31) });
    assert.equal(w.label, 'Low again');
    assert.match(w.text, /It was back near where it was by Jul 6 \(0\.72\)\. After, it was 0\.50 on Jul 26 and 0\.48 on Jul 31: below it again\./);
    assert.equal(check(series(...DROPPED, [5, 0.72], [25, 0.5], [30, 0.48]), on(31)).back, null, 'one pass back is not enough');
  });
  test('text that shows as nothing is refused, and hidden characters are taken out', () => {
    for (const w of ['\u200b', '\u200b\u200b\u200b', '\u2060', '\ufeff', '\u202e', '\u0085', '\u00ad', '\u3164', ' \u200b \u00ad ']) {
      assert.equal(cleanWhat(w), null, JSON.stringify(w));
    }
    assert.equal(cleanWhat('Fixed\u200b the\u202e pivot\u0085now'), 'Fixed the pivot now');
    assert.equal(cleanWhat('Reseeded \u{1F468}\u200d\u{1F33E}'), 'Reseeded \u{1F468}\u200d\u{1F33E}', 'joiners inside emoji are kept');
  });
  test('a long closing note is cut on a word, not thrown away', () => {
    const note = `Replaced the pump. ${'Then checked every nozzle on the east span. '.repeat(8)}`.slice(0, 400);
    const kept = clip(note);
    assert.ok(kept.startsWith('Replaced the pump. Then checked'));
    assert.ok(kept.endsWith('…') && kept.length <= MAX_WHAT && !/\s…$/.test(kept), kept);
    assert.equal(cleanWhat(kept), kept, 'what is kept is something the API would accept');
    assert.equal(clip('Short note'), 'Short note');
    assert.equal(clip('x'.repeat(MAX_WHAT + 50)).length, MAX_WHAT);
    assert.equal(clip('\u{1F33E}'.repeat(200)).at(-1), '…', 'a letter of two code units is never split');
    assert.ok(!/[\ud800-\udbff]…$/.test(clip('\u{1F33E}'.repeat(200))));
    assert.equal(clip('\u200b'), null);
  });
});
