// The field passport's rules: seasons, alerts, actions, green cover, what is missing, and the seal.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonical, fingerprint, sealHolds, greennessBySeason, greennessNote, alertOut, actionOut, coverFor, compose, sayDay } from '../../api/v1/farm/features/report-passport/rules.mjs';

const ok = (date, value) => ({ date: `${date}T17:00:00.000Z`, value, status: 'ok' });
const ALL = { greenness: true, alerts: true, land: true, actions: true, cover: true };
const LAND = {
  soil: { data: { soils: [{ name: 'Clarion loam', share: 0.6, drainage: 'Moderately well drained', ph: 6.5 }], others: 1, mapped: 0.98 }, at: '2026-06-01T00:00:00Z' },
  crops: { data: { years: [{ year: 2025, cover: [{ name: 'Corn', share: 0.9 }] }, { year: 2022, cover: [{ name: 'Soybeans', share: 0.95 }] }, { year: 2023, cover: [] }] }, at: '2026-06-01T00:00:00Z' },
  terrain: { data: { low_ft: 1000, high_ft: 1012, slope_mean_pct: 1.24, slope_shares: [1] }, at: '2026-06-02T00:00:00Z' },
};
const base = (over = {}) => ({
  farm: { name: 'Demo Corn Farm' }, zone: { name: 'North 40', acres: 40.2, since: '2024-03-01T00:00:00.000Z', shape: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } },
  asOf: '2026-12-19T00:00:00.000Z', has: ALL,
  readings: [ok('2024-06-01', 0.5), ok('2024-07-10', 0.81), { ...ok('2024-07-20', 0.3), status: 'rejected' }, ok('2026-07-01', 0.7), { ...ok('2026-12-01', 0.2), status: 'unconfirmed' }],
  alerts: [{ title: 'Greenness fell', summary: 'Down 0.2.', status: 'resolved', close_reason: 'harvest', created_at: new Date('2024-09-01T00:00:00Z'), closed_at: new Date('2024-09-20T00:00:00Z') },
    { title: 'Greenness fell again', summary: null, status: 'open', close_reason: null, created_at: new Date('2026-12-10T00:00:00Z'), closed_at: null }],
  land: LAND,
  actions: [{ acted_on: '2025-05-02', from_alert: false }],
  cover: [],
  number: 'FP-ABC', madeAt: '2026-12-19T00:00:01.000Z',
  ...over,
});

describe('the seal', () => {
  test('canonical JSON sorts keys at every level, keeps arrays in order and drops undefined', () => {
    assert.equal(canonical({ b: 1, a: [3, { d: null, c: 'x' }], e: undefined }), '{"a":[3,{"c":"x","d":null}],"b":1}');
    assert.equal(canonical([undefined, 'é']), '[null,"é"]');
    assert.equal(canonical(0.1), '0.1'); assert.equal(canonical(null), 'null');
  });
  test('the fingerprint is SHA-256 of the canonical body without its seal', () => {
    const body = { z: 1, a: 'two', seal: { sha256: 'whatever' } };
    assert.equal(fingerprint(body), createHash('sha256').update('{"a":"two","z":1}').digest('hex'));
    assert.equal(fingerprint({ a: 'two', z: 1 }), fingerprint(body), 'key order and the seal make no difference');
  });
  test('a passport carries its number, when it was made and a fingerprint that holds', () => {
    const b = compose(base());
    assert.deepEqual([b.seal.number, b.seal.made_at], ['FP-ABC', '2026-12-19T00:00:01.000Z']);
    assert.match(b.seal.sha256, /^[0-9a-f]{64}$/); assert.ok(sealHolds(b));
  });
  test('any change to the stored sections breaks the seal, also after a round trip through JSON', () => {
    const b = JSON.parse(JSON.stringify(compose(base())));
    assert.ok(sealHolds(b), 'a JSON round trip keeps it');
    const shuffled = Object.fromEntries(Object.entries(b).reverse()); assert.ok(sealHolds(shuffled), 'key order does not matter');
    const changed = structuredClone(b); changed.seasons[0].greenness.peak = 0.82; assert.ok(!sealHolds(changed));
    const added = structuredClone(b); added.missing.pop(); assert.ok(!sealHolds(added));
    assert.ok(!sealHolds({ ...b, seal: undefined }));
  });
  test('the body is marked version 2 and kind passport, as the platform stores it, so the fingerprint covers what is stored', () => {
    const b = compose(base());
    assert.deepEqual([b.version, b.kind], [2, 'passport']);
    assert.equal(fingerprint({ ...b, version: 2, kind: 'passport' }), b.seal.sha256);
  });
});

