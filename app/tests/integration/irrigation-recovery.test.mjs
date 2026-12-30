// irrigation-recovery: recording repairs, the assessment through the API, consent and the switch.
// Made-up data only.
//   node scripts/dev/test.mjs --features farm-consent,farm-instruments,response-iq,irrigation-recovery tests/integration/irrigation-recovery.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.FARM_RF2 = '1';
const harness = await import('./harness.mjs');
const { setup, switchOn, state, agree, clean, upload } = await import('../fixtures/farm-instruments-setup.mjs');
const { arrivals, startOf, relabel, daysAgo } = await import('../fixtures/water-arrival-data.mjs');

const CAP = 'irrigation-recovery';
const NEEDED = ['farm-consent', 'farm-instruments', 'response-iq', CAP];
const H = 3_600_000;
let s; let fresh; let north;
const path = (f = s.farm) => `/farm/farms/${f}/irrigation-recovery`;
const repairs = (f = s.farm) => `${path(f)}/repairs`;
// Recent records: twenty waterings two days apart, the first 44 days ago.
const START = daysAgo(44);
const at = (k) => startOf(k, START);
// The repaired block: 30 cm rises for waterings 0-9, not 10-14, and after the repair as `back` says.
const blockA = (back = true, n = 20) => arrivals(s.zone, Array.from({ length: n }, (_, k) => ({ lag30: k < 10 || (k >= 15 && back) ? 2 : null, lag60: 4 })), { start: START });
// The nearby block: responds all along (or as `pattern` says).
const blockB = (pattern = () => true, n = 20) => relabel(arrivals(north, Array.from({ length: n }, (_, k) => ({ lag30: pattern(k) ? 2 : null, lag60: 4 })), { start: START, meter: 'North meter', gauge: 'North gauge' }), 'North');
// Found after watering 14's period, fixed two hours later.
const work = (over = {}) => ({ client_id: randomUUID(), zone_id: s.zone, found_at: new Date(at(14) + 30 * H).toISOString(), fixed_at: new Date(at(14) + 32 * H).toISOString(), work_order: 'WO-17', what: 'Cleared the blocked filter', ...over });
const list = async (who = s.viewer) => (await who.get(path())).data;

