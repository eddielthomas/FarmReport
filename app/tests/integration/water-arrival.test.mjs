// water-arrival: the arrival clock through the API, its notices, consent and the switch.
// Made-up data only.
//   node scripts/dev/test.mjs --features farm-consent,farm-instruments,response-iq,water-arrival tests/integration/water-arrival.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.FARM_RF2 = '1';
const harness = await import('./harness.mjs');
const { setup, switchOn, state, agree, clean, upload, importedWindow } = await import('../fixtures/farm-instruments-setup.mjs');
const { arrivals, startOf, importedArrival } = await import('../fixtures/water-arrival-data.mjs');
const { checkFarm, checkAll } = await import('../../api/v1/farm/features/water-arrival/feature.mjs');

const CAP = 'water-arrival';
const NEEDED = ['farm-consent', 'farm-instruments', 'response-iq', CAP];
const H = 3_600_000;
let s; let fresh;
const path = (f = s.farm, qy = '') => `/farm/farms/${f}/water-arrival${qy}`;
// Nine usual waterings (30 cm after 2 h, 60 cm after 4 h), then a tenth that is late at both depths.
const usual = Array.from({ length: 9 }, () => ({ lag30: 2, lag60: 4 }));
const lateTenth = (extra = {}) => arrivals(s.zone, [...usual, { lag30: 7, lag60: null }], extra);
const after10 = startOf(9) + 2 * 24 * H;
const notices = () => s.all(`SELECT id, zone_id, status, close_reason, title, summary, evidence, dedup_key FROM farm.alert WHERE category = 'water-late' ORDER BY created_at`);