describe('the parts', () => {
  test('greenness: one line per year, only counted passes make the peak', () => {
    const s = greennessBySeason(base().readings, base().asOf);
    assert.deepEqual(s.map((x) => [x.year, x.clear, x.peak, x.waiting, x.unconfirmed, x.ignored]), [[2024, 2, 0.81, 0, 0, 1], [2026, 1, 0.7, 1, 0, 0]]);
    assert.deepEqual(s.map((x) => x.note), ['1 pass ignored as likely haze.', '1 sharp drop held back, waiting for a second clear pass.']);
    assert.equal(s[0].peak_date, '2024-07-10T17:00:00.000Z'); assert.deepEqual([s[0].first, s[0].last], ['2024-06-01T17:00:00.000Z', '2024-07-10T17:00:00.000Z']);
  });
  test('a year with only passes that do not count has no peak, not a zero', () => {
    const [s] = greennessBySeason([{ ...ok('2025-01-01', 0.4), status: 'rejected' }], '2026-12-19T00:00:00Z');
    assert.deepEqual([s.clear, s.peak, s.peak_date], [0, null, null]);
  });
  test('only a recent newest pass is waiting; an old unconfirmed drop is said to be not counted, never waiting', () => {
    const at = '2026-12-19T00:00:00.000Z';
    const un = (d, v) => ({ ...ok(d, v), status: 'unconfirmed' });
    // After-harvest passes in 2024 with no pass soon after: they will never be confirmed.
    const [y24, y26] = greennessBySeason([ok('2024-07-15', 0.82), un('2024-10-01', 0.3), un('2024-11-15', 0.28), ok('2026-06-20', 0.74)], at);
    assert.deepEqual([y24.waiting, y24.unconfirmed, y26.waiting], [0, 2, 0]);
    assert.equal(y24.note, '2 sharp drops not counted: no clear pass came soon enough after to confirm them.');
    assert.ok(!/waiting|dropes/.test(y24.note));
    // The newest pass, but more than 20 days before the passport: not waiting either.
    assert.deepEqual(greennessBySeason([ok('2026-06-20', 0.74), un('2026-11-01', 0.2)], at).map((x) => [x.waiting, x.unconfirmed]), [[0, 1]]);
    assert.equal(greennessBySeason([ok('2026-06-20', 0.74), un('2026-11-01', 0.2)], at)[0].note, '1 sharp drop not counted: no clear pass came soon enough after to confirm it.');
    assert.equal(greennessNote({ waiting: 0, unconfirmed: 0, ignored: 0 }), null);
    assert.equal(greennessNote({ waiting: 2, unconfirmed: 0, ignored: 3 }), '2 sharp drops held back, waiting for a second clear pass. 3 passes ignored as likely haze.');
  });
  test('alerts: closed ones say how, open ones say nothing made up', () => {
    const [closed, open] = base().alerts.map(alertOut);
    assert.deepEqual([closed.outcome, closed.closed, open.outcome, open.closed], ['Harvest, mowing or planned work', '2024-09-20T00:00:00.000Z', null, null]);
    assert.equal(alertOut({ ...base().alerts[0], close_reason: 'toString' }).outcome, 'Closed', 'only known reasons are looked up');
    assert.equal(alertOut({ ...base().alerts[0], close_reason: null, status: 'suppressed' }).outcome, 'Closed');
  });
  test('actions: the day and how it was recorded, never the words typed', () => {
    assert.deepEqual(actionOut({ acted_on: '2025-05-02', from_alert: true, what: 'Sprayed for Mr Smith' }), { date: '2025-05-02', how: 'alert' });
  });
  test('green cover: the newest report per season that names this field', () => {
    const rep = (season, made, fields) => ({ created_at: new Date(made), sections: { kind: 'verification', season, fields } });
    const f = (name, verdict, extra = {}) => ({ name, verdict, says: `${verdict} says`, clear: 4, green: 2, cash_off: '2025-10-15', next_in: '2026-04-20', is_default: false, looked: true, ...extra });
    const c = coverFor([rep(2025, '2026-05-01', [f('North 40', 'green_cover')]), rep(2025, '2026-01-01', [f('North 40', 'no_green_cover')]),
      rep(2024, '2025-05-01', [f('Other', 'green_cover')]), rep(2023, '2024-05-01', [f('North 40', 'not_enough', { looked: false })]), rep('x', '2024-05-01', [f('North 40', 'green_cover')])], 'North 40');
    assert.deepEqual(c.seasons.map((x) => [x.season, x.verdict, x.says, x.made]), [[2025, 'green_cover', 'green_cover says', '2026-05-01T00:00:00.000Z']]);
    assert.deepEqual([c.ambiguous, c.older], [0, 0]);
  });
  test('green cover: a report naming two fields so, or made before this field was added, is not used', () => {
    const rep = (season, made, fields) => ({ created_at: new Date(made), sections: { kind: 'verification', season, fields } });
    const f = (name, verdict) => ({ name, verdict, says: `${name} ${verdict}`, looked: true });
    const twin = coverFor([rep(2025, '2026-05-01', [f('North 40', 'green_cover'), f('North 40', 'no_green_cover')])], 'North 40');
    assert.deepEqual([twin.seasons, twin.ambiguous], [[], 1]);
    const old = coverFor([rep(2025, '2026-05-01', [f('North 40', 'green_cover')]), rep(2024, '2024-01-01', [f('North 40', 'green_cover')])], 'North 40', '2024-03-01T00:00:00.000Z');
    assert.deepEqual([old.seasons.map((x) => x.season), old.older], [[2025], 1]);
  });
  test('green cover: each verdict carries its own caveat, and none claims more than it saw', () => {
    const rep = (season, verdict) => ({ created_at: new Date('2026-05-01'), sections: { season, fields: [{ name: 'N', verdict, looked: true }] } });
    const c = coverFor([rep(2023, 'green_cover'), rep(2024, 'no_green_cover'), rep(2025, 'not_enough'), rep(2022, 'toString')], 'N').seasons;
    assert.deepEqual(c.map((x) => [x.season, x.caveat]), [
      [2022, null],
      [2023, 'It shows that the field was green, not which plant or whether anything was sown.'],
      [2024, 'None seen does not mean nothing was sown: thin or young growth can stay under the line.'],
      [2025, 'Too few clear passes to say either way.'],
    ]);
  });
});

