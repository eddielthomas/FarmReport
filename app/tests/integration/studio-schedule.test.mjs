// The Twin Studio's "Every week" button against the real schedule API: it reads the farm's
// schedule first, never replaces one without asking, and when the person agrees the same
// people keep getting the report. The rule itself is src/crm/pages/farm/studio/weekly-schedule.ts.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Nothing here may reach the real services.
Object.assign(process.env, { SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/', NWS_BASE_URL: 'http://127.0.0.1:9', PYTHON_BIN: process.execPath, LAND_READER_SCRIPT: 'missing.mjs' });
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const { planWeekly, weeklyBody, ScheduleMismatch } = await import('../../src/crm/pages/farm/studio/weekly-schedule.ts');

const FEATURES = ['reports', 'report.field', 'scan.optical', 'crop-health', 'zone-rules', 'change-alerts', 'scan.weather', 'weather-alerts', 'scan.land', 'land-profile'];
let buyer; let ops; let grower; let rival; let farm; let farm2;
const schedules = async (who = buyer) => (await who.get('/farm/reports/schedules')).data;
// What the button does, step by step, as the page does it.
async function everyWeek(who, agree) {
  const plan = planWeekly(await schedules(who), farm, 'field');
  if (plan.step === 'already') return { plan };
  if (plan.step === 'ask' && !agree) return { plan };
  const r = await who.post('/farm/reports/schedule', weeklyBody(farm, 'field', plan.step === 'ask' ? plan.schedule : null));
  return { plan, r };
}

before(async () => {
  await start();
  [buyer, ops, grower, rival] = await Promise.all([login('buyer', 'demo-buyer'), login('ops', 'demo-buyer'), login('grower', 'demo-buyer'), login('admin', 'acme-produce')]);
  [{ id: farm }] = (await db.query('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [ops.tenant])).rows;
  [{ id: farm2 }] = (await db.query(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Studio second farm') RETURNING id`, [ops.tenant])).rows;
});
after(stop);
beforeEach(async () => {
  await db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', ['on', FEATURES]);
  await db.query('DELETE FROM farm.report_schedule');
});

test('nothing set up: one is made, emailed to the person who clicked', async () => {
  const { plan, r } = await everyWeek(buyer);
  assert.equal(plan.step, 'create');
  assert.equal(r.status, 201, r.text);
  const [s] = await schedules();
  assert.equal(s.cadence, 'weekly');
  assert.deepEqual(s.recipients, ['buyer@demo-buyer.demo']);
});

test('a monthly schedule for two people is not touched until the person agrees', async () => {
  const set = await buyer.post('/farm/reports/schedule', { farm_id: farm, report_type: 'field', cadence: 'monthly', recipients: ['ops@demo-buyer.demo', 'grower@demo-buyer.demo'] });
  assert.equal(set.status, 201, set.text);
  const before = await schedules();
  const asked = await everyWeek(buyer, false);
  assert.equal(asked.plan.step, 'ask');
  assert.equal(asked.r, undefined);
  assert.deepEqual(await schedules(), before);
  // They agree: weekly now, and both people still get it.
  const { r } = await everyWeek(buyer, true);
  assert.equal(r.status, 201, r.text);
  const after = await schedules();
  assert.equal(after.length, 1);
  assert.equal(after[0].id, before[0].id);
  assert.equal(after[0].cadence, 'weekly');
  assert.deepEqual([...after[0].recipients].sort(), ['grower@demo-buyer.demo', 'ops@demo-buyer.demo']);
});

test('already weekly: nothing is sent, and running it twice changes nothing', async () => {
  await buyer.post('/farm/reports/schedule', { farm_id: farm, report_type: 'field', cadence: 'weekly', recipients: ['grower@demo-buyer.demo'] });
  const before = await schedules();
  for (let i = 0; i < 2; i++) {
    const { plan, r } = await everyWeek(buyer, true);
    assert.equal(plan.step, 'already');
    assert.equal(r, undefined);
  }
  assert.deepEqual(await schedules(), before);
});

test('a viewer cannot schedule, and another customer neither sees the schedule nor reaches the farm', async () => {
  await buyer.post('/farm/reports/schedule', { farm_id: farm, report_type: 'field', cadence: 'monthly', recipients: ['ops@demo-buyer.demo'] });
  for (const who of [grower, ops]) {   // a viewer, and operations people who do not make reports
    const r = await who.post('/farm/reports/schedule', weeklyBody(farm, 'field', null));
    assert.equal(r.status, 403, r.text);
  }
  assert.deepEqual(await schedules(rival), []);
  const { plan, r } = await everyWeek(rival, true);
  assert.equal(plan.step, 'create');
  assert.equal(r.status, 404, r.text);
  const [s] = await schedules();
  assert.equal(s.cadence, 'monthly');
});

test("a question about one farm, answered after picking another farm, changes neither farm", async () => {
  assert.equal((await buyer.post('/farm/reports/schedule', { farm_id: farm, report_type: 'field', cadence: 'monthly', recipients: ['ops@demo-buyer.demo'] })).status, 201);
  assert.equal((await buyer.post('/farm/reports/schedule', { farm_id: farm2, report_type: 'field', cadence: 'daily', recipients: ['grower@demo-buyer.demo', 'buyer@demo-buyer.demo'] })).status, 201);
  const before = await schedules();
  const plan = planWeekly(before, farm, 'field');
  assert.equal(plan.step, 'ask');
  // The page now shows farm 2, and the person clicks "Change to every week" on the old question.
  assert.throws(() => weeklyBody(farm2, 'field', plan.schedule), ScheduleMismatch);
  assert.deepEqual(await schedules(), before);
  const two = (await schedules()).find((s) => s.farm_id === farm2);
  assert.equal(two.cadence, 'daily');
  assert.deepEqual([...two.recipients].sort(), ['buyer@demo-buyer.demo', 'grower@demo-buyer.demo']);
});
