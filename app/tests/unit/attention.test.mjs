// The attention rule: a level in words and the reasons in words, from four kinds of fact.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkSeries } from '../../api/v1/farm/crop-series.mjs';
import { LEVELS, WORDS, LIMITS, readingFacts, fieldLevel, farmLevel, assess, byUrgency, tally, rollUp, gaps, METHOD, heldBack, warningText }
  from '../../api/v1/farm/features/attention/rules.mjs';
import { compose, summaryOf, FIELDS_LISTED } from '../../api/v1/farm/features/attention/report.mjs';

const T0 = Date.parse('2026-12-18T17:00:00Z');
const at = (ago) => new Date(T0 - ago * 86_400_000).toISOString();
const now = at(0);
// [days ago, value], …
const series = (...p) => checkSeries(p.map(([ago, value]) => ({ date: at(ago), value })));
const field = (points, alerts = [], opts = {}) => fieldLevel({ ...readingFacts(series(...points)), alerts }, { now, ...opts });
const dropAlert = (over = {}) => ({ category: 'greenness-drop', severity: 'medium', title: 'North field lost greenness', raised: at(2),
  evidence: { kind: 'greenness-drop', threshold: 0.15, before: { date: at(20), value: 0.75 }, first: { date: at(6), value: 0.5 }, second: { date: at(1), value: 0.52 } }, ...over });
const warning = (over = {}) => ({ category: 'frost', severity: 'medium', title: 'Frost forecast, tomorrow', raised: at(0), ends: at(-2),
  evidence: { kind: 'frost', start: '2026-12-19T10:00:00Z', end: '2026-12-19T15:00:00Z' }, tz: 'America/Chicago', ...over });

describe('what is read from a field\'s readings', () => {
  test('the newest trusted reading, and the highest in the five weeks before it', () => {
    const f = readingFacts(series([50, 0.9], [30, 0.7], [20, 0.74], [3, 0.66]));
    assert.deepEqual([f.latest.value, f.before.value, f.pending], [0.66, 0.74, null], 'the reading from 47 days before is too old to compare with');
  });
  test('a sharp drop on the newest pass waits for a second pass', () => {
    const f = readingFacts(series([10, 0.7], [2, 0.4]));
    assert.deepEqual([f.latest.value, f.before, f.pending.value], [0.7, null, 0.4]);
  });
  test('haze that bounced back is neither trusted nor waited for', () => {
    const f = readingFacts(series([12, 0.7], [6, 0.4], [1, 0.69]));
    assert.deepEqual([f.latest.value, f.before.value, f.pending], [0.69, 0.7, null]);
  });
  test('no readings', () => assert.deepEqual(readingFacts([]), { latest: null, before: null, pending: null }));
});

