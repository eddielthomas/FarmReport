// The staff health page: who may look, what each number counts, what is kept back, and
// that looking changes nothing.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.EMAIL_DRAIN_DISABLED = '1';   // or the server would send the mail these tests leave waiting
const harness = await import('./harness.mjs');
const { start, stop, login, raw } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];

const TABLES = ['farm.scan', 'farm.weather_forecast', 'farm.land_profile', 'email.outbox', 'platform.event_cursor', 'platform.event', 'farm.report_schedule', 'billing.credit_hold'];
const CAPS = ['scan.weather', 'weather-alerts', 'scan.land', 'land-profile'];
const KINDS = { scans: ['failed', 'skipped', 'stuck'], forecasts: ['old', 'failed'], land: ['failed', 'stuck'], emails: ['waiting', 'retrying', 'set_aside'],
  events: ['failing', 'behind'], reports: ['skipped', 'late', 'empty'], credits: ['overdue', 'open'] };
const SECRETS = ['abc123SECRET', 'BODY-TEXT', 'jane.doe', 're_abcdefgh12345678', 'hunter2'];

let admin; let owner; let manager; let viewer; let rival;
let demo; let acme;   // { tenant, farm, zone? }
const more = {};      // extra farms of the demo customer, by name

const ago = (minutes) => new Date(Date.now() - minutes * 60_000);
const newFarm = async (tenant, name, status = 'active') =>
  (await one('INSERT INTO farm.farm_profile (tenant_id, name, status) VALUES ($1, $2, $3) RETURNING id', [tenant, name, status])).id;
const health = async () => { const r = await admin.get('/farm/ops-health'); assert.equal(r.status, 200, r.text); return r; };
const check = async (id) => (await health()).data.sections.find((s) => s.id === id);
const listOf = (id, query = '') => admin.get(`/farm/ops-health/${id}${query}`);
const state = (s, ids = CAPS) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);

