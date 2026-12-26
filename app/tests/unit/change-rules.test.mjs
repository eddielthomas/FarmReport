import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { checkSeries } from '../../api/v1/farm/crop-series.mjs';
import { findChange, findRecovery, describe as words, levelFromIntent } from '../../api/v1/farm/change-rules.mjs';

const T0 = Date.parse('2026-06-30T17:00:00Z');
const at = (ago) => new Date(T0 - ago * 86_400_000).toISOString();
const now = at(0);
// [days ago, value], …
const series = (...p) => checkSeries(p.map(([ago, value]) => ({ date: at(ago), value })));
const find = (s, rule = {}, opts = {}) => findChange(s, { level: 'normal', minimum: null, ...rule }, { now, ...opts });

describe('finding a drop', () => {
  test('two clear passes that agree', () => {
    const c = find(series([20, 0.74], [12, 0.75], [6, 0.5], [1, 0.52]));
    assert.deepEqual([c.kind, c.before.value, c.first.value, c.second.value], ['greenness-drop', 0.75, 0.5, 0.52]);
  });
  test('one low pass is not enough, however low', () => assert.equal(find(series([12, 0.75], [6, 0.74], [1, 0.1])), null));
  test('haze that bounced back is not a drop', () => assert.equal(find(series([12, 0.75], [6, 0.4], [1, 0.74])), null));
  test('a drop that keeps going still counts as agreement', () => assert.ok(find(series([12, 0.8], [6, 0.55], [1, 0.35]))));
  test('a slow slide adds up', () => assert.ok(find(series([30, 0.8], [24, 0.76], [18, 0.71], [12, 0.67], [6, 0.64], [1, 0.62]))));
  test('the milder of the two passes decides', () => assert.equal(find(series([12, 0.75], [6, 0.64], [1, 0.58])), null));
  test('exactly at the limit counts', () => assert.ok(find(series([12, 0.7], [6, 0.55], [1, 0.55]))));
  test('old news is not an alert', () => assert.equal(find(series([50, 0.75], [30, 0.5], [25, 0.5])), null));
  test('passes too far apart do not confirm each other', () => assert.equal(find(series([40, 0.75], [30, 0.5], [2, 0.5])), null));
  test('too little history says nothing', () => {
    assert.equal(find(series()), null); assert.equal(find(series([1, 0.2])), null); assert.equal(find(series([6, 0.2], [1, 0.2])), null);
  });
  test('each level', () => {
    const s = series([12, 0.75], [6, 0.63], [1, 0.63]);
    assert.deepEqual(['off', 'big', 'normal', 'small'].map((level) => !!find(s, { level })), [false, false, false, true]);
  });
  test('only readings after `since` can be the starting point', () => {
    const s = series([20, 0.75], [6, 0.5], [1, 0.5]);
    assert.ok(find(s)); assert.equal(find(s, {}, { since: at(10) }), null);
  });
  test('a minimum: crossing it counts, always having been under it does not', () => {
    assert.equal(find(series([12, 0.45], [6, 0.38], [1, 0.37]), { minimum: 0.4 }).kind, 'below-minimum');
    assert.equal(find(series([12, 0.2], [6, 0.19], [1, 0.2]), { minimum: 0.4 }), null);
  });
});

describe('recovering', () => {
  const s = [[12, 0.75], [6, 0.5], [5, 0.5]];
  const c = { ...find(series(...s)) };
  test('two good passes after the drop', () => assert.equal(findRecovery(series(...s, [3, 0.7], [1, 0.72]), c), at(3)));
  test('one is not enough, and halfway is not back', () => {
    assert.equal(findRecovery(series(...s, [1, 0.72]), c), null);
    assert.equal(findRecovery(series(...s, [3, 0.6], [1, 0.61]), c), null);
  });
});

test('the words say what was measured and that the cause is unknown', () => {
  const w = words('North field', find(series([12, 0.75], [6, 0.5], [1, 0.45])));
  assert.equal(w.title, 'North field lost greenness');
  assert.match(w.summary, /0\.75 on Jun 18 to 0\.50 on Jun 24.*Jun 29 agreed \(0\.45\)/);
  assert.match(w.summary, /ripening at the end of its season, harvest, mowing/);
  assert.equal(w.severity, 'high');
});
test('the setting chosen when drawing the zone is the starting rule', () =>
  assert.deepEqual([{ alertSensitivity: 'high' }, { alertSensitivity: 'low' }, {}, null].map(levelFromIntent), ['small', 'big', 'normal', 'normal']));

test('a live server without an email account never claims an email was sent', () => {
  const run = (NODE_ENV) => JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e',
    `const { sendOnce } = await import('./api/v1/email/send.mjs'); const r = await sendOnce({ to: 'a@example.com', subject: 's', html: '', text: '' }); console.log('\\n' + JSON.stringify(r));`],
  { encoding: 'utf8', env: { ...process.env, RESEND_API_KEY: '', EMAIL_RESEND_DISABLED: '', NODE_ENV } }).stdout.trim().split('\n').at(-1));
  assert.deepEqual(run('production'), { ok: false, error: 'email_not_configured', transient: true });
  assert.equal(run('development').dev, true);
});