describe('one field', () => {
  test('steady: a recent reading and no fall worth counting, said with its numbers', () => {
    const r = field([[20, 0.7], [3, 0.66]]);
    assert.deepEqual([r.level, r.drop], ['steady', 0.04]);
    assert.match(r.reasons.join(' '), /Greenness was 0\.66 on Dec 15\. That is 0\.04 below its highest in the five weeks before/);
  });
  test('steady when it rose', () => {
    const r = field([[20, 0.6], [3, 0.7]]);
    assert.deepEqual([r.level, r.drop], ['steady', 0]);
    assert.match(r.reasons[0], /No clear pass in the five weeks before was higher/);
  });
  test('watch: a fall of 0.10 or more with no open alert; exactly at the limit counts', () => {
    const slide = [[20, 0.7], [14, 0.66], [8, 0.62], [3, 0.58]];
    assert.deepEqual([field(slide).level, field(slide).drop], ['watch', 0.12]);
    assert.match(field(slide).reasons[0], /Greenness fell 0\.12, from 0\.70 on Nov 28 to 0\.58 on Dec 15\./);
    assert.equal(field([[20, 0.7], [14, 0.65], [3, 0.6]]).level, 'watch');
    assert.equal(field([[20, 0.7], [14, 0.65], [3, 0.61]]).level, 'steady');
  });
  test('a big confirmed fall needs attention by itself, also when crop alerts are on and none is open yet', () => {
    const big = [[20, 0.8], [8, 0.5], [3, 0.5]];
    const bare = field(big, [], { alertsOn: false });
    assert.equal(bare.level, 'needs_attention');
    assert.doesNotMatch(bare.reasons[0], /alert/i, 'where alerts are not available, alerts are not mentioned');
    const on = field(big, [], { alertsOn: true });
    assert.deepEqual([on.level, on.drop], ['needs_attention', 0.3], 'the size of the fall counts: 0.30 is not the same as 0.10');
    assert.match(on.reasons[0], /fell 0\.30.*No alert has been raised for it yet\.$/);
    assert.doesNotMatch(on.reasons[0], /rule/, 'it does not claim the field\'s rule let the fall pass');
    // The reviewer's case: 0.85 to 0.33 is a fall of 0.52.
    const deep = field([[20, 0.85], [8, 0.35], [3, 0.33]], [], { alertsOn: true });
    assert.deepEqual([deep.level, deep.drop], ['needs_attention', 0.52]);
    const small = field([[20, 0.7], [14, 0.66], [8, 0.62], [3, 0.58]], [], { alertsOn: true });
    assert.deepEqual([small.level, small.reasons[0].endsWith('No alert is open for it.')], ['watch', true], 'a smaller fall is one to watch');
  });
  test('a big fall is one to watch only when the customer told us to hold back on that field, and the reason says which', () => {
    const big = [[20, 0.8], [8, 0.5], [3, 0.5]];
    const opts = (extra) => fieldLevel({ ...readingFacts(series(...big)), alerts: [], ...extra }, { now, alertsOn: true });
    assert.deepEqual([opts({ rule: { off: true, quietUntil: null } }).level, opts({ rule: { off: true, quietUntil: null } }).reasons[0].endsWith('Alerts are switched off for this field.')], ['watch', true]);
    const quiet = opts({ rule: { off: false, quietUntil: '2026-12-01' } });
    assert.deepEqual([quiet.level, quiet.reasons[0].endsWith('This field was set to stay quiet until Dec 1.')], ['watch', true]);
    assert.equal(opts({ rule: { off: false, quietUntil: '2026-11-20' } }).level, 'needs_attention', 'quiet days that ended before the fall began do not cover it');
    const closed = opts({ closedAt: at(1) });
    assert.deepEqual([closed.level, closed.reasons[0].endsWith('An alert for it was closed on Dec 17.')], ['watch', true]);
    assert.equal(opts({ closedAt: at(30) }).level, 'needs_attention', 'an alert closed before the fall began does not cover it');
    assert.equal(fieldLevel({ ...readingFacts(series(...big)), alerts: [], rule: { off: true } }, { now, alertsOn: false }).level, 'needs_attention', 'without alerts, rules do not hold a fall back');
    assert.equal(heldBack({}, at(20)), null); assert.equal(heldBack(undefined, at(20)), null);
  });
  test('an open alert needs attention, with what it measured, and the fall is not told twice', () => {
    const r = field([[20, 0.75], [6, 0.5], [1, 0.52]], [dropAlert()], { alertsOn: true });
    assert.deepEqual([r.level, r.drop, r.reasons.length], ['needs_attention', 0.23, 1]);
    assert.equal(r.reasons[0], 'Open alert since Dec 16: greenness fell 0.23, from 0.75 to 0.52. Two clear passes agree.');
  });
  test('an alert for falling under the field\'s minimum says so', () => {
    const a = dropAlert({ category: 'below-minimum', evidence: { kind: 'below-minimum', threshold: 0.4, before: { value: 0.45 }, first: { value: 0.38 }, second: { value: 0.37 } } });
    assert.match(field([[1, 0.37]], [a]).reasons[0], /fell to 0\.38, below your minimum of 0\.40/);
  });
  test('an alert whose record holds no numbers is told by its title, and no fall is made up', () => {
    for (const evidence of [undefined, null, [], {}, { before: { value: '0.7' } }]) {
      const r = field([], [dropAlert({ evidence, title: 'North field lost greenness.' })]);
      assert.deepEqual([r.level, r.drop, r.reasons[0]], ['needs_attention', null, 'Open alert since Dec 16: North field lost greenness.']);
    }
  });
  test('a sharp drop that is not confirmed yet is something to watch, not a fall', () => {
    const r = field([[20, 0.7], [10, 0.71], [2, 0.4]]);
    assert.deepEqual([r.level, r.drop], ['watch', 0]);
    assert.match(r.reasons.join(' '), /The pass on Dec 16 shows a sharp drop, from 0\.71 to 0\.40\. It is not counted until a second clear pass agrees/);
  });
  test('no recent reading: the newest is too old, however far it fell before', () => {
    const r = field([[60, 0.8], [40, 0.5], [30, 0.5]]);
    assert.deepEqual([r.level, r.drop], ['no_recent_reading', null]);
    assert.equal(r.reasons[0], 'The newest clear reading is 30 days old (Nov 18).');
    assert.equal(field([[30, 0.7], [LIMITS.staleDays, 0.7]]).level, 'steady', 'the last day still counts');
    assert.equal(field([[30, 0.7], [LIMITS.staleDays + 1, 0.7]]).level, 'no_recent_reading');
  });
  test('no reading at all, and why', () => {
    assert.deepEqual(field([]), { level: 'no_recent_reading', reasons: ['No clear satellite reading in the last 120 days.'], drop: null });
    assert.deepEqual(field([], [], { cropOn: false }).reasons, ['Greenness readings are not available for this farm.']);
  });
  test('one reading says where a field is, not whether it moved: that is not called steady', () => {
    const r = field([[60, 0.7], [3, 0.66]]);
    assert.deepEqual([r.level, r.drop], ['no_recent_reading', null]);
    assert.match(r.reasons[0], /Greenness was 0\.66 on Dec 15\. There is no other clear reading in the five weeks before it/);
  });
  test('an open alert on a field with no recent reading still needs attention, and both are said', () => {
    const r = field([[40, 0.5]], [dropAlert()]);
    assert.equal(r.level, 'needs_attention'); assert.match(r.reasons[1], /40 days old/);
  });
});