// --- what goes wrong, one row at a time ---------------------------------------------
const scan = (who, status, minutes, { error = null, summary = null, source = 'scan.optical' } = {}) => db.query(
  `INSERT INTO farm.scan (tenant_id, farm_id, source, status, error, result_summary, started_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
  [who.tenant, who.farm, source, status, error, summary && JSON.stringify(summary), ago(minutes)]);
const forecast = (tenant, farm, { fetched = null, error = null, supported = true, next = -60 } = {}) => db.query(
  `INSERT INTO farm.weather_forecast (farm_id, tenant_id, source, supported, lat, lon, fetched_at, error, next_try_at) VALUES ($1, $2, 'test', $3, 42.03, -93.62, $4, $5, $6)`,
  [farm, tenant, supported, fetched === null ? null : ago(fetched), error, ago(next)]);
const land = (tenant, farm, outline, { soil = { data: {} }, crops = { data: {} }, terrain = { data: {} }, working = null } = {}) => db.query(
  `INSERT INTO farm.land_profile (outline_id, tenant_id, farm_id, shape, soil, crops, terrain, working_since, next_try_at) VALUES ($1, $2, $3, 'x', $4::jsonb, $5::jsonb, $6::jsonb, $7, $8)`,
  [outline, tenant, farm, JSON.stringify(soil), JSON.stringify(crops), JSON.stringify(terrain), working === null ? null : ago(working), ago(-30)]);
const email = (tenant, status, minutes, { attempts = 0, error = null, updated = 0, template = 'farmAlert' } = {}) => db.query(
  `INSERT INTO email.outbox (tenant_id, kind, recipient_email, payload, status, attempts, last_error, created_at, updated_at, next_attempt_at)
   VALUES ($1, 'farm_alert', 'jane.doe@example.com', $2::jsonb, $3, $4, $5, $6, $7, $8)`,
  [tenant, JSON.stringify({ template_key: template, vars: { note: 'BODY-TEXT of the message' } }), status, attempts, error, ago(minutes), ago(updated), ago(-5)]);
const event = (type, minutes) => db.query('INSERT INTO platform.event (tenant_id, farm_id, type, created_at) VALUES ($1, $2, $3, $4)', [demo.tenant, demo.farm, type, ago(minutes)]);
const cursor = (subscriber, { read = 0, failures = 0, error = null } = {}) => db.query(
  `INSERT INTO platform.event_cursor (subscriber, last_id, failures, last_error, next_try_at) VALUES ($1, $2, $3, $4, $5)`, [subscriber, read, failures, error, ago(-2)]);
const schedule = (tenant, farm, kind, cadence, { skip = null, ran = null, made = 60, active = true, next = -10 } = {}) => db.query(
  `INSERT INTO farm.report_schedule (tenant_id, farm_id, report_type, cadence, active, last_skip_reason, last_run_at, created_at, next_run_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
  [tenant, farm, kind, cadence, active, skip, ran === null ? null : ago(ran), ago(made), ago(next)]);
const hold = (tenant, farm, capability, ref, minutes, { held = 0, charged = true, status = 'held' } = {}) => db.query(
  `INSERT INTO billing.credit_hold (tenant_id, capability_id, farm_id, ref, status, charged, held, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
  [tenant, capability, farm, ref, status, charged, held, ago(minutes)]);

const HOUR = 60; const DAY = 24 * 60;
async function everythingWrong() {
  await scan(demo, 'complete', 2 * HOUR); await scan(demo, 'complete', 3 * DAY);
  await scan(demo, 'failed', HOUR, { error: 'reader said no: token=abc123SECRET' });
  await scan(acme, 'failed', 3 * DAY, { error: 'abandoned' });
  await scan(demo, 'skipped', 5 * HOUR, { error: 'not_enough_credits', summary: { needed: 4, available: 1 } });
  await scan(acme, 'running', 30 * HOUR);                      // far past six hours
  await scan(demo, 'running', 5);                              // at work now
  await scan(demo, 'failed', 9 * DAY, { error: 'long ago' });  // older than the week

  await forecast(demo.tenant, demo.farm, { fetched: 2 * HOUR, error: 'the forecast office answered 503' });   // failed, the last one still in use
  await forecast(acme.tenant, acme.farm, { fetched: 20 * HOUR });                                              // old
  await forecast(demo.tenant, more.fresh, { fetched: HOUR, next: -30 });                                       // fine
  await forecast(demo.tenant, more.abroad, { supported: false });                                              // not covered: not a fault
  await forecast(demo.tenant, more.busy, { next: -8 });                                                        // being fetched this minute
  await forecast(demo.tenant, more.never, { error: 'no address for this place' });                             // never had one
  await forecast(demo.tenant, more.closed, { fetched: 90 * HOUR });                                            // a farm that is no longer active
  await forecast(demo.tenant, more.offshore, { supported: false, error: 'HTTP 500 from points' });             // not covered, and looking it up again failed: still not a fault

  await land(demo.tenant, demo.farm, demo.zone, { soil: { failed: true }, terrain: { failed: true } });
  await land(acme.tenant, acme.farm, acme.farm, { working: 30 });
  await land(demo.tenant, more.fresh, more.fresh);                                                             // fine
  await land(demo.tenant, demo.farm, demo.farm, { crops: { failed: true } });                                  // the farm's own outline, now that it has a zone: out of date
  await land(demo.tenant, demo.farm, '00000000-0000-4000-8000-000000000001', { soil: { failed: true } });      // a zone that was deleted

  await email(demo.tenant, 'queued', 3);
  await email(acme.tenant, 'queued', 40, { attempts: 2, error: 'refused: api_key=re_abcdefgh12345678' });
  await email(demo.tenant, 'sending', 1);
  await email(demo.tenant, 'dead_letter', 2 * DAY, { attempts: 5, error: 'no_template', template: 'gone' });
  await email(demo.tenant, 'dead_letter', 30 * DAY, { attempts: 5, error: 'old news', updated: 9 * DAY });     // set aside more than a week ago
  await email(demo.tenant, 'sent', 10);

  await event('alert.created.v1', 20); await event('alert.created.v1', 1); await event('report.created.v1', 2); await event('ingest.scan.completed.v1', 50);
  const { last } = await one('SELECT max(id) AS last FROM platform.event');
  await cursor('action-cards:alert.created.v1');
  await cursor('digest:report.created.v1', { failures: 3, error: 'cannot reach it with Bearer hunter2' });
  await cursor('tidy:ingest.scan.completed.v1', { read: last });

  await schedule(demo.tenant, demo.farm, 'field', 'weekly', { skip: 'not_enough_credits', ran: 9 * DAY, made: 30 * DAY });
  await schedule(acme.tenant, acme.farm, 'field', 'daily', { ran: 3 * DAY, made: 30 * DAY });
  await schedule(demo.tenant, null, 'season-note', 'monthly', { skip: 'nothing_to_report', made: 40 * DAY });
  await schedule(demo.tenant, more.fresh, 'field', 'weekly', { ran: 2 * DAY, made: 30 * DAY });               // on time
  await schedule(demo.tenant, more.busy, 'field', 'daily');                                                    // set up an hour ago, first run still to come
  await schedule(demo.tenant, more.never, 'field', 'weekly', { skip: 'paused', active: false });               // stopped by the customer

  await hold(demo.tenant, demo.farm, 'scan.optical', 'scan:one', 8 * HOUR, { held: 12 });
  await hold(acme.tenant, null, 'report.field', 'report:two', 7 * HOUR, { charged: false });
  await hold(demo.tenant, demo.farm, 'report.field', 'report:three', 2, { held: 90 });
  await hold(demo.tenant, demo.farm, 'report.field', 'report:four', 3 * DAY, { held: 90, status: 'settled' });
}

before(async () => {
  await start();
  await state('on');
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  [admin, owner, manager, viewer, rival] = await Promise.all([login('admin', 'demo-buyer'), login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  const farm = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [admin.tenant]);
  demo = { tenant: admin.tenant, farm: farm.id, zone: (await one('SELECT id FROM farm.zone WHERE farm_id = $1', [farm.id])).id };
  acme = { tenant: rival.tenant, farm: await newFarm(rival.tenant, 'Acme Orchard') };
  for (const name of ['fresh', 'abroad', 'busy', 'never', 'offshore']) more[name] = await newFarm(demo.tenant, `Farm ${name}`);
  more.closed = await newFarm(demo.tenant, 'Farm closed', 'archived');
});
after(stop);
beforeEach(async () => {
  await state('on');
  await db.query(`UPDATE iam.tenant SET status = 'active' WHERE id = ANY($1)`, [[demo.tenant, acme.tenant]]);
  for (const t of TABLES) await db.query(`DELETE FROM ${t}`);
});

describe('who may look', () => {
  test('staff may; customers of any role, and people not signed in, may not', async () => {
    for (const path of ['/farm/ops-health', '/farm/ops-health/scans', '/farm/ops-health/emails?kind=waiting']) {
      assert.equal((await admin.get(path)).status, 200, path);
      for (const [who, name] of [[owner, 'owner'], [manager, 'manager'], [viewer, 'viewer'], [rival, 'another customer\'s owner']]) {
        const r = await who.get(path);
        assert.deepEqual([r.status, r.json.error, r.data], [403, 'operator_required', undefined], `${name} ${path}`);
      }
      assert.equal((await raw('GET', path)).status, 401, `signed out ${path}`);
    }
  });
  test('there is nothing to change: no route writes, for staff either', async () => {
    await everythingWrong();
    for (const who of [admin, viewer]) for (const method of ['post', 'put', 'del']) for (const path of ['/farm/ops-health', '/farm/ops-health/emails', '/farm/ops-health/credits']) {
      assert.equal((await who[method](path, {})).status, 404, `${method} ${path}`);
    }
  });
});

describe('when all is well', () => {
  test('every check runs, every number is zero and nothing is called wrong', async () => {
    const { data } = await health();
    assert.deepEqual([data.wrong, data.unchecked, data.sections.map((s) => s.id)], [0, 0, Object.keys(KINDS)]);
    for (const s of data.sections) {
      assert.deepEqual([s.wrong, s.rows, Object.keys(s.counts), Object.values(s.counts).some(Boolean)], [[], [], KINDS[s.id], false], s.id);
    }
    assert.ok(Math.abs(Date.parse(data.checked_at) - Date.now()) < 60_000);
    assert.equal(data.limits.scan_stuck_hours, 6);
  });
  test('work going as it should is counted and not called wrong', async () => {
    await scan(demo, 'complete', 30); await scan(demo, 'running', 5, { source: 'scan.radar' });
    await email(demo.tenant, 'queued', 1); await hold(demo.tenant, demo.farm, 'scan.optical', 'scan:now', 3, { held: 4 });
    await forecast(demo.tenant, demo.farm, { fetched: 30, next: -30 }); await land(demo.tenant, demo.farm, demo.zone);
    await schedule(demo.tenant, demo.farm, 'field', 'weekly', { ran: DAY, made: 30 * DAY });
    await event('alert.created.v1', 1); await cursor('action-cards:alert.created.v1');
    const { data } = await health();
    assert.deepEqual([data.wrong, data.unchecked], [0, 0], JSON.stringify(data.sections.filter((s) => s.wrong.length)));
    const by = Object.fromEntries(data.sections.map((s) => [s.id, s]));
    assert.deepEqual(by.scans.outcomes, { complete: { day: 1, week: 1 }, failed: { day: 0, week: 0 }, skipped: { day: 0, week: 0 }, running: { day: 1, week: 1 } });
    assert.deepEqual([by.emails.counts.waiting, by.credits.counts.open, by.credits.credits_overdue, by.events.subscribers], [1, 1, 0, 1]);
  });
  test('what is not there stays missing: no "oldest" without mail, no farm on work for a whole account', async () => {
    assert.equal((await check('emails')).oldest_waiting_at, null);
    await hold(acme.tenant, null, 'report.field', 'report:two', 7 * HOUR, { charged: false });
    await scan(demo, 'failed', 10); await forecast(demo.tenant, more.never, { error: 'no address for this place' });
    await schedule(demo.tenant, null, 'season-note', 'daily', { made: 3 * DAY });
    const [h] = (await check('credits')).rows; const [s] = (await check('scans')).rows; const [f] = (await check('forecasts')).rows; const [r] = (await check('reports')).rows;
    assert.deepEqual([h.farm, h.held, h.charged], [null, 0, false]);
    assert.deepEqual([s.error, s.needed, s.available], [null, null, null]);
    assert.deepEqual([f.kind, f.at], ['old', null], 'never fetched has no time, not a made-up one');
    assert.deepEqual([r.kind, r.at, r.farm], ['late', null, null]);
  });
});

describe('when things are wrong', () => {
  beforeEach(everythingWrong);

  test('scans: by outcome for the day and the week, the newest trouble first', async () => {
    const s = await check('scans');
    assert.deepEqual(s.outcomes, { complete: { day: 1, week: 2 }, failed: { day: 1, week: 2 }, skipped: { day: 1, week: 1 }, running: { day: 1, week: 2 } });
    assert.deepEqual([s.counts, s.wrong], [{ failed: 2, skipped: 1, stuck: 1 }, ['failed', 'skipped', 'stuck']]);
    assert.deepEqual(s.rows.map((r) => [r.kind, r.customer, r.farm, r.scan, r.error]), [
      ['failed', 'Demo Buyer Co', 'Demo Corn Farm', 'Crop-health scan', 'reader said no: token=[hidden]'],
      ['skipped', 'Demo Buyer Co', 'Demo Corn Farm', 'Crop-health scan', 'not_enough_credits'],
      ['stuck', 'Acme Produce Co.', 'Acme Orchard', 'Crop-health scan', null],
      ['failed', 'Acme Produce Co.', 'Acme Orchard', 'Crop-health scan', 'abandoned'],
    ]);
    assert.deepEqual([s.rows[1].needed, s.rows[1].available], [4, 1]);
  });
  test('scans: a failure earlier in the week is counted but no longer called wrong', async () => {
    await db.query(`DELETE FROM farm.scan WHERE status IN ('skipped', 'running') OR (status = 'failed' AND started_at > now() - interval '1 day')`);
    const s = await check('scans');
    assert.deepEqual([s.counts.failed, s.outcomes.failed, s.wrong], [1, { day: 0, week: 1 }, []]);
  });
  test('forecasts: old ones and failed refreshes, only where a forecast is expected', async () => {
    const s = await check('forecasts');
    assert.deepEqual([s.counts, s.wrong], [{ old: 2, failed: 1 }, ['old', 'failed']]);
    assert.deepEqual(s.rows.map((r) => [r.kind, r.customer, r.farm, r.error]), [
      ['old', 'Demo Buyer Co', 'Farm never', 'no address for this place'],
      ['old', 'Acme Produce Co.', 'Acme Orchard', null],
      ['failed', 'Demo Buyer Co', 'Demo Corn Farm', 'the forecast office answered 503'],
    ]);
    await state('paused', ['weather-alerts']);
    assert.deepEqual((await check('forecasts')).counts, { old: 0, failed: 0 }, 'a forecast nobody is owed is not a fault');
  });
  test('land: lookups with no answer and lookups that never finished, for outlines that still exist', async () => {
    const s = await check('land');
    assert.deepEqual([s.counts, s.wrong], [{ failed: 1, stuck: 1 }, ['failed', 'stuck']]);
    const failed = s.rows.find((r) => r.kind === 'failed'); const stuck = s.rows.find((r) => r.kind === 'stuck');
    assert.deepEqual([failed.customer, failed.farm, failed.field, failed.parts], ['Demo Buyer Co', 'Demo Corn Farm', 'Center Pivot A', ['soil', 'terrain']]);
    assert.deepEqual([stuck.customer, stuck.farm, stuck.field, stuck.parts], ['Acme Produce Co.', 'Acme Orchard', null, []]);
    assert.ok(Date.parse(failed.next_try_at) > Date.now());
  });
  test('emails: waiting, failed and set aside, with how long the oldest has waited', async () => {
    const s = await check('emails');
    assert.deepEqual([s.counts, s.wrong], [{ waiting: 2, retrying: 1, set_aside: 1 }, ['set_aside', 'oldest']]);
    assert.ok(Math.abs(Date.parse(s.oldest_waiting_at) - ago(40).getTime()) < 60_000);
    assert.deepEqual(s.rows.map((r) => [r.kind, r.customer, r.to, r.attempts, r.error, r.about]), [
      ['set_aside', 'Demo Buyer Co', 'j…@example.com', 5, 'no_template', 'farm_alert'],
      ['retrying', 'Acme Produce Co.', 'j…@example.com', 2, 'refused: api_key=[hidden]', 'farm_alert'],
      ['waiting', 'Demo Buyer Co', 'j…@example.com', 0, null, 'farm_alert'],
      ['waiting', 'Demo Buyer Co', 'j…@example.com', 0, null, 'farm_alert'],
    ]);
    assert.ok(s.rows.every((r) => !('template' in r)), 'the template\'s code name is not sent');
    await db.query(`DELETE FROM email.outbox WHERE attempts > 0`);
    assert.deepEqual((await check('emails')).wrong, [], 'mail a few minutes old is just waiting its turn');
  });
  test('events: subscribers that are failing or behind', async () => {
    const s = await check('events');
    assert.deepEqual([s.counts, s.wrong, s.subscribers], [{ failing: 1, behind: 1 }, ['failing', 'behind'], 3]);
    assert.deepEqual(s.rows.map((r) => [r.kind, r.feature, r.event, r.waiting, r.failures, r.error]), [
      ['behind', 'action-cards', 'alert.created.v1', 2, 0, null],
      ['failing', 'digest', 'report.created.v1', 1, 3, 'cannot reach it with Bearer [hidden]'],
    ]);
    assert.ok(Math.abs(Date.parse(s.rows[0].at) - ago(20).getTime()) < 60_000, 'the oldest event it has not handled');
  });
  test('reports: schedules that were skipped, with the reason, and schedules that are late', async () => {
    const s = await check('reports');
    assert.deepEqual([s.counts, s.wrong], [{ skipped: 1, late: 1, empty: 1 }, ['skipped', 'late']]);
    assert.deepEqual(s.rows.map((r) => [r.kind, r.customer, r.farm, r.report, r.cadence, r.reason, r.unclaimed]).sort(), [
      ['empty', 'Demo Buyer Co', null, 'season-note', 'monthly', 'nothing_to_report', false],
      ['late', 'Acme Produce Co.', 'Acme Orchard', 'field', 'daily', null, false],
      ['skipped', 'Demo Buyer Co', 'Demo Corn Farm', 'field', 'weekly', 'not_enough_credits', false],
    ]);
  });
  test('reports: a schedule nothing has picked up is late, whatever its last run said', async () => {
    // The scheduler stopped a month ago, just after a run that had nothing to report, and
    // another after a run skipped for credits. Neither may hide behind its old reason.
    await db.query('DELETE FROM farm.report_schedule');
    await schedule(demo.tenant, demo.farm, 'field', 'daily', { skip: 'nothing_to_report', ran: 60 * DAY, made: 90 * DAY, next: 30 * DAY });
    await schedule(acme.tenant, acme.farm, 'field', 'weekly', { skip: 'not_enough_credits', made: 90 * DAY, next: 2 * HOUR });
    await schedule(demo.tenant, more.fresh, 'field', 'daily', { skip: 'nothing_to_report', ran: 3 * DAY, made: 30 * DAY, next: 30 });   // due half an hour ago: within the limit
    const s = await check('reports');
    assert.deepEqual([s.counts, s.wrong], [{ skipped: 0, late: 2, empty: 1 }, ['late']]);
    assert.deepEqual(s.rows.map((r) => [r.kind, r.farm, r.reason, r.unclaimed]), [
      ['late', 'Acme Orchard', 'not_enough_credits', true],
      ['late', 'Demo Corn Farm', 'nothing_to_report', true],
      ['empty', 'Farm fresh', 'nothing_to_report', false],
    ]);
    assert.ok(Date.parse(s.rows[1].next_try_at) < Date.now() - 29 * DAY * 60_000, 'when it was due is shown');
    const { data } = await health();
    assert.ok(data.wrong > 0, 'the page cannot say "nothing wrong"');
  });
  test('credits: set aside and never settled', async () => {
    const s = await check('credits');
    assert.deepEqual([s.counts, s.wrong, s.credits_overdue], [{ overdue: 2, open: 1 }, ['overdue'], 12]);
    assert.deepEqual(s.rows.map((r) => [r.kind, r.customer, r.farm, r.work, r.held, r.charged]), [
      ['overdue', 'Demo Buyer Co', 'Demo Corn Farm', 'Crop-health scan', 12, true],
      ['overdue', 'Acme Produce Co.', null, 'Field report', 0, false],
      ['open', 'Demo Buyer Co', 'Demo Corn Farm', 'Field report', 90, true],
    ]);
  });
  test('the whole page: seven checks, all with something wrong', async () => {
    const { data } = await health();
    assert.deepEqual([data.wrong, data.unchecked], [7, 0]);
  });
  test('a customer who is suspended is owed no forecast, land lookup or report', async () => {
    await db.query(`UPDATE iam.tenant SET status = 'suspended' WHERE id = $1`, [acme.tenant]);
    const { data } = await health(); const by = Object.fromEntries(data.sections.map((s) => [s.id, s]));
    assert.deepEqual([by.forecasts.counts.old, by.land.counts.stuck, by.reports.counts.late], [1, 0, 0]);
    assert.deepEqual([by.scans.counts.stuck, by.emails.counts.retrying, by.credits.counts.overdue], [1, 1, 2], 'what did happen is still shown');
  });

  test('no secret, message body, full address or internal id leaves the server', async () => {
    const ids = [demo.tenant, acme.tenant, demo.farm, acme.farm, demo.zone, ...Object.values(more), admin.id];
    const texts = [(await health()).text];
    for (const id of Object.keys(KINDS)) texts.push((await listOf(id)).text);
    for (const text of texts) {
      for (const s of [...SECRETS, ...ids]) assert.ok(!text.includes(s), `"${s}" in ${text.slice(0, 80)}`);
      assert.ok(!/payload|tenant_id|farm_id|recipient_email|subscriber"/.test(text));
    }
  });

  test('every number has its list, and the two agree', async () => {
    const { data } = await health();
    for (const s of data.sections) {
      const whole = await listOf(s.id);
      assert.equal(whole.status, 200, whole.text);
      assert.deepEqual([whole.data.id, whole.data.kind, whole.data.counts, whole.data.wrong], [s.id, null, s.counts, s.wrong], s.id);
      assert.equal(whole.data.total, Object.values(s.counts).reduce((a, n) => a + n, 0), s.id);
      assert.equal(whole.data.rows.length, whole.data.total, s.id);
      assert.deepEqual(whole.data.rows.slice(0, s.rows.length), s.rows, `${s.id}: the page shows the start of the list`);
      for (const kind of KINDS[s.id]) {
        const r = (await listOf(s.id, `?kind=${kind}`)).data;
        assert.deepEqual([r.kind, r.total, r.rows.length, r.rows.every((x) => x.kind === kind)], [kind, s.counts[kind], s.counts[kind], true], `${s.id} ${kind}`);
      }
    }
  });
  test('a list is cut at the limit and says how many there are', async () => {
    for (let i = 0; i < 6; i++) await email(demo.tenant, 'queued', 10 + i);
    const s = await check('emails');
    assert.deepEqual([s.rows.length, s.counts.waiting], [5, 8], 'the page shows five');
    const r = (await listOf('emails', '?kind=waiting&limit=3')).data;
    assert.deepEqual([r.rows.length, r.total], [3, 8]);
    assert.ok(r.rows[0].at < r.rows[1].at && r.rows[1].at < r.rows[2].at, 'the longest waiting first');
  });
  test('a list it does not understand is refused', async () => {
    for (const [path, status, error] of [
      ['/farm/ops-health/nope', 404, 'not_found'], ['/farm/ops-health/constructor', 404, 'not_found'], ['/farm/ops-health/__proto__', 404, 'not_found'],
      ['/farm/ops-health/scans/extra', 404, 'not_found'],
      ['/farm/ops-health/scans?kind=waiting', 400, 'invalid_kind'], ['/farm/ops-health/scans?kind=', 400, 'invalid_kind'],
      ['/farm/ops-health/scans?kind=failed&kind=stuck', 400, 'invalid_kind'], [`/farm/ops-health/scans?kind=${encodeURIComponent("failed' OR 1=1 --")}`, 400, 'invalid_kind'],
      ['/farm/ops-health/scans?limit=0', 400, 'invalid_limit'], ['/farm/ops-health/scans?limit=201', 400, 'invalid_limit'], ['/farm/ops-health/scans?limit=ten', 400, 'invalid_limit'],
      [`/farm/ops-health/scans?tenant=${acme.tenant}`, 400, 'unknown_parameter'], ['/farm/ops-health/scans?kind=failed&order=error', 400, 'unknown_parameter'],
    ]) {
      const r = await admin.get(path);
      assert.deepEqual([r.status, r.json?.error], [status, error], path);
    }
  });

  test('looking twice gives the same answer and changes nothing', async () => {
    const print = async () => Object.fromEntries(await Promise.all(TABLES.map(async (t) =>
      [t, (await one(`SELECT count(*)::int AS n, md5(COALESCE(string_agg(md5(x::text), '' ORDER BY md5(x::text)), '')) AS h FROM ${t} x`))])));
    const look = async () => { const out = [(await health()).data.sections]; for (const id of Object.keys(KINDS)) out.push((await listOf(id)).data.rows); return out; };
    const before = await print();
    const first = await look(); const second = await look();
    assert.deepEqual(second, first);
    assert.deepEqual(await print(), before);
  });

  test('a check that cannot run is reported as not run, and the others still answer', async () => {
    await db.query('ALTER TABLE farm.land_profile RENAME TO land_profile_away');
    try {
      const { data } = await health();
      assert.deepEqual([data.unchecked, data.wrong], [1, 6]);
      assert.deepEqual(data.sections.find((s) => s.id === 'land'), { id: 'land', unavailable: true });
      const r = await listOf('land');
      assert.deepEqual([r.status, r.json.error], [503, 'check_unavailable']);
      assert.ok(!r.text.includes('land_profile'), 'the database\'s own words are not passed on');
      assert.equal((await listOf('scans')).status, 200);
    } finally { await db.query('ALTER TABLE farm.land_profile_away RENAME TO land_profile'); }
  });
});