before(async () => {
  await harness.start();
  s = await setup(harness);
  [fresh] = await s.all('SELECT state, built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
});
after(harness.stop);
beforeEach(async () => {
  await switchOn(harness, NEEDED);
  await clean(harness);
  await harness.db.query(`DELETE FROM farm.alert WHERE category = 'water-late'`);
  await harness.db.query(`DELETE FROM email.outbox`);
  await agree(harness, s.farm, s.manager.tenant);
});

describe('the clock', () => {
  test('learned per probe from earlier waterings; the tenth is later than usual at both depths', async () => {
    await upload(harness, s.manager, s.farm, lateTenth());
    const r = await s.viewer.get(path());
    assert.equal(r.status, 200, r.text);
    const d = r.data;
    assert.deepEqual([d.state, d.consent, d.provisional, d.settings.min_arrivals, d.settings.spread_k], ['shown', true, true, 8, 3]);
    assert.equal(d.waterings.length, 10);
    const [tenth, ninth, , , , , , , second, first] = d.waterings;
    assert.ok([first, second].every((w) => w.depths.every((x) => x.probes.every((p) => p.status === 'unknown' && p.detail === 'not_enough_history'))));
    assert.equal(ninth.status, 'on_time');
    assert.ok(ninth.depths.every((x) => x.probes.every((p) => p.status === 'on_time')));
    const [shallow, deep] = tenth.depths;
    assert.deepEqual([shallow.depth_cm, deep.depth_cm], [30, 60]);
    assert.ok(shallow.probes.every((p) => p.status === 'delayed' && p.detail === 'arrived_late' && p.lag_h === 7));
    assert.ok(deep.probes.every((p) => p.status === 'delayed' && p.detail === 'no_rise' && p.lag_h === null));
    assert.deepEqual(shallow.probes[0].expected, { early_h: 0, late_h: 4, middle_h: 2 }, 'middle 2 h, at least +/- 2 h: the hourly readings and the hourly meter');
    assert.equal(shallow.probes[0].support.coverage, 'checked against the probe readings');
    assert.equal(tenth.zone_name, 'Center Pivot A');
    // The clock now: nine arrivals and one late one at 30 cm; at 60 cm nine of ten.
    const block = d.blocks.find((b) => b.zone_id === s.zone);
    const c30 = block.depths[0].probes[0].clock; const c60 = block.depths[1].probes[0].clock;
    assert.deepEqual([c30.state, c30.arrivals, c30.judged, c60.arrivals, c60.judged, c60.share], ['learned', 10, 10, 9, 10, 0.9]);
    assert.doesNotMatch(JSON.stringify(d), /wasted|leak|saving|yield/i);
  });
  test('a probe with a gap of more than two hours before its rise: cannot tell, never a guess', async () => {
    await upload(harness, s.manager, s.farm, lateTenth({ blankProbe: (port, t) => port === 1 && t > startOf(9) && t <= startOf(9) + 5 * H }));
    const tenth = (await s.viewer.get(path())).data.waterings[0];
    const p1 = tenth.depths[0].probes.find((p) => p.probe_label === 'Port1');
    assert.deepEqual([p1.status, p1.detail], ['unknown', 'gap_before_rise']);
    assert.match(p1.nextCheck, /missed readings/);
  });
  test('rain around a watering: it teaches nothing and is not judged', async () => {
    await upload(harness, s.manager, s.farm, lateTenth({ rain: (t) => (t === startOf(9) + 2 * H ? 4 : 0) }));
    const tenth = (await s.viewer.get(path())).data.waterings[0];
    assert.ok(tenth.depths.every((x) => x.probes.every((p) => p.status === 'unknown' && p.detail === 'rain')));
  });
  test('one zone only; another farm\'s zone is 404; bad input refused; nothing brought in: missing, not zero', async () => {
    const none = (await s.viewer.get(path())).data;
    assert.deepEqual([none.state, none.reason, none.waterings, none.blocks], ['unavailable', 'no_data', [], []]);
    await upload(harness, s.manager, s.farm, lateTenth());
    assert.ok((await s.viewer.get(path(s.farm, `?zone_id=${s.zone}`))).data.waterings.every((w) => w.zone_id === s.zone));
    for (const z of [s.otherZone, s.rivalZone, randomUUID()]) assert.equal((await s.viewer.get(path(s.farm, `?zone_id=${z}`))).status, 404);
    for (const qy of ['?zone_id=north', '?depth=30']) assert.equal((await s.viewer.get(path(s.farm, qy))).status, 400, qy);
    assert.deepEqual((await s.viewer.get(path())).data, (await s.viewer.get(path())).data, 'reading twice gives the same');
  });
  test('without the data agreement: unavailable, and nothing of the farm\'s own is shown', async () => {
    await upload(harness, s.manager, s.farm, lateTenth());
    await harness.db.query('DELETE FROM farm.farm_consent');
    const r = (await s.viewer.get(path())).data;
    assert.deepEqual([r.consent, r.state, r.reason, r.waterings, r.blocks], [false, 'unavailable', 'no_consent', [], []]);
  });
});

describe('notices', () => {
  test('one per late watering, only once, on screen, with no coordinates; not emailed once staff switch its emails off', async () => {
    await harness.db.query(`UPDATE platform.alert_kind_email SET emails = false WHERE kind = 'water-late'`);
    try {
      await upload(harness, s.manager, s.farm, lateTenth());
      assert.equal(await checkFarm(s.manager.tenant, s.farm, after10), 'raised');
      assert.equal(await checkFarm(s.manager.tenant, s.farm, after10), 'ok', 'running again changes nothing');
      const [n, ...more] = await notices();
      assert.deepEqual(more, []);
      assert.deepEqual([n.status, n.zone_id, n.evidence.origin, n.evidence.probes.length], ['open', s.zone, 'observed', 6]);
      assert.match(n.title, /later than usual reaching the probes in Center Pivot A/);
      assert.match(n.summary, /6 probes did not rise in the usual time/);
      assert.match(n.summary, /reason to check, not a diagnosis/);
      assert.doesNotMatch(`${n.title} ${n.summary}`, /°|\blat\b|\blon\b|wast|leak/i);
      assert.deepEqual(await s.all(`SELECT payload FROM email.outbox WHERE kind = 'farm_alert'`), [], 'its emails are switched off');
      const listed = await s.viewer.get(`/farm/alerts?farm_id=${s.farm}`);
      assert.ok(listed.data.some((a) => a.category === 'water-late'), 'customers who have the clock see its notices');
    } finally {
      await harness.db.query(`UPDATE platform.alert_kind_email SET emails = true WHERE kind = 'water-late'`);
    }
  });
  test('emailed through the alert path as well: its email switch is on from the start (694)', async () => {
    assert.deepEqual(await s.all(`SELECT emails FROM platform.alert_kind_email WHERE kind = 'water-late'`), [{ emails: true }]);
    await upload(harness, s.manager, s.farm, lateTenth());
    assert.equal(await checkFarm(s.manager.tenant, s.farm, after10), 'raised');
    const [n] = await notices();
    const mails = await s.all(`SELECT payload FROM email.outbox WHERE kind = 'farm_alert'`);
    assert.ok(mails.length >= 1 && mails.every((m) => m.payload.vars.changes[0].title === n.title));
  });
  test('closed when a later watering reaches the same probes on time', async () => {
    await upload(harness, s.manager, s.farm, lateTenth());
    await checkFarm(s.manager.tenant, s.farm, after10);
    // The first file runs two days past the tenth watering, so the next one is brought in after that.
    await upload(harness, s.manager, s.farm, arrivals(s.zone, [{ lag30: 2, lag60: 4 }], { first: 11 }));
    const eleventh = (await s.viewer.get(path())).data.waterings[0];
    assert.equal(eleventh.status, 'on_time', JSON.stringify(eleventh.depths.map((d) => d.probes.map((p) => p.detail))));
    assert.equal(await checkFarm(s.manager.tenant, s.farm, startOf(11) + 2 * 24 * H), 'ok');
    const [n] = await notices();
    assert.deepEqual([n.status, n.close_reason], ['resolved', 'passed']);
  });
  test('older than 14 days, simulated or reference records, no agreement, switched off: no notice', async () => {
    await upload(harness, s.manager, s.farm, lateTenth());
    assert.equal(await checkFarm(s.manager.tenant, s.farm, startOf(9) + 15 * 24 * H), 'ok');
    assert.deepEqual(await notices(), []);
    await harness.db.query('DELETE FROM farm.farm_consent');
    assert.equal(await checkFarm(s.manager.tenant, s.farm, after10), 'no_consent');
    await agree(harness, s.farm, s.manager.tenant);
    await state(harness, 'planned', [CAP]);
    assert.notEqual(await checkFarm(s.manager.tenant, s.farm, after10), 'raised');
    assert.deepEqual(await checkAll(after10), {}, 'off: no farm is looked at');
    assert.deepEqual(await notices(), []);
  });
  test('a simulated example that is late on screen never raises a notice', async () => {
    await harness.db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'basic')`, [s.manager.tenant]);
    const now = Date.now();
    for (let k = 0; k < 10; k++) {
      await importedArrival(harness, { tenant: s.manager.tenant, farm: s.farm, zone: s.zone, origin: 'simulated', at: now - (10 - k) * 86_400_000, onset30: k < 9 ? 1 : 9 });
    }
    const tenth = (await s.viewer.get(path())).data.waterings[0];
    assert.deepEqual([tenth.origin, tenth.status], ['simulated', 'delayed']);
    assert.equal(await checkFarm(s.manager.tenant, s.farm, now), 'ok');
    assert.deepEqual(await notices(), []);
  });
  test('the rival\'s check of our farm finds nothing', async () => {
    await upload(harness, s.manager, s.farm, lateTenth());
    assert.equal(await checkFarm(s.rival.tenant, s.farm, after10), 'no_farm');
    assert.deepEqual(await notices(), []);
  });
});

describe('reference and simulated windows', () => {
  test('a customer never sees them; a demo account sees them, labelled, even before its own agreement', async () => {
    await importedWindow(harness, { tenant: s.manager.tenant, farm: s.farm, zone: s.zone, origin: 'public_reference' });
    await importedWindow(harness, { tenant: s.manager.tenant, farm: s.farm, zone: s.zone, origin: 'simulated', day: '2026-08-30' });
    assert.deepEqual((await s.viewer.get(path())).data.waterings, []);
    await harness.db.query('DELETE FROM farm.farm_consent');
    await harness.db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'basic')`, [s.manager.tenant]);
    const demo = (await s.viewer.get(path())).data;
    assert.deepEqual(demo.waterings.map((w) => [w.origin, w.derived_from]).sort(), [['public_reference', 'imported'], ['simulated', 'imported']]);
    assert.deepEqual([...new Set(demo.blocks.map((b) => b.origin))].sort(), ['public_reference', 'simulated'], 'clocks never mix origins');
    assert.ok(demo.waterings.every((w) => w.depths.every((x) => x.probes.every((p) => p.support.coverage === 'as recorded by the source'))));
  });
});

describe('who may do what', () => {
  test('another customer gets 404; a viewer reads and has nothing to change', async () => {
    await upload(harness, s.manager, s.farm, lateTenth());
    assert.equal((await s.rival.get(path())).status, 404);
    assert.equal((await s.manager.get(path(s.rivalFarm))).status, 404);
    assert.equal((await s.viewer.get(path())).status, 200);
    assert.equal((await s.viewer.post(path(), {})).status, 404);
  });
  test('off refuses, paused reads, ResponseIQ off refuses', async () => {
    await state(harness, 'planned', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 403);
    await state(harness, 'paused', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 200);
    await state(harness, 'on', [CAP]);
    await state(harness, 'planned', ['response-iq']);
    assert.equal((await s.viewer.get(path())).status, 403);
  });
  test('the catalogue row is built with honest words; its switch is left alone', () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /provisional/);
    assert.match(fresh.limits_text, /reason to check, not a diagnosis/);
    assert.match(fresh.limits_text, /raise a farm alert, shown on screen and emailed to the people who get farm alerts\. Report\.Farm can switch these emails off\./);
    assert.doesNotMatch(fresh.limits_text, /not emailed/);
  });
});