describe('one farm', () => {
  const f = (name, level, drop = null, reasons = [`${name} reason.`]) => ({ name, level, drop, reasons });
  const farm = (fields, alerts = [], opts = {}) => farmLevel({ fields, alerts, ...opts }, { now });

  test('the most pressing field decides, and the reasons name the fields', () => {
    const r = farm([f('East', 'steady'), f('North', 'needs_attention', 0.3), f('West', 'watch', 0.12), f('South', 'no_recent_reading')]);
    assert.deepEqual([r.level, r.drop], ['needs_attention', 0.3]);
    assert.deepEqual(r.reasons, ['North: North reason.', 'West: West reason.', '1 other field has no recent reading.']);
  });
  test('weather warnings: watch, or needs attention when serious; one whose time has passed is not counted', () => {
    assert.deepEqual([farm([f('East', 'steady')], [warning()]).level, farm([f('East', 'steady')], [warning()]).reasons], ['watch', ['Weather warning: Frost forecast for Dec 19.']]);
    const serious = farm([], [warning({ severity: 'high', title: 'Freeze forecast, tomorrow' })]);
    assert.deepEqual([serious.level, serious.wide, serious.warnings], ['needs_attention', ['Serious weather warning: Freeze forecast for Dec 19.'], 1]);
    const over = farm([f('East', 'steady', 0.02)], [warning({ ends: at(1) })]);
    assert.deepEqual([over.level, over.warnings, over.wide, over.drop], ['steady', 0, [], 0.02]);
    const dark = farm([f('East', 'no_recent_reading')], [warning()], { cropOn: false });
    assert.deepEqual([dark.level, dark.reasons, dark.drop], ['watch', ['Weather warning: Frost forecast for Dec 19.'], null], 'unread fields are not blamed on cloud when readings are not available');
  });
  test('a stored warning gives its days as dates, never "tomorrow" or a weekday', () => {
    const w = (over) => warningText({ ...warning(), ...over });
    assert.equal(w({}), 'Frost forecast for Dec 19');
    assert.equal(w({ evidence: { start: '2026-12-19T10:00:00Z', end: '2026-12-21T13:00:00Z' } }), 'Frost forecast for Dec 19 to Dec 21');
    assert.equal(w({ tz: null, evidence: { start: '2026-12-20T03:00:00Z', end: '2026-12-20T06:00:00Z' } }), 'Frost forecast for Dec 20 (UTC)', 'no time zone known: UTC, and it says so');
    assert.equal(w({ evidence: { start: '2026-12-20T03:00:00Z', end: '2026-12-20T06:00:00Z' } }), 'Frost forecast for Dec 19', 'in the farm\'s own time zone: 9 pm on the 19th in Chicago');
    assert.equal(w({ category: 'rain', title: 'Heavy rain forecast, Sat, Dec 19', evidence: { start: '2026-12-19T10:00:00Z', end: '2026-12-20T11:00:00Z' } }), 'Heavy rain forecast for Dec 19');
    assert.equal(w({ tz: 'Not/AZone' }), 'Frost forecast for Dec 19 (UTC)');
    assert.equal(w({ evidence: null, title: 'Frost forecast, tomorrow' }), 'Frost forecast', 'no dates held: no day at all, rather than a wrong one');
    for (const t of [w({}), w({ evidence: {} })]) assert.doesNotMatch(t, /tomorrow|today|Mon|Tue|Wed|Thu|Fri|Sat|Sun/);
  });
  test('a crop alert whose field is gone still counts for the farm', () => {
    const r = farm([f('East', 'steady')], [dropAlert()]);
    assert.deepEqual([r.level, r.wide], ['needs_attention', ['Open alert since Dec 16: North field lost greenness.']]);
  });
  test('steady: says how many fields, and how many could not be read', () => {
    assert.match(farm([f('A', 'steady'), f('B', 'steady'), f('C', 'steady')]).reasons[0], /^All 3 fields have a recent clear reading, and none fell by 0\.10 or more\.$/);
    const mixed = farm([f('A', 'steady'), f('B', 'steady'), f('C', 'no_recent_reading')]);
    assert.equal(mixed.level, 'steady', 'the farm has a recent reading');
    assert.match(mixed.reasons[0], /^2 of 3 fields .* 1 has no recent reading\.$/);
    assert.deepEqual(farm([f('A', 'steady', 0.02, ['Greenness was 0.66.'])]).reasons, ['A: Greenness was 0.66.']);
  });
  test('no recent reading: when no field has one, when there are no fields, when readings are not available', () => {
    assert.deepEqual([farm([f('A', 'no_recent_reading'), f('B', 'no_recent_reading')]).level, farm([f('A', 'no_recent_reading'), f('B', 'no_recent_reading')]).reasons],
      ['no_recent_reading', ['None of its 2 fields has a clear reading recent enough to compare.']]);
    assert.deepEqual(farm([]).reasons, ['No fields are drawn on this farm yet, so nothing is measured.']);
    assert.deepEqual([farm([f('A', 'no_recent_reading')], [], { cropOn: false }).level, farm([], [], { cropOn: false }).reasons],
      ['no_recent_reading', ['Greenness readings are not available for this farm.']]);
  });
  test('a long list of fields is cut, and says how many are left', () => {
    const r = farm(Array.from({ length: 8 }, (_, i) => f(`F${i}`, 'watch', 0.1 + i / 100)));
    assert.equal(r.reasons.length, 6); assert.equal(r.reasons.at(-1), 'And 3 more fields.'); assert.match(r.reasons[0], /^F7:/, 'the largest fall first');
  });
  test('from stored facts to a farm and its fields', () => {
    const r = assess({ cropOn: true, alertsOn: true, alerts: [warning()],
      fields: [{ name: 'North', acres: 80, readings: series([20, 0.75], [6, 0.5], [1, 0.52]), alerts: [dropAlert()] }, { name: 'South', acres: null, readings: series([20, 0.7], [3, 0.69]), alerts: [] }] }, now);
    assert.deepEqual(r.fields.map((x) => [x.name, x.level, x.acres, x.alerts, x.latest?.value]), [['North', 'needs_attention', 80, 1, 0.52], ['South', 'steady', null, 0, 0.69]]);
    assert.deepEqual([r.level, r.warnings, r.reasons.length], ['needs_attention', 1, 2]);
  });
});

