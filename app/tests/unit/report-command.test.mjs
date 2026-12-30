// The morning view's rules: the "since the previous morning" window, the main time zone,
// the order of every list, and that missing stays missing.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMITS, mainZone, previousMorning, validZone, ageOf, byNews, byWaiting, bySoonest, byStaleness, byRecent, compose,
  windowStart, windowOf, zoneWords, zoneName,
} from '../../api/v1/farm/features/report-command/rules.mjs';

const iso = (s) => new Date(s).toISOString();
const DAY = 86_400_000;
const HOUR = 3_600_000;
const mz = (farms) => { const { tz, from } = mainZone(farms); return { tz, from }; };

describe('since the previous morning', () => {
  const cases = [
    // now, time zone, expected start
    ['2026-12-19T13:30:00Z', 'UTC', '2026-12-18T06:00:00Z'],
    ['2026-12-19T00:10:00Z', 'UTC', '2026-12-18T06:00:00Z'],
    ['2026-12-19T23:59:00Z', 'UTC', '2026-12-18T06:00:00Z'],
    // Chicago in winter is UTC-6: 7:30 AM on Dec 19 there → 6:00 AM Dec 18 there.
    ['2026-12-19T13:30:00Z', 'America/Chicago', '2026-12-18T12:00:00Z'],
    // 11 PM on Dec 18 in Chicago is already Dec 19 in UTC; yesterday there is Dec 17.
    ['2026-12-19T05:00:00Z', 'America/Chicago', '2026-12-17T12:00:00Z'],
    // Tokyo is ahead: 1 AM Dec 19 there is still Dec 18 in UTC.
    ['2026-12-18T16:00:00Z', 'Asia/Tokyo', '2026-12-17T21:00:00Z'],
    // Clocks went forward on Mar 8 2026 in the US: the morning before was still standard time.
    ['2026-03-08T13:00:00Z', 'America/Chicago', '2026-03-07T12:00:00Z'],
    // The day after: Mar 8 at 6 AM was already daylight time (UTC-5).
    ['2026-03-09T13:00:00Z', 'America/Chicago', '2026-03-08T11:00:00Z'],
    // Clocks went back on Nov 1 2026: 6 AM that day was standard time again (UTC-6).
    ['2026-11-02T13:00:00Z', 'America/Chicago', '2026-11-01T12:00:00Z'],
    ['2026-11-01T13:00:00Z', 'America/Chicago', '2026-10-31T11:00:00Z'],
  ];
  for (const [now, tz, want] of cases) {
    test(`${now} in ${tz}`, () => assert.equal(previousMorning(new Date(now), tz).toISOString(), iso(want)));
  }
  test('always between 18 and 48 hours back, and always at 6:00 on the local clock', () => {
    for (const tz of ['UTC', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata']) {
      for (let t = Date.parse('2026-01-01T00:00:00Z'); t < Date.parse('2027-01-01T00:00:00Z'); t += 7 * 3_600_000 + 13 * 60_000) {
        const s = previousMorning(new Date(t), tz).getTime();
        const back = (t - s) / 3_600_000;
        assert.ok(back > 18 - 1e-9 && back <= 49, `${tz} ${new Date(t).toISOString()}: ${back} hours`);
        const local = new Date(s).toLocaleTimeString('en-US', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
        assert.equal(local, '06:00', `${tz} ${new Date(t).toISOString()}`);
      }
    }
  });
});

describe('the main time zone', () => {
  test('the one most farms use; a tie goes to the farm added first', () => {
    assert.deepEqual(mz([{ tz: 'America/Denver' }, { tz: 'America/Chicago' }, { tz: 'America/Chicago' }]), { tz: 'America/Chicago', from: 'farms' });
    assert.deepEqual(mz([{ tz: 'America/Denver' }, { tz: 'America/Chicago' }]), { tz: 'America/Denver', from: 'farms' });
  });
  test('UTC is the unset default, so the forecast\'s zone is used instead; nothing known means UTC, said so', () => {
    assert.deepEqual(mz([{ tz: 'UTC', forecastTz: 'America/Chicago' }]), { tz: 'America/Chicago', from: 'farms' });
    assert.deepEqual(mz([{ tz: 'UTC', forecastTz: null }, { tz: 'Etc/UTC' }]), { tz: 'UTC', from: 'utc' });
    assert.deepEqual(mz([]), { tz: 'UTC', from: 'utc' });
  });
  test('a time zone that does not exist is ignored', () => {
    assert.equal(validZone('Mars/Olympus'), false);
    assert.equal(validZone('x'.repeat(100)), false);
    assert.equal(validZone(null), false);
    assert.deepEqual(mz([{ tz: 'Mars/Olympus', forecastTz: 'America/Denver' }]), { tz: 'America/Denver', from: 'farms' });
  });
});

describe('order: what needs action first', () => {
  const a = (farm, status, severity, opened) => ({ farm, status, severity, opened, title: farm });
  test('new alerts: live first, not yet seen first, most severe, newest', () => {
    const rows = [a('closed', 'resolved', 'high', '2026-12-19T05:00:00Z'), a('seen-high', 'ack', 'high', '2026-12-19T05:00:00Z'),
      a('open-med-new', 'open', 'medium', '2026-12-19T06:00:00Z'), a('open-med-old', 'open', 'medium', '2026-12-18T09:00:00Z'), a('open-high', 'open', 'high', '2026-12-18T07:00:00Z')];
    assert.deepEqual(rows.sort(byNews).map((r) => r.farm), ['open-high', 'open-med-new', 'open-med-old', 'seen-high', 'closed']);
  });
  test('open alerts: not yet seen first, most severe, waiting longest', () => {
    const rows = [a('seen-old', 'ack', 'high', '2026-11-01T00:00:00Z'), a('med-old', 'open', 'medium', '2026-11-01T00:00:00Z'),
      a('high-new', 'open', 'high', '2026-12-10T00:00:00Z'), a('high-old', 'open', 'high', '2026-12-01T00:00:00Z')];
    assert.deepEqual(rows.sort(byWaiting).map((r) => r.farm), ['high-old', 'high-new', 'med-old', 'seen-old']);
  });
  test('weather: under way or soonest first; an unknown start counts as now', () => {
    const now = Date.parse('2026-12-19T12:00:00Z');
    const w = (farm, start, severity = 'medium') => ({ farm, start, severity, end: null });
    const rows = [w('later', '2026-12-21T00:00:00Z'), w('tomorrow', '2026-12-20T00:00:00Z'), w('tomorrow-high', '2026-12-20T00:00:00Z', 'high'), w('unknown', null), w('started', '2026-12-19T00:00:00Z')];
    assert.deepEqual(rows.sort(bySoonest(now)).map((r) => r.farm), ['started', 'unknown', 'tomorrow-high', 'tomorrow', 'later']);
  });
  test('readings: never read first, then the oldest; failed scans: newest first', () => {
    const r = (farm, newest) => ({ farm, newest });
    assert.deepEqual([r('b', '2026-11-20T00:00:00Z'), r('z-none', null), r('a', '2026-10-01T00:00:00Z'), r('a-none', null)].sort(byStaleness).map((x) => x.farm), ['a-none', 'z-none', 'a', 'b']);
    const s = (farm, at) => ({ farm, at });
    assert.deepEqual([s('old', '2026-12-19T01:00:00Z'), s('new', '2026-12-19T09:00:00Z')].sort(byRecent).map((x) => x.farm), ['new', 'old']);
  });
  test('how long open: under a day, a day to a week, more than a week', () => {
    const now = Date.parse('2026-12-19T12:00:00Z');
    assert.equal(ageOf(new Date(now - 23 * 3_600_000).toISOString(), now), 'under_day');
    assert.equal(ageOf(new Date(now - DAY).toISOString(), now), 'over_day');
    assert.equal(ageOf(new Date(now - 7 * DAY).toISOString(), now), 'over_day');
    assert.equal(ageOf(new Date(now - 7 * DAY - 1).toISOString(), now), 'over_week');
  });
});

describe('compose', () => {
  const now = Date.parse('2026-12-19T13:30:00Z');   // 7:30 AM in Chicago
  const farm = (id, name, over = {}) => ({ id, name, tz: 'America/Chicago', forecastTz: null, zones: 1, newest: iso(now - 3 * DAY), cropOn: true, alertsOn: true, weatherOn: true, forecast: 'fresh', ...over });
  const alert = (farmId, over = {}) => ({ farmId, category: 'greenness-drop', severity: 'medium', status: 'open', title: 'North field lost greenness', opened: iso(now - 2 * 3_600_000), start: null, end: null, ...over });
  const base = () => ({
    account: 'Demo', capped: false, limit: 500,
    farms: [farm('f1', 'Home'), farm('f2', 'River', { newest: iso(now - 30 * DAY) }), farm('f3', 'Bare', { zones: 0, newest: null }), farm('f4', 'Never', { newest: null })],
    alerts: [
      alert('f1'),                                                                           // new, open
      alert('f2', { opened: iso(now - 10 * DAY), severity: 'high' }),                         // open more than a week
      alert('f1', { opened: iso(now - 3 * DAY), status: 'ack' }),                             // open, seen
      alert('f2', { opened: iso(now - 20 * 3_600_000), status: 'resolved' }),                  // new (since 6 AM yesterday), closed
      alert('f2', { opened: iso(now - 26 * 3_600_000) }),                                     // before the window: 5:30 AM yesterday
      alert('f1', { category: 'frost', title: 'Frost forecast', start: iso(now + DAY), end: iso(now + DAY + 6 * 3_600_000), opened: iso(now - 3 * DAY) }),
      alert('f2', { category: 'wind', title: 'Strong gusts', start: iso(now + 5 * DAY), end: iso(now + 6 * DAY), opened: iso(now - 2 * DAY) }),   // too far ahead
      alert('f2', { category: 'heat', title: 'Heat', start: iso(now - 2 * DAY), end: iso(now - DAY), opened: iso(now - 3 * DAY) }),          // over
    ],
    scans: [{ farmId: 'f2', scan: 'Crop-health scan', at: iso(now - 3_600_000) }, { farmId: 'f1', scan: 'Crop-health scan', at: iso(now - 30 * 3_600_000) }],
  });

  test('every list, in order, with counts at the top', () => {
    const b = compose(base(), { now });
    assert.deepEqual([b.tz, b.tz_from, b.since], ['America/Chicago', 'farms', '2026-12-18T12:00:00.000Z']);
    assert.deepEqual(b.counts, { new_alerts: 2, weather: 1, open_alerts: 4, failed_scans: 1, no_recent_reading: 2, no_zones: 1 });
    assert.deepEqual(b.new_alerts.map((a) => [a.farm, a.status]), [['Home', 'open'], ['River', 'resolved']]);
    assert.deepEqual(b.open_alerts.map((g) => [g.age, g.alerts.map((a) => `${a.farm}:${a.status}`)]),
      [['over_week', ['River:open']], ['over_day', ['River:open', 'Home:ack']], ['under_day', ['Home:open']]]);
    assert.deepEqual(b.weather.map((w) => [w.farm, w.warnings.map((x) => x.title)]), [['Home', ['Frost forecast']]]);
    assert.deepEqual(b.failed_scans.map((s) => s.farm), ['River']);
    assert.deepEqual(b.no_recent_reading.map((f) => [f.farm, f.days]), [['Never', null], ['River', 30]]);
    assert.deepEqual(b.no_zones.map((f) => f.farm), ['Bare']);
    assert.equal(b.highlights[0], '2 new crop or weather alerts since Dec 18, 6:00 AM CST.');
  });
  test('no ids unless asked for; asked for, each line carries its farm', () => {
    assert.ok(!JSON.stringify(compose(base(), { now })).includes('"farm_id"'));
    const b = compose(base(), { now, ids: true });
    assert.equal(b.new_alerts[0].farm_id, 'f1');
    assert.equal(b.weather[0].farm_id, 'f1');
    assert.equal(b.no_zones[0].farm_id, 'f3');
  });
  test('only what the plan gives for each farm, and the rest said to be missing', () => {
    const g = base();
    g.farms[1] = { ...g.farms[1], alertsOn: false, cropOn: false };
    g.farms[0] = { ...g.farms[0], weatherOn: false };
    const b = compose(g, { now });
    assert.ok(b.new_alerts.every((a) => a.farm !== 'River'));
    assert.equal(b.counts.weather, 0);
    assert.deepEqual(b.no_recent_reading.map((f) => f.farm), ['Never']);
    assert.ok(b.missing.some((m) => m.includes('Satellite readings are not part of your plan for River')));
    assert.ok(b.missing.some((m) => m.includes('Weather warnings are not part of your plan for Home')));
  });
  test('alerts of kinds this view does not know are left out', () => {
    const g = base(); g.alerts = [alert('f1', { category: 'something-else' })];
    assert.equal(compose(g, { now }).counts.new_alerts, 0);
  });
  test('nothing to say is said plainly; no farms is no report; no time zone is UTC, said', () => {
    const g = { account: null, capped: false, limit: 500, farms: [farm('f1', 'Home', { tz: 'UTC' })], alerts: [], scans: [] };
    const b = compose(g, { now });
    assert.deepEqual(Object.values(b.counts), [0, 0, 0, 0, 0, 0]);
    assert.equal(b.tz_from, 'utc');
    assert.equal(b.since, '2026-12-18T06:00:00.000Z');
    assert.ok(b.method[0].includes('UTC, because none of your farms has a time zone set'));
    assert.equal(b.highlights[0], 'No new crop or weather alerts since Dec 18, 6:00 AM UTC.');
    assert.equal(compose({ ...g, farms: [] }, { now }), null);
  });
  test('forecasts we lack are named, and a warning with no dates stays listed without invented ones', () => {
    const g = base();
    g.farms[1] = { ...g.farms[1], forecast: 'unsupported' };
    g.farms[2] = { ...g.farms[2], forecast: 'old' };
    g.alerts = [alert('f1', { category: 'rain', title: 'Heavy rain', start: 'soon', end: null })];
    const b = compose(g, { now });
    assert.deepEqual(b.weather[0].warnings, [{ title: 'Heavy rain', severity: 'medium', start: null, end: null }]);
    assert.ok(b.missing.some((m) => m.startsWith('No weather warnings for River')));
    assert.ok(b.missing.some((m) => m.startsWith('Weather warnings have stopped for Bare')));
    g.farms[2] = { ...g.farms[2], forecast: 'none' };
    const c = compose(g, { now });
    assert.ok(c.missing.some((m) => m.startsWith('We have no forecast yet for Bare')), 'never had a forecast: not "stopped"');
    assert.ok(!c.missing.some((m) => m.includes('stopped for Bare')));
  });
  test('long lists are cut, counts stay whole, and the cut is said', () => {
    const g = base();
    g.alerts = Array.from({ length: LIMITS.listed + 5 }, (_, i) => alert('f1', { opened: iso(now - i * 60_000) }));
    const b = compose(g, { now });
    assert.equal(b.counts.new_alerts, LIMITS.listed + 5);
    assert.equal(b.new_alerts.length, LIMITS.listed);
    assert.ok(b.missing.some((m) => m.startsWith(`Only the first ${LIMITS.listed} new alerts`)));
  });
  test('no scores, risk figures or money anywhere', () => {
    const { method, ...rest } = compose(base(), { now });
    assert.doesNotMatch(JSON.stringify(rest), /\$|score|risk|usd|dollar/i);
  });

  // --- review fixes ---------------------------------------------------------------------
  test('no current forecast anywhere: weather is not checked, never "no weather warnings"', () => {
    const g = base();
    g.farms = g.farms.map((f) => ({ ...f, forecast: 'old' }));
    g.alerts = g.alerts.filter((a) => a.category !== 'frost');
    const b = compose(g, { now });
    assert.equal(b.counts.weather, null);
    assert.equal(b.highlights[1], 'Weather warnings are not checked: we hold no current forecast for any of your farms.');
    assert.ok(!b.highlights.join(' ').includes('No weather warnings'));
    g.farms = g.farms.map((f) => ({ ...f, weatherOn: false }));
    const c = compose(g, { now });
    assert.equal(c.counts.weather, null);
    assert.equal(c.highlights[1], 'Weather warnings are not checked: they are not part of your plan.');
  });
  test('some farms with a current forecast: "no warnings" is said only for them, the rest named', () => {
    const g = base();
    g.alerts = g.alerts.filter((a) => a.category !== 'frost');
    g.farms[1] = { ...g.farms[1], forecast: 'old' };
    g.farms[2] = { ...g.farms[2], forecast: 'none' };
    const b = compose(g, { now });
    assert.equal(b.counts.weather, 0);
    assert.equal(b.highlights[1], 'No weather warnings for the next 3 days on the 2 farms with a current forecast; not checked for River, Bare.');
    g.farms = g.farms.map((f) => ({ ...f, forecast: 'fresh' }));
    assert.equal(compose(g, { now }).highlights[1], 'No weather warnings for the next 3 days.');
  });
  test('the words say which alerts are covered: crop and weather only', () => {
    const g = base(); g.alerts = [];
    const b = compose(g, { now });
    assert.match(b.highlights[0], /^No new crop or weather alerts since /);
    assert.equal(b.highlights[2], 'No crop alerts are open.');
    assert.ok(!b.highlights.includes('No alerts are open.'));
    assert.ok(b.missing.some((m) => m.startsWith('Alerts made by other features')));
    const c = compose(base(), { now });
    assert.match(c.highlights[0], /^2 new crop or weather alerts since /);
    assert.match(c.highlights[2], /^4 crop alerts still open, 1 of them for more than a week\.$/);
    g.farms = g.farms.map((f) => ({ ...f, alertsOn: false }));
    const d = compose(g, { now });
    assert.equal(d.counts.open_alerts, null, 'not in the plan: not checked, not zero');
    assert.equal(d.highlights[2], 'Crop alerts are not checked: they are not part of your plan.');
    assert.match(d.highlights[0], /^No new weather alerts since /);
  });
  test('readings: none checked is said, not "every farm has a reading"', () => {
    const g = base(); g.farms = g.farms.map((f) => ({ ...f, cropOn: false }));
    const b = compose(g, { now });
    assert.equal(b.counts.no_recent_reading, null);
    assert.match(b.highlights[4], /^Satellite readings are not checked/);
  });
  test('more alerts than are read: counts are "at least" and the cut is said', () => {
    const g = { ...base(), alertsCapped: true, alertLimit: 5000 };
    const b = compose(g, { now });
    assert.equal(b.alerts_capped, true);
    assert.match(b.highlights[0], /^At least 2 new crop or weather alerts/);
    assert.ok(b.missing.some((m) => m.startsWith('There are more than 5,000 crop and weather alerts.')));
    assert.ok(!b.missing.some((m) => m.includes('are counted') && m.includes('alerts')));
  });
  test('the time zone is named in words and says how many farms it stands for', () => {
    const g = base();
    g.farms = [farm('f1', 'Home'), farm('f2', 'River', { tz: 'UTC' }), farm('f3', 'Bare', { tz: 'UTC' })];
    const b = compose(g, { now });
    assert.equal(b.zone_words, 'Central Standard Time, the time zone of 1 of your 3 farms (2 farms have no time zone set)');
    assert.ok(b.method[0].includes('Central Standard Time, the time zone of 1 of your 3 farms'));
    assert.ok(!b.method[0].includes('most of your farms'));
    assert.equal(zoneWords(mainZone([farm('a', 'A'), farm('b', 'B')]), now), 'Central Standard Time, the time zone of all 2 of your farms');
    assert.equal(zoneWords(mainZone([farm('a', 'A')]), now), 'Central Standard Time, the time zone of your farm');
    assert.equal(zoneName('America/Chicago', Date.parse('2026-07-01T12:00:00Z')), 'Central Daylight Time');
  });
});

describe('a daily schedule: no alert falls between two mornings', () => {
  test('two runs at 05:00: the second starts where the first ended', () => {
    const farms = [{ tz: 'UTC' }];
    const first = Date.parse('2026-12-18T05:00:00Z');
    const second = Date.parse('2026-12-19T05:00:00Z');
    const w1 = windowOf(farms, null, first);
    assert.equal(w1.since.toISOString(), '2026-12-17T06:00:00.000Z');
    const w2 = windowOf(farms, new Date(first).toISOString(), second);
    assert.deepEqual([w2.since.getTime(), w2.from], [first, 'last_report'], 'the 05:00 to 06:00 hour is covered');
  });
  test('a run after 6:00 keeps the previous morning; a last report too old is not followed', () => {
    const morning = new Date('2026-12-18T06:00:00Z');
    const now = Date.parse('2026-12-19T07:00:00Z');
    assert.equal(windowStart(morning, '2026-12-18T07:00:00Z', now).from, 'morning');
    assert.equal(windowStart(morning, '2026-12-10T05:00:00Z', now).from, 'morning');
    assert.equal(windowStart(morning, null, now).from, 'morning');
    assert.equal(windowStart(morning, 'nonsense', now).from, 'morning');
    assert.equal(windowStart(morning, new Date(now - (LIMITS.reachHours - 1) * HOUR).toISOString(), now).from, 'last_report');
  });
  test('compose words a window that starts at the last report', () => {
    const now = Date.parse('2026-12-19T11:00:00Z');   // 5:00 AM in Chicago
    const prev = '2026-12-18T11:00:00.000Z';
    const b = compose({ account: null, capped: false, limit: 500, farms: [{ id: 'f', name: 'F', tz: 'America/Chicago', zones: 1, newest: null, cropOn: true, alertsOn: true, weatherOn: true, forecast: 'fresh' }], alerts: [], scans: [], previous: prev }, { now });
    assert.deepEqual([b.since, b.since_from], [prev, 'last_report']);
    assert.match(b.method[0], /when the last scheduled report was made/);
  });
});
