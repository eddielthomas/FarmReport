// response-iq: the kit's majority rule, the pre/post difference, controls and tallies. Made-up data.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const { majority, prePost, depths, tallies, nearestControl, rainState, band, RISE } = await import('../../api/v1/farm/features/response-iq/rules.mjs');

const ps = (...rises) => rises.map((rise, i) => ({ probe_label: `Port${i + 1}`, depth_cm: 30, rise, onset_h: null, post_minus_pre: rise }));
const at = { depthCm: 30, kind: 'event' };

describe('majority (farm.py hit)', () => {
  test('two of three at 0.003 or more responds; one does not', () => {
    assert.equal(RISE, 0.003);
    assert.deepEqual([majority(ps(0.003, 0.003, 0), at).responds, majority(ps(0.003, 0.0029, 0), at).responds], [true, false]);
    const m = majority(ps(0.01, 0.02, 0.05), at);
    assert.deepEqual([m.state, m.hits, m.provisional], ['shown', 3, true]);
    assert.match(m.observation, /3 of 3 probes at 30 cm rose by at least 0\.3 percentage points/);
  });
  test('the Gallipoli 7 September case: no majority rise, with a next check and no cause claimed', () => {
    const m = majority(ps(0.002, -0.001, 0.0005), at);
    assert.deepEqual([m.responds, m.hits], [false, 0]);
    assert.match(m.nextCheck, /where the probes sit/);
    assert.ok(m.alternatives.length >= 3);
    assert.doesNotMatch(JSON.stringify(m), /wast|leak|lost|saving|yield/i);
  });
  test('not three probes, or one missing: not applied, and said why', () => {
    assert.deepEqual([majority(ps(0.01, 0.01), at).state, majority(ps(0.01, 0.01), at).detail], ['unavailable', 'needs_three_probes']);
    assert.equal(majority(ps(0.01, null, 0.01), at).detail, 'probe_reading_missing');
  });
  test('a control that rises is called out as a caution, not a response', () => {
    const m = majority(ps(0.01, 0.01, 0), { depthCm: 30, kind: 'control' });
    assert.equal(m.responds, true);
    assert.match(m.inference, /without metered water/);
    assert.equal(m.nextCheck, null);
  });
});

describe('pre/post difference (farm.py panel)', () => {
  test('mean of the probes; below 0.003 asks for a check', () => {
    const p = prePost(ps(0.001, 0.002, 0.003), at);
    assert.deepEqual([p.state, p.mean, p.below], ['shown', 0.002, true]);
    assert.match(p.nextCheck, /contact/);
    assert.equal(prePost(ps(0.01, 0.01, 0.01), at).below, false);
    assert.equal(prePost([{ probe_label: 'a', rise: 0.1, post_minus_pre: null }], at).detail, 'no_pre_post');
  });
});

describe('windows', () => {
  const w = (o) => ({ id: o.id ?? 'w', zone_id: 'z', kind: 'event', starts_at: '2026-07-10T06:00:00Z', rain_mm: 0, overlapped: false, ...o });
  test('depths are grouped and banded at 45 cm', () => {
    const ds = depths(w({}), [...ps(0.01, 0.01, 0), ...ps(0, 0, 0).map((p) => ({ ...p, depth_cm: 60, probe_label: `D${p.probe_label}` }))]);
    assert.deepEqual(ds.map((d) => [d.depth_cm, d.band, d.majority.responds]), [[30, 'shallow', true], [60, 'deep', false]]);
    assert.deepEqual([band(44), band(45)], ['shallow', 'deep']);
  });
  test('tallies count rain-free waterings and controls apart; rain, unknown rain and overlaps are left out', () => {
    const judged = (o, rises) => ({ ...w(o), depths: depths(w(o), ps(...rises)) });
    const t = tallies([
      judged({}, [0.01, 0.01, 0]), judged({}, [0, 0, 0]), judged({ rain_mm: 2 }, [0.01, 0.01, 0.01]), judged({ rain_mm: null }, [0.01, 0.01, 0.01]),
      judged({ overlapped: true }, [0.01, 0.01, 0.01]), judged({ kind: 'control' }, [0, 0, 0]), judged({ kind: 'control' }, [0.01, 0.01, 0]),
    ]);
    assert.deepEqual(t, [{ zone_id: 'z', depth_cm: 30, band: 'shallow', events: { responded: 1, judged: 2 }, controls: { rose: 1, judged: 2 } }]);
    assert.deepEqual([rainState(0), rainState(0.2), rainState(null)], ['dry', 'rain', 'unknown']);
  });
  test('the nearest control in the same zone within two weeks', () => {
    const e = w({});
    const cs = [w({ id: 'a', kind: 'control', starts_at: '2026-07-01T08:00:00Z', day: '2026-07-01' }), w({ id: 'b', kind: 'control', starts_at: '2026-07-12T08:00:00Z', day: '2026-07-12' }),
      w({ id: 'c', kind: 'control', zone_id: 'other', starts_at: '2026-07-10T08:00:00Z' })];
    assert.deepEqual(nearestControl(e, cs), { id: 'b', day: '2026-07-12' });
    assert.equal(nearestControl(e, [w({ id: 'far', kind: 'control', starts_at: '2026-08-30T08:00:00Z' })]), null);
  });
});