describe('ordering and counting', () => {
  test('most pressing first: by level, then the larger fall, then by name', () => {
    const rows = [{ name: 'd', level: 'steady', drop: 0 }, { name: 'c', level: 'watch', drop: 0.1 }, { name: 'b', level: 'needs_attention', drop: null },
      { name: 'a', level: 'needs_attention', drop: 0.3 }, { name: 'e', level: 'no_recent_reading', drop: null }, { name: 'aa', level: 'watch', drop: 0.1 }];
    assert.deepEqual(rows.sort(byUrgency).map((r) => r.name), ['a', 'b', 'aa', 'c', 'e', 'd']);
  });
  test('every level is counted, also when nothing is at it', () => {
    assert.deepEqual(tally([{ level: 'watch' }, { level: 'watch' }, { level: 'steady' }]), { needs_attention: 0, watch: 2, no_recent_reading: 0, steady: 1 });
    assert.deepEqual(Object.keys(tally([])), LEVELS); assert.deepEqual(Object.keys(WORDS).sort(), [...LEVELS].sort());
  });
  test('farms by supplier: every supplier is listed, and farms with none only when there are some', () => {
    const farms = [{ level: 'watch', s: 'b' }, { level: 'needs_attention', s: 'b' }, { level: 'steady', s: 'a' }, { level: 'steady', s: null }];
    const groups = [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }, { id: 'c', name: 'Gamma' }];
    const rows = rollUp(farms, groups, (f) => f.s);
    assert.deepEqual(rows.map((r) => [r.name, r.farms, r.counts.needs_attention, r.counts.watch, r.counts.steady]),
      [['Beta', 2, 1, 1, 0], ['Alpha', 1, 0, 0, 1], ['Gamma', 0, 0, 0, 0], [null, 1, 0, 0, 1]]);
    assert.equal(rollUp(farms.slice(0, 3), groups, (f) => f.s).length, 3);
    assert.deepEqual(rollUp([{ level: 'steady', s: 'unknown' }], [], (f) => f.s).map((r) => r.id), [null], 'a farm in a group we were not given is not dropped');
  });
  test('what could not be taken into account is said', () => {
    const on = { cropOn: true, alertsOn: true, weatherOn: true };
    assert.deepEqual(gaps([on, on]), []);
    assert.deepEqual(gaps([on, { ...on, weatherOn: false }]), ['Weather warnings are not available for 1 of 2 farms, so none are counted there.']);
    const off = gaps([{ cropOn: false, alertsOn: false, weatherOn: false }], { capped: true, limit: 500 });
    assert.equal(off.length, 3, 'no alerts follows from no readings, and is not said twice');
    assert.match(off[0], /Greenness readings are not available on this account/); assert.match(off[2], /first 500 farms/);
    assert.match(gaps([{ ...on, alertsOn: false }])[0], /^Crop alerts are not available on this account, so none are counted there\./);
    assert.deepEqual(gaps([on], { inactive: 2 }), ['2 farms are not active (paused or archived) and not counted.']);
    assert.deepEqual(gaps([], { inactive: 1 }), ['1 farm is not active (paused or archived) and not counted.']);
  });
});