describe('the whole passport', () => {
  test('oldest first, one line per year up to the year it was made, gaps kept', () => {
    const b = compose(base());
    assert.deepEqual(b.seasons.map((s) => s.year), [2024, 2025, 2026]);
    const [y24, y25, y26] = b.seasons;
    assert.deepEqual([y24.greenness.clear, y24.alerts.length, y24.actions.length], [2, 1, 0]);
    assert.deepEqual([y25.greenness, y25.actions, y25.alerts], [null, [{ date: '2025-05-02', how: 'hand' }], []]);
    assert.deepEqual([y26.greenness.peak, y26.alerts[0].outcome], [0.7, null]);
    assert.deepEqual(b.field, { name: 'North 40', farm: 'Demo Corn Farm', acres: 40.2, since: '2024-03-01T00:00:00.000Z', shape: base().zone.shape });
  });
  test('the land profile is kept with the day it was looked up; crop history oldest first, a missing year named', () => {
    const { land, missing } = compose(base());
    assert.deepEqual(land.soil, { at: '2026-06-01T00:00:00Z', mapped: 0.98, soils: [{ name: 'Clarion loam', share: 0.6, drainage: 'Moderately well drained' }], others: 1 });
    assert.deepEqual(land.crops.years.map((y) => y.year), [2022, 2023, 2025]);
    assert.deepEqual(land.slope, { at: '2026-06-02T00:00:00Z', mean_pct: 1.2, low_ft: 1000, high_ft: 1012 });
    assert.ok(missing.includes('Crop history: the map has nothing for 2024.'), missing.join('\n'));
  });
  test('what we do not hold is said, kind by kind', () => {
    const { missing } = compose(base());
    assert.ok(missing.includes('Greenness before 2024: we hold none.'));
    assert.ok(missing.includes('Greenness in 2025: no clear satellite pass was counted.'));
    assert.ok(missing.includes('Green-cover evidence: no green-cover report has been made that names this field.'));
    assert.ok(missing.some((m) => /^Actions taken: only their dates/.test(m)));
    assert.ok(missing.some((m) => /^Yields, seed, sprays/.test(m)));
  });
  test('land parts we could not get say why', () => {
    const { missing, land } = compose(base({ land: { soil: { none: 'no_map' }, crops: { failed: true }, terrain: null } }));
    assert.deepEqual([land.soil, land.crops, land.slope], [null, null, null]);
    assert.ok(missing.includes('Soil: the public map does not cover this field.'));
    assert.ok(missing.includes('Crop history: the public map could not be reached when we last asked.'));
    assert.ok(missing.includes('Slope: not looked up for this outline yet.'));
    assert.ok(compose(base({ land: null })).missing.includes('Soil: not looked up for this outline yet.'));
  });
  test('what the plan does not give is left out, and said to be left out', () => {
    const b = compose(base({ has: { greenness: false, alerts: false, land: true, actions: false, cover: false } }));
    assert.deepEqual(b.seasons, [], 'nothing per year without greenness, alerts or actions');
    for (const m of ['Greenness: not part of', 'Crop alerts: not part of', 'Actions taken: not part of this account\'s plan, so not included.', 'Green-cover evidence: not part of']) assert.ok(b.missing.some((x) => x.startsWith(m)), m);
    assert.ok(!b.sources.some((s) => /Sentinel/.test(s)));
    assert.ok(!JSON.stringify(b).includes('Greenness fell'));
  });
  test('actions in the plan but none recorded is said, not left blank', () => {
    const { missing } = compose(base({ actions: [] }));
    assert.ok(missing.includes('Actions taken: none recorded for this field.'));
    assert.ok(!missing.some((m) => /^Actions taken: only their dates/.test(m)));
  });
  test('another field with the same name: no green-cover evidence is matched, and that is said', () => {
    const cover = [{ created_at: new Date('2026-05-01'), sections: { season: 2025, fields: [{ name: 'North 40', verdict: 'green_cover', says: 'Green.', looked: true }] } }];
    assert.equal(compose(base({ cover })).green_cover.length, 1);
    const b = compose(base({ cover, zone: { ...base().zone, twin: true } }));
    assert.deepEqual(b.green_cover, []);
    assert.ok(b.missing.includes('Green-cover evidence: another field on this farm has the same name, so green-cover reports cannot be matched to this one.'));
  });
  test('the alert source line covers both kinds of crop alert', () => {
    const s = compose(base()).sources.find((x) => x.startsWith('Crop alerts:'));
    assert.match(s, /well below the weeks before, or below the minimum the account set/);
  });
  test('only the outline held: nothing to say', () => {
    assert.equal(compose(base({ readings: [], alerts: [], actions: [], land: null })), null);
    assert.equal(compose(base({ has: { ...ALL, greenness: false, alerts: false, actions: false, land: false } })), null);
  });
  test('no readings at all is said plainly, never as zero', () => {
    const b = compose(base({ readings: [] }));
    assert.ok(b.missing.includes('Greenness: we hold no clear satellite pass for this field.'));
    assert.ok(b.seasons.every((s) => s.greenness === null));
  });
  test('highlights and sources say what is there, with dates', () => {
    const b = compose(base());
    assert.deepEqual(b.highlights, ['40.2 acres, added to Report.Farm on Mar 1, 2024.', 'Greenness for 2 seasons, 2024 to 2026, from 3 clear satellite passes.', '2 crop alerts, 1 still open.', '1 action recorded.']);
    assert.ok(b.sources.some((s) => s.includes('Contains modified Copernicus Sentinel data 2024 to 2026.')));
    assert.ok(b.sources.some((s) => s.startsWith('Soil: USDA') && s.includes('looked up Jun 1, 2026')));
    assert.ok(b.sources.some((s) => s.startsWith('Slope: U.S. Geological Survey') && s.includes('Jun 2, 2026')));
  });
  test('the same facts make the same sections; only the seal number and time differ', () => {
    const a = compose(base()); const b = compose(base({ number: 'FP-XYZ', madeAt: '2027-01-01T00:00:00.000Z' }));
    assert.equal(a.seal.sha256, b.seal.sha256);
  });
  test('days are said the same everywhere', () => {
    assert.equal(sayDay('2024-12-31T23:30:00Z'), 'Dec 31, 2024');
  });
});