describe('the RF2 switch', () => {
  test('off: no routes, and the handler answers 404', async () => {
    const mod = await import('../../api/v1/farm/features/response-iq/feature.mjs');
    assert.deepEqual(mod.default.routes, []);
    let status = null;
    await mod.ROUTES[0].handler({ tenant: { id: 'x' }, url: '/' }, { req: {}, writeHead: (s) => { status = s; }, end: () => {} }, {});
    assert.equal(status, 404);
  });
});

describe('rain in the window (the kit judges rain-free waterings only)', () => {
  const w = (o) => ({ id: 'w', zone_id: 'z', kind: 'event', starts_at: '2026-07-10T06:00:00Z', rain_mm: 0, overlapped: false, ...o });
  test('rain recorded: the next check says so and does not ask to check the flow or the probes', () => {
    const [d] = depths(w({ rain_mm: 4 }), ps(0.002, -0.001, 0.0005));
    assert.match(d.majority.nextCheck, /^Rain fell in this period/);
    assert.match(d.majority.nextCheck, /next rain-free watering/);
    assert.match(d.majority.alternatives[0], /Rain fell/);
    assert.equal(d.majority.support.rain, 'rain');
    assert.match(d.pre_post.nextCheck, /^Rain fell in this period/);
    assert.equal(d.pre_post.inference, null, 'the kit asks for a check only after a rain-free watering');
    const [up] = depths(w({ rain_mm: 4 }), ps(0.01, 0.01, 0.01));
    assert.match(up.majority.nextCheck, /cannot be put down to the watering/, 'a rise with rain is not credited to the watering either');
  });
  test('no gauge: rain cannot be ruled out, and it says so', () => {
    const [d] = depths(w({ rain_mm: null }), ps(0.002, -0.001, 0.0005));
    assert.match(d.majority.nextCheck, /No rain gauge covers this period/);
    assert.equal(d.majority.support.rain, 'unknown');
  });
  test('rain-free waterings and controls keep their own next checks', () => {
    const [dry] = depths(w({}), ps(0.002, -0.001, 0.0005));
    assert.match(dry.majority.nextCheck, /where the probes sit/);
    assert.match(dry.pre_post.nextCheck, /contact/);
    const [ctl] = depths(w({ kind: 'control', rain_mm: null }), ps(0, 0, 0));
    assert.equal(ctl.majority.nextCheck, null);
  });
});

