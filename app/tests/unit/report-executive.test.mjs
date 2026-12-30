// The executive report's rules: trends, the farm's change, and where it sits among others.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { zoneTrend, farmChange, standing, standingWords, compose, MIN_PEERS } from '../../api/v1/farm/report-executive-rules.mjs';

const at = (d) => new Date(Date.UTC(2026, 10, d)).toISOString();
const R = (d, value) => ({ date: at(d), value });
const START = at(1); const END = at(30);

describe('zoneTrend', () => {
  test('first to last trusted pass inside the period', () => {
    const z = zoneTrend([R(25, 0.6), R(2, 0.7), R(15, 0.68), R(40, 0.1)], START, END);
    assert.deepEqual([z.first.value, z.last.value, z.change, z.passes, z.unconfirmed], [0.7, 0.6, -0.1, 3, false]);
  });
  test('one pass gives no change; none gives nothing', () => {
    assert.deepEqual([zoneTrend([R(5, 0.6)], START, END).change, zoneTrend([R(5, 0.6)], START, END).passes], [null, 1]);
    assert.deepEqual([zoneTrend([], START, END).first, zoneTrend([], START, END).passes], [null, 0]);
  });
  test('an unconfirmed drop on the newest pass is left out, using passes before the period to judge it', () => {
    const z = zoneTrend([R(-10 + 1, 0.75), R(10, 0.74), R(29, 0.3)], START, END);
    assert.deepEqual([z.last.value, z.change, z.passes, z.unconfirmed], [0.74, null, 1, true]);
  });
});

describe('farmChange', () => {
  test('weighted by acres when every zone has them', () => assert.equal(farmChange([{ acres: 30, change: -0.1 }, { acres: 10, change: 0.1 }]), -0.05));
  test('plain average otherwise, and zones without a change are left out', () => assert.equal(farmChange([{ acres: null, change: -0.1 }, { acres: 10, change: 0.1 }, { acres: 5, change: null }]), 0));
  test('null when nothing is known', () => assert.equal(farmChange([{ acres: 5, change: null }]), null));
});

describe('standing', () => {
  const others = [-0.2, -0.05, 0.01, 0.1, -0.1, null, null];
  test(`needs ${MIN_PEERS} other farms with readings`, () => {
    assert.equal(standing(-0.08, others.slice(0, 4)), null);
    assert.equal(standing(-0.08, [...others.slice(0, 4), null, null, null]), null);
    assert.notEqual(standing(-0.08, others), null);
  });
  test('a fall is placed among the falls, ties share a place', () => {
    assert.deepEqual(standing(-0.08, others), { direction: 'fall', place: 3, of: 6, fell: 3, rose: 1 });
    assert.equal(standing(-0.1, others).place, 2);
    assert.equal(standing(-0.3, others).place, 1);
  });
  test('a rise is placed among the rises; no change is not placed', () => {
    assert.equal(standing(0.05, others).place, 2);
    assert.deepEqual(standing(0.001, others), { direction: 'none', place: null, of: 6, fell: 3, rose: 1 });
  });
  test('a change too small to call a fall is not ranked as one, and small moves of others are not counted', () => {
    const rising = [0.02, 0.04, 0.06, 0.08, 0.1];
    assert.deepEqual(standing(-0.03, rising), { direction: 'none', place: null, of: 6, fell: 0, rose: 3 });
    assert.deepEqual(standing(0.049, rising).direction, 'none');
    assert.deepEqual(standing(-0.05, rising), { direction: 'fall', place: 1, of: 6, fell: 0, rose: 3 });
  });
  test('no change of its own: not placed', () => assert.equal(standing(null, others), null));
  test('words', () => {
    assert.equal(standingWords({ direction: 'fall', place: 3, of: 12 }, 'corn'), "This farm's change in greenness was the 3rd largest fall of 12 corn farms in your account.");
    assert.equal(standingWords({ direction: 'rise', place: 1, of: 6 }, 'corn'), "This farm's change in greenness was the largest rise of 6 corn farms in your account.");
    assert.match(standingWords({ direction: 'fall', place: 11, of: 12 }, 'corn'), /11th/);
    assert.match(standingWords({ direction: 'none', place: null, of: 6, fell: 3, rose: 2 }, 'corn'), /held steady\. Of the 5 other corn farms, 3 fell and 2 rose by 0\.05 or more/);
  });
});