before(async () => {
  await harness.start();
  s = await setup(harness);
  [{ id: north }] = await s.all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom)
     SELECT tenant_id, farm_id, 'North block', 'field', ST_Translate(geom::geometry, 0, 0.003)::geography FROM farm.zone WHERE id = $1 RETURNING id`, [s.zone]);
  [fresh] = await s.all('SELECT state, built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
});
after(harness.stop);
beforeEach(async () => {
  await switchOn(harness, NEEDED);
  await harness.db.query('DELETE FROM farm.irrigation_repair');
  await clean(harness);
  await agree(harness, s.farm, s.manager.tenant);
});

describe('recording a repair', () => {
  test('both work-order times are required; the same one sent twice is stored once', async () => {
    const body = work();
    const made = await s.manager.post(repairs(), body);
    assert.equal(made.status, 201, made.text);
    assert.deepEqual([made.data.zone_name, made.data.work_order, made.data.what, made.data.by_you, made.data.withdrawn], ['Center Pivot A', 'WO-17', 'Cleared the blocked filter', true, false]);
    const again = await s.manager.post(repairs(), body);
    assert.deepEqual([again.status, again.data.id], [200, made.data.id]);
    assert.equal((await s.manager.post(repairs(s.otherFarm), { ...body, zone_id: s.otherZone })).status, 409, 'a client id used on another farm');
    for (const bad of [{ ...work(), fixed_at: undefined }, { ...work(), found_at: '2026-07-01 08:00' }, { ...work(), found_at: new Date(Date.now() + 9e8).toISOString(), fixed_at: new Date(Date.now() + 1e9).toISOString() }, { ...work(), extra: 1 }]) {
      assert.equal((await s.manager.post(repairs(), bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await s.manager.post(repairs(), work({ zone_id: s.rivalZone }))).status, 404, 'a block of another customer');
    assert.equal((await s.manager.post(repairs(), work({ zone_id: s.otherZone }))).status, 404, 'a block of another farm');
    assert.equal((await s.manager.post(repairs(), work({ visit_id: randomUUID() }))).status, 400, 'field visits are not on for this customer');
    let audit = [];
    for (let i = 0; i < 20 && !audit.length; i++) {   // the audit row is written after the answer
      audit = await s.all(`SELECT payload FROM iam.audit_event WHERE action = 'farm.irrigation_repair.recorded' AND resource_id = $1`, [made.data.id]);
      if (!audit.length) await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(audit.length, 1, 'recorded once, though sent twice');
    assert.equal(audit[0].payload.had_what, true);
    assert.ok(!JSON.stringify(audit[0].payload).includes('blocked filter'), 'the words typed are not copied into the audit log');
  });
  test('the page carries the farm\'s time zone; times entered on its clock are stored as the same instants', async () => {
    const { wallToIso } = await import('../../src/crm/features/irrigation-recovery/farm-time.ts');
    const [{ timezone: was }] = await s.all('SELECT timezone FROM farm.farm_profile WHERE id = $1', [s.farm]);
    await harness.db.query(`UPDATE farm.farm_profile SET timezone = 'America/Chicago' WHERE id = $1`, [s.farm]);
    try {
      assert.equal((await list()).time_zone, 'America/Chicago');
      // Found the evening before the spring change, fixed the morning after: 11 real hours.
      const found = wallToIso('2026-03-07T20:00', 'America/Chicago').iso;
      const fixed = wallToIso('2026-03-08T08:00', 'America/Chicago').iso;
      assert.deepEqual([found, fixed], ['2026-03-08T02:00:00.000Z', '2026-03-08T13:00:00.000Z']);
      const made = await s.manager.post(repairs(), work({ found_at: found, fixed_at: fixed }));
      assert.equal(made.status, 201, made.text);
      const [row] = await s.all('SELECT found_at, fixed_at FROM farm.irrigation_repair WHERE id = $1', [made.data.id]);
      assert.deepEqual([row.found_at.toISOString(), row.fixed_at.toISOString()], [found, fixed]);
      const shown = (await list()).repairs.find((r) => r.id === made.data.id);
      assert.deepEqual([new Date(shown.found_at).toISOString(), new Date(shown.fixed_at).toISOString()], [found, fixed]);
    } finally {
      await harness.db.query('UPDATE farm.farm_profile SET timezone = $2 WHERE id = $1', [s.farm, was]);
    }
  });
  test('a viewer records nothing; another customer gets 404', async () => {
    assert.equal((await s.viewer.post(repairs(), work())).status, 403);
    assert.equal((await s.rival.post(repairs(), work())).status, 404);
    assert.equal((await s.rival.get(path())).status, 404);
    assert.equal((await s.manager.get(path(s.rivalFarm))).status, 404);
  });
  test('a repair recorded by mistake is withdrawn, kept, and left out', async () => {
    const { data: r } = await s.manager.post(repairs(), work());
    assert.equal((await s.viewer.post(`${repairs()}/${r.id}/withdraw`, {})).status, 403);
    const w = await s.manager.post(`${repairs()}/${r.id}/withdraw`);
    assert.deepEqual([w.status, w.data.changed, w.data.repair.withdrawn], [200, true, true]);
    assert.equal((await s.manager.post(`${repairs()}/${r.id}/withdraw`, {})).data.changed, false, 'twice changes nothing');
    assert.equal((await s.manager.post(`${repairs()}/${r.id}/withdraw`, { reason: 'x' })).status, 400);
    assert.equal((await s.rival.post(`/farm/farms/${s.rivalFarm}/irrigation-recovery/repairs/${r.id}/withdraw`)).status, 404);
    const [row] = (await list()).repairs;
    assert.deepEqual([row.id, row.withdrawn, row.assessment], [r.id, true, null]);
  });
});

describe('the assessment', () => {
  test('restored: the response came back, beyond the nearby block and every placebo date', async () => {
    await upload(harness, s.manager, s.farm, blockA());
    await upload(harness, s.manager, s.farm, blockB());
    await s.manager.post(repairs(), work());
    const d = await list();
    assert.deepEqual([d.state, d.consent, d.provisional, d.settings.min_before, d.settings.min_gain], ['shown', true, true, 3, 0.5]);
    const a = d.repairs[0].assessment;
    assert.equal(a.state, 'restored', JSON.stringify(a.depths.map((x) => [x.depth_cm, x.state, x.detail])));
    const [shallow, deep] = a.depths;
    assert.deepEqual([shallow.before, shallow.after, shallow.comparison.blocks.map((b) => b.zone_id), shallow.gain], [{ responded: 0, of: 5 }, { responded: 5, of: 5 }, [north], 1]);
    assert.ok(shallow.placebo.dates >= 3);
    assert.equal(deep.state, 'was_responding');
    assert.match(a.headline, /^Restored/);
    assert.deepEqual((await list()), d, 'reading twice gives the same');
  });
  test('not restored: the response has not come back, and a visit is the next check', async () => {
    await upload(harness, s.manager, s.farm, blockA(false));
    await upload(harness, s.manager, s.farm, blockB());
    await s.manager.post(repairs(), work());
    const a = (await list()).repairs[0].assessment;
    assert.equal(a.state, 'not_restored');
    assert.match(a.depths[0].nextCheck, /Visit the block/);
    assert.ok(a.follow_up.due);
  });
  test('a change in the nearby block too is not put down to the repair', async () => {
    await upload(harness, s.manager, s.farm, blockA());
    await upload(harness, s.manager, s.farm, blockB((k) => k < 10 || k >= 15));
    await s.manager.post(repairs(), work());
    const a = (await list()).repairs[0].assessment;
    assert.deepEqual([a.state, a.detail], ['not_enough_data', 'change_not_beyond_comparison']);
  });
  test('too early: one watering since the repair, with a follow-up date', async () => {
    await upload(harness, s.manager, s.farm, blockA(true, 16));
    await upload(harness, s.manager, s.farm, blockB(undefined, 16));
    await s.manager.post(repairs(), work());
    const a = (await list()).repairs[0].assessment;
    assert.equal(a.state, 'too_early');
    assert.equal(a.depths[0].after.of, 1);
    assert.ok(new Date(a.follow_up.due) >= new Date(at(15)));
  });
  test('without the data agreement: the repairs are listed, each says the records are not used', async () => {
    await upload(harness, s.manager, s.farm, blockA());
    await s.manager.post(repairs(), work());
    await harness.db.query('DELETE FROM farm.farm_consent');
    const d = await list();
    assert.equal(d.consent, false);
    assert.deepEqual([d.repairs.length, d.repairs[0].assessment.state, d.repairs[0].assessment.reason], [1, 'unavailable', 'no_consent']);
  });
  test('no repairs: missing, not zero', async () => {
    const d = await list();
    assert.deepEqual([d.state, d.reason, d.repairs], ['unavailable', 'no_repairs', []]);
    assert.equal((await s.viewer.get(`${path()}?zone_id=${s.zone}`)).status, 400);
  });
});

describe('the switch', () => {
  test('off refuses, paused reads but records nothing, ResponseIQ off refuses', async () => {
    await state(harness, 'planned', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 403);
    assert.equal((await s.manager.post(repairs(), work())).status, 403);
    await state(harness, 'paused', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 200);
    assert.equal((await s.manager.post(repairs(), work())).status, 403);
    await state(harness, 'on', [CAP]);
    await state(harness, 'planned', ['response-iq']);
    assert.equal((await s.viewer.get(path())).status, 403);
  });
  test('the catalogue row is built with honest words; its switch is left alone', () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /provisional/);
    assert.match(fresh.limits_text, /does not say why/);
    assert.match(fresh.limits_text, /changes nothing on the farm/);
  });
});