describe('rain and overlaps do not credit or blame the watering', () => {
  const w = (o) => ({ id: 'w', zone_id: 'z', kind: 'event', starts_at: '2026-07-10T06:00:00Z', rain_mm: 0, overlapped: false, ...o });
  test('rain and a rise: the inference does not credit the watering', () => {
    const [rain] = depths(w({ rain_mm: 4 }), ps(0.01, 0.01, 0.01));
    assert.equal(rain.majority.responds, true);
    assert.match(rain.majority.inference, /rain fell in the same period, so this cannot be put down to the watering/);
    assert.doesNotMatch(rain.majority.inference, /after the watering\.$/);
    const [unknown] = depths(w({ rain_mm: null }), ps(0.01, 0.01, 0.01));
    assert.match(unknown.majority.inference, /rain cannot be ruled out/);
    const [dry] = depths(w({}), ps(0.01, 0.01, 0.01));
    assert.equal(dry.majority.inference, 'The soil at this depth got wetter after the watering.');
  });
  test('rain-free but overlapped: no flow or probe check, and it says why', () => {
    const [d] = depths(w({ overlapped: true }), ps(0.002, -0.001, 0.0005));
    for (const r of [d.majority, d.pre_post]) {
      assert.match(r.nextCheck, /^Another watering fell inside this period/);
      assert.doesNotMatch(r.nextCheck, /where the probes sit|good contact/);
      assert.match(r.alternatives[0], /Another watering/);
    }
    assert.equal(d.pre_post.inference, null, 'the kit asks for a check only after a watering that stood alone');
    const [up] = depths(w({ overlapped: true }), ps(0.01, 0.01, 0.01));
    assert.match(up.majority.inference, /cannot be put down to this one alone/);
    const [both] = depths(w({ overlapped: true, rain_mm: 3 }), ps(0, 0, 0));
    assert.match(both.majority.nextCheck, /^Rain fell in this period/, 'rain is said first');
    const [ctl] = depths(w({ kind: 'control', overlapped: true }), ps(0, 0, 0));
    assert.equal(ctl.majority.nextCheck, null);
  });
  test('no rain reading is unknown; one that is not a number, not finite or below zero is unusable; neither is rain', () => {
    for (const mm of ['', '  ', undefined, null]) assert.equal(rainState(mm), 'unknown', JSON.stringify(mm));
    for (const mm of [NaN, Infinity, -Infinity, -1, -0.2, 'abc', '-3', 'Infinity', true, false, {}, [], [5]]) assert.equal(rainState(mm), 'unusable', String(mm));
    assert.deepEqual([rainState(0), rainState('0'), rainState(-0), rainState(1.5), rainState('2.5')], ['dry', 'dry', 'dry', 'rain', 'rain']);
    const t = tallies([NaN, -1, 'abc', null].map((mm) => ({ ...w({ rain_mm: mm }), depths: depths(w({ rain_mm: mm }), ps(0.01, 0.01, 0)) })));
    assert.deepEqual(t, [], 'a missing or unusable rain record keeps the watering out of the tallies');
  });
});

describe('a rain reading that cannot be used gets its own next check', () => {
  const w = (o) => ({ id: 'w', zone_id: 'z', kind: 'event', starts_at: '2026-07-10T06:00:00Z', rain_mm: 0, overlapped: false, ...o });
  const UNUSABLE = 'The rain reading for this period can\'t be used; check the gauge record.';
  test('negative, not a number or not finite: check the gauge record, not "no gauge", nor the flow or the probes', () => {
    for (const mm of [-1, NaN, Infinity, 'abc']) {
      const [d] = depths(w({ rain_mm: mm }), ps(0.002, -0.001, 0.0005));
      for (const r of [d.majority, d.pre_post]) {
        assert.equal(r.nextCheck, UNUSABLE, String(mm));
        assert.doesNotMatch(r.nextCheck, /No rain gauge covers|where the probes sit|good contact/);
        assert.equal(r.support.rain, 'unusable');
        assert.match(r.alternatives[0], /its reading cannot be used/);
      }
      assert.equal(d.pre_post.inference, null, 'no "ask for a check" without a rain-free watering');
    }
  });
  test('a rise with an unusable reading is not credited to the watering; overlaps come after it', () => {
    const [up] = depths(w({ rain_mm: -2 }), ps(0.01, 0.01, 0.01));
    assert.equal(up.majority.responds, true);
    assert.match(up.majority.inference, /rain reading for this period cannot be used, so this cannot be put down to the watering/);
    const [both] = depths(w({ rain_mm: -2, overlapped: true }), ps(0, 0, 0));
    assert.equal(both.majority.nextCheck, UNUSABLE, 'the rain reading is said first');
  });
  test('missing stays "no gauge"; a control keeps no next check', () => {
    const [none] = depths(w({ rain_mm: null }), ps(0.002, -0.001, 0.0005));
    assert.match(none.majority.nextCheck, /^No rain gauge covers this period/);
    assert.equal(none.majority.support.rain, 'unknown');
    const [ctl] = depths(w({ kind: 'control', rain_mm: -1 }), ps(0, 0, 0));
    assert.equal(ctl.majority.nextCheck, null);
    assert.equal(ctl.pre_post.nextCheck, null);
  });
});