describe('compose', () => {
  const has = { 'crop-health': true, 'change-alerts': true, 'weather-alerts': true };
  const base = (o = {}) => ({ farm: { name: 'Home', account: 'Buyer Co', supplier: 'Prairie Co-op', crops: ['Corn', 'soybean'], acres: 640.4 },
    zones: [{ name: 'North', acres: 40, readings: [R(2, 0.7), R(25, 0.6)] }], alerts: [], peers: [], has, start: START, end: END, ...o });
  const peer = (change, crops = ['corn'], open = false) => ({ crops, change, open });

  test('the farm, its change, and the open alerts only', () => {
    const b = compose(base({ alerts: [
      { zone: 'North', category: 'greenness-drop', title: 'North lost greenness', status: 'open', created_at: at(20) },
      { zone: 'North', category: 'greenness-drop', title: 'old', status: 'resolved', created_at: at(3), closed_at: at(4), close_reason: 'harvest' },
      { zone: null, category: 'frost', title: 'Frost', status: 'resolved', created_at: at(10), closed_at: at(11), close_reason: 'passed' }] }));
    assert.deepEqual([b.version, b.kind, b.farm.acres, b.farm.supplier, b.change], [2, 'executive-monthly', 640, 'Prairie Co-op', -0.1]);
    assert.deepEqual(b.alerts.map((a) => a.title), ['North lost greenness']); assert.deepEqual(b.warnings.map((a) => a.outcome), ['Over']);
    assert.ok(b.highlights.includes('Greenness fell 0.10 across the farm in this period.'), b.highlights.join());
    assert.ok(b.highlights.includes('1 open crop alert.'));
  });
  test('the comparison appears only with enough other farms with readings, one per crop', () => {
    const four = compose(base({ peers: [peer(-0.2), peer(0.1), peer(-0.05), peer(0), peer(null), peer(-0.3, ['wheat'])] }));
    const [corn, soy] = four.portfolio;
    assert.deepEqual([corn.crop, corn.others, corn.others_with_readings, corn.standing], ['Corn', 5, 4, null]);
    assert.match(corn.words, /Too few to compare: only 4 of them have readings/); assert.deepEqual([soy.others, soy.words], [0, 'No other farm in your account grows soybean.']);
    assert.ok(!four.highlights.some((h) => /largest/.test(h)));
    const five = compose(base({ peers: [peer(-0.2, ['corn'], true), peer(0.1), peer(-0.05), peer(0), peer(-0.15, [' CORN '])] }));
    assert.deepEqual([five.portfolio[0].standing.place, five.portfolio[0].standing.of, five.portfolio[0].others_with_open_alerts], [3, 6, 1]);
    assert.ok(five.highlights.includes("This farm's change in greenness was the 3rd largest fall of 6 Corn farms in your account."), five.highlights.join('|'));
  });
  test('a noise-sized change says steady and is never called a fall among others', () => {
    const b = compose(base({ zones: [{ name: 'North', acres: 40, readings: [R(2, 0.7), R(25, 0.67)] }],
      peers: [peer(0.02), peer(0.04), peer(0.06), peer(0.08), peer(0.1)] }));
    assert.ok(b.highlights.includes('Greenness held steady across the farm in this period (down 0.03).'), b.highlights.join('|'));
    assert.ok(!b.highlights.some((h) => /largest/.test(h)), b.highlights.join('|'));
    assert.match(b.portfolio[0].words, /held steady\. Of the 5 other Corn farms, 0 fell and 3 rose/);
  });
  test('crop alerts not in the plan: open alerts of other farms are unknown, not zero, and it says so', () => {
    const b = compose(base({ has: { 'crop-health': true }, peers: [peer(-0.2, ['corn'], null), peer(0.1, ['corn'], null)] }));
    assert.equal(b.portfolio[0].others_with_open_alerts, null);
    assert.ok(b.missing.includes('Crop alerts are not part of your plan, so open alerts are not shown or counted.'), b.missing.join('|'));
    assert.ok(!compose(base({ peers: [peer(-0.2, ['corn'], true)] })).missing.some((m) => /Crop alerts/.test(m)));
  });
  test('weather: no warnings is said only when a forecast was read; without one it is missing', () => {
    const read = compose(base({ forecast: true }));
    assert.ok(read.highlights.includes('No weather warnings in this period.')); assert.ok(!read.missing.some((m) => /Weather/.test(m)));
    const none = compose(base({ forecast: false }));
    assert.ok(!none.highlights.some((h) => /weather/i.test(h))); assert.ok(none.missing.includes('Weather: no current forecast for this farm, so warnings may be missing.'));
    const off = compose(base({ has: { 'crop-health': true, 'change-alerts': true } }));
    assert.ok(!off.highlights.some((h) => /weather/i.test(h)) && !off.missing.some((m) => /Weather/.test(m)));
  });
  test('more other farms than were read: it says the count is cut', () => {
    const b = compose(base({ peers: [peer(-0.2), peer(0.1)], peersCut: true }));
    assert.ok(b.missing.some((m) => /more than 2 other farms.*Only the first 2/.test(m)), b.missing.join('|'));
  });
  test('missing stays missing', () => {
    const b = compose(base({ zones: [{ name: 'North', acres: 40, readings: [R(2, 0.7)] }, { name: 'South', acres: 9, readings: [] }], farm: { name: 'Home', account: 'A', crops: [], acres: null } }));
    assert.deepEqual([b.change, b.farm.acres, b.farm.supplier, b.portfolio], [null, null, null, []]);
    assert.ok(b.missing.some((m) => /South: no clear/.test(m)) && b.missing.some((m) => /North: only one/.test(m)) && b.missing.some((m) => /No crops are recorded/.test(m)), b.missing.join('|'));
  });
  test('nothing about the farm: nothing to report', () => {
    assert.equal(compose(base({ zones: [{ name: 'North', acres: 40, readings: [] }] })), null);
  });
  test('without the portfolio or crop health, those parts are left out quietly', () => {
    const b = compose(base({ peers: null, has: { 'change-alerts': true } }));
    assert.equal(b, null, 'no readings counted and no alerts');
    const c = compose(base({ peers: [peer(-0.2), peer(0.1), peer(-0.05), peer(0), peer(-0.1)], has: { 'change-alerts': true }, alerts: [{ category: 'below-minimum', title: 'Low', status: 'ack', created_at: at(5) }] }));
    assert.deepEqual([c.change, c.zones[0].trend, c.portfolio[0].standing, c.portfolio[0].words, c.portfolio[0].others], [null, null, null, null, 5]);
  });
});