describe('the report', () => {
  const fieldOf = (name, level, extra = {}) => ({ name, acres: 10, level, reasons: [`${name} reason.`], drop: null, alerts: 0, latest: { date: at(3), value: 0.666 }, ...extra });
  const farmOf = (name, fields, extra = {}) => ({ id: 'farm-id-1', name, supplierId: 'supplier-id-1', supplier: 'Prairie Grain Cooperative', regionId: 'r', region: 'Central Iowa',
    cropOn: true, alertsOn: true, weatherOn: true, level: 'steady', reasons: [], wide: [], warnings: 0, drop: null, fields, ...extra });
  const g = (farms, extra = {}) => ({ asOf: now, account: 'Demo Buyer Co', capped: false, limit: 500, farms, ...extra });

  test('fields in order of what needs action first, with their reasons', () => {
    const b = compose(g([farmOf('Home', [fieldOf('Calm', 'steady'), fieldOf('Low', 'needs_attention', { drop: 0.3, alerts: 1 })]),
      farmOf('Away', [fieldOf('Slipping', 'watch', { drop: 0.12 }), fieldOf('Cloudy', 'no_recent_reading', { latest: null })], { wide: ['Weather warning: Frost forecast.'], warnings: 1 })]));
    assert.deepEqual(b.fields.map((f) => [f.farm, f.name, f.level]), [['Home', 'Low', 'needs_attention'], ['Away', 'Slipping', 'watch'], ['Away', 'Cloudy', 'no_recent_reading'], ['Home', 'Calm', 'steady']]);
    assert.deepEqual(b.fields[0], { farm: 'Home', name: 'Low', acres: 10, level: 'needs_attention', reasons: ['Low reason.'], greenness: 0.67, read_on: at(3) });
    assert.deepEqual([b.fields[2].greenness, b.fields[2].read_on], [null, null], 'a missing reading stays missing');
    assert.deepEqual([b.account, b.as_of, b.farms, b.counts, b.wide], ['Demo Buyer Co', now, 2, { needs_attention: 1, watch: 1, no_recent_reading: 1, steady: 1 }, [{ farm: 'Away', text: 'Weather warning: Frost forecast.' }]]);
    assert.deepEqual(b.method, METHOD); assert.equal(b.sources.length, 4);
    assert.equal(summaryOf(b), 'Of 4 fields: 1 needing attention, 1 to watch, 1 with no recent reading, 1 steady. 1 note applies to a whole farm, such as a weather warning.');
  });
  test('only the sources that were used are named', () => {
    const b = compose(g([farmOf('Home', [fieldOf('Cloudy', 'no_recent_reading', { latest: null })])]));
    assert.equal(b.sources.length, 1); assert.match(b.sources[0], /not a risk score, a yield forecast or a sum of money/);
  });
  test('nothing to say: no fields and nothing about a whole farm', () => {
    assert.equal(compose(g([])), null); assert.equal(compose(g([farmOf('Bare', [])])), null);
    const b = compose(g([farmOf('Bare', [], { wide: ['Weather warning: Frost forecast.'], warnings: 1 })]));
    assert.deepEqual([b.fields, b.missing], [[], ['No fields are drawn on Bare, so nothing is measured there.']]);
    assert.match(summaryOf(b), /^No fields are drawn yet\. 1 note applies/);
  });
  test('no ids and no supplier names inside, since outsiders may read it', () => {
    const text = JSON.stringify(compose(g([farmOf('Home', [fieldOf('Low', 'watch')])])));
    for (const no of ['farm-id-1', 'supplier-id-1', 'Prairie Grain', 'Central Iowa']) assert.ok(!text.includes(no), no);
  });
  test('a very long list is cut after the most pressing, and says so', () => {
    const many = Array.from({ length: FIELDS_LISTED + 3 }, (_, i) => fieldOf(`F${String(i).padStart(4, '0')}`, i === 7 ? 'needs_attention' : 'steady'));
    const b = compose(g([farmOf('Big', many)], { capped: true }));
    assert.deepEqual([b.fields.length, b.fields[0].name, b.counts.steady], [FIELDS_LISTED, 'F0007', FIELDS_LISTED + 2]);
    assert.ok(b.missing.some((m) => /Only the 500 most pressing fields are listed\. The other 3/.test(m))); assert.ok(b.missing.some((m) => /first 500 farms/.test(m)));
  });
});

test('never a score, a risk, a yield or a sum of money', () => {
  const said = JSON.stringify([
    field([[20, 0.8], [8, 0.5], [3, 0.5]]), field([[20, 0.7], [3, 0.66]]), field([]), field([[20, 0.75], [6, 0.5], [1, 0.52]], [dropAlert()]),
    farmLevel({ fields: [], alerts: [warning()] }, { now }), tally([]), Object.values(WORDS), gaps([{}], { capped: true, limit: 1 }),
  ]);
  assert.doesNotMatch(said, /risk|score|yield|\$|percent|%/i);
  for (const r of [field([[20, 0.8], [8, 0.5], [3, 0.5]]), farmLevel({ fields: [], alerts: [] }, { now })]) {
    assert.ok(LEVELS.includes(r.level)); assert.ok(r.reasons.length > 0, 'a level always comes with its reasons');
    assert.deepEqual(Object.keys(r).filter((k) => /score|risk|band/.test(k)), []);
  }
});
