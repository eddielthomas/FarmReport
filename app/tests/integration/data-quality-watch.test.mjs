// data-quality-watch: instrument faults for whoever looks after them. No alerts, nothing sent.
// Made-up data only.
//   node scripts/dev/test.mjs --features farm-instruments,data-quality-watch tests/integration/data-quality-watch.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.FARM_RF2 = '1';
const harness = await import('./harness.mjs');
const { records, H, HEADER } = await import('../fixtures/farm-instruments-data.mjs');
const { setup, switchOn, state, agree, clean, upload } = await import('../fixtures/farm-instruments-setup.mjs');

const CAP = 'data-quality-watch';
const NEEDED = ['farm-consent', 'farm-instruments', CAP];
const T0 = Date.UTC(2026, 6, 10, 6);
const JULY = '?from=2026-07-08&to=2026-07-13';
let s; let fresh;
const path = (f = s.farm, qy = JULY) => `/farm/farms/${f}/data-quality${qy}`;
const issuesOf = (page, label) => page.instruments.find((i) => i.label === label).issues.map((x) => x.code);

before(async () => {
  await harness.start();
  s = await setup(harness);
  [fresh] = await s.all('SELECT state, built, limits_text FROM platform.capability WHERE id = $1', [CAP]);
});
after(harness.stop);
beforeEach(async () => {
  await switchOn(harness, NEEDED);
  await clean(harness);
  await agree(harness, s.farm, s.manager.tenant);
});

describe('faults', () => {
  test('a stuck probe, a meter that went backwards and failed readings are listed; healthy ones are not', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, {
      water: [[T0, 3, 6000]], stuck: 4, reset: T0 + 30 * H, blankProbe: (port, t) => port === 6 && t % (5 * H) === 0,
      rise: (port, t) => ((t / H) % 3) * 0.001,
    }));
    const r = await s.viewer.get(path());
    assert.equal(r.status, 200, r.text);
    const page = r.data;
    assert.deepEqual(issuesOf(page, 'Port4'), ['stuck']);
    assert.deepEqual(issuesOf(page, 'Main meter'), ['meter_reset']);
    assert.deepEqual(issuesOf(page, 'Port6'), ['failed_readings']);
    assert.deepEqual(issuesOf(page, 'Port1'), []);
    assert.equal(page.instruments.find((i) => i.label === 'Port1').cadence_min, 60);
    const stuck = page.instruments.find((i) => i.label === 'Port4').issues[0];
    assert.ok(stuck.title && stuck.check, 'each issue has words and a check');
    assert.deepEqual([page.counts.stuck, page.counts.meter_reset, page.with_issues], [1, 1, 3]);
    assert.match(page.audience, /not alerts and nothing is sent/);
    assert.equal(page.provisional, true);
    assert.equal((await s.all('SELECT count(*)::int AS n FROM farm.alert'))[0].n, 0, 'no alerts raised');
    assert.equal((await s.all(`SELECT count(*)::int AS n FROM email.outbox WHERE kind = 'feature'`))[0].n, 0, 'no email queued');
  });
  test('missing intervals and a stopped logger', async () => {
    const text = records(s.zone, { days: 4 }).split('\n').filter((line) => !(line.startsWith('Rain gauge') && line.includes('2026-07-09T1'))).join('\n');
    await upload(harness, s.manager, s.farm, text);
    const page = (await s.viewer.get(path(s.farm, '?from=2026-07-08&to=2026-07-13'))).data;
    const gauge = page.instruments.find((i) => i.label === 'Rain gauge');
    assert.deepEqual(gauge.issues.map((x) => x.code), ['missing_interval', 'stopped']);
    assert.equal(gauge.issues[0].missed, 10);
  });
  test('a clock ahead of the time the file came in', async () => {
    const soon = new Date(Date.now() + 3 * H).toISOString();
    await upload(harness, s.manager, s.farm, `${HEADER}\nPort1,probe,${s.zone},30,${soon},0.2,m3/m3\n`);
    const page = (await s.viewer.get(path(s.farm, ''))).data;
    assert.ok(issuesOf(page, 'Port1').includes('clock_ahead'));
  });
  test('failed readings stay missing; nothing in the period is said as such', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { days: 2 }));
    const page = (await s.viewer.get(path(s.farm, '?from=2026-09-01&to=2026-09-03'))).data;
    assert.ok(page.instruments.every((i) => i.readings === 0 && i.issues.map((x) => x.code).join() === 'no_readings'));
  });
  test('without the data agreement: unavailable, nothing listed', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { days: 2 }));
    await harness.db.query('DELETE FROM farm.farm_consent');
    const page = (await s.viewer.get(path())).data;
    assert.deepEqual([page.consent, page.reason, page.instruments], [false, 'no_consent', []]);
  });
  test('without the data agreement the default period does not reveal the newest reading day', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { days: 2 }));
    const given = (await s.viewer.get(path(s.farm, ''))).data;
    const newest = given.period.to;
    await harness.db.query('DELETE FROM farm.farm_consent');
    const page = (await s.viewer.get(path(s.farm, ''))).data;
    assert.equal(page.reason, 'no_consent');
    assert.notEqual(page.period.to, newest, 'period ends today, not on the newest reading');
  });
  test('reading twice gives the same; bad periods are refused', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { days: 2 }));
    assert.deepEqual((await s.viewer.get(path())).data, (await s.viewer.get(path())).data);
    for (const qy of ['?from=x', '?to=2026-02-30', '?from=2026-08-01&to=2026-07-01', '?from=2024-01-01&to=2026-07-01', '?days=3']) {
      assert.equal((await s.viewer.get(path(s.farm, qy))).status, 400, qy);
    }
  });
  test('a customer never sees reference or simulated instruments; a demo account does', async () => {
    await harness.db.query(`INSERT INTO farm.instrument (tenant_id, farm_id, zone_id, label, kind, depth_cm, origin) VALUES ($1, $2, $3, 'Sim probe', 'probe_theta', 30, 'simulated')`, [s.manager.tenant, s.farm, s.zone]);
    assert.deepEqual((await s.viewer.get(path())).data.instruments, []);
    await harness.db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'basic')`, [s.manager.tenant]);
    assert.deepEqual((await s.viewer.get(path())).data.instruments.map((i) => [i.label, i.origin]), [['Sim probe', 'simulated']]);
  });
});

describe('who may do what', () => {
  test('another customer gets 404; a viewer reads; there is nothing to change', async () => {
    assert.equal((await s.rival.get(path())).status, 404);
    assert.equal((await s.manager.get(path(s.rivalFarm))).status, 404);
    assert.equal((await s.viewer.get(path())).status, 200);
    assert.equal((await s.manager.post(path(s.farm, ''), {})).status, 404);
  });
  test('off refuses, paused reads, farm instruments off refuses', async () => {
    await state(harness, 'planned', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 403);
    await state(harness, 'paused', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 200);
    await state(harness, 'on', [CAP]);
    await state(harness, 'planned', ['farm-instruments']);
    assert.equal((await s.viewer.get(path())).status, 403);
  });
  test('the catalogue row is built with honest words; its switch is left alone', () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /sends no alerts or emails/);
  });
});
