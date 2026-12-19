// How far back greenness goes: the plan's history_years hides older readings (and shows
// them again on a larger plan), and past seasons are read in the background, a bounded
// amount an hour, once each.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODE = join(tmpdir(), `history-reader-mode-${process.pid}`);
const LOG = join(tmpdir(), `history-reader-log-${process.pid}`);
process.env.PYTHON_BIN = process.execPath;
process.env.CROP_READER_SCRIPT = fileURLToPath(new URL('../fixtures/fake-reader.mjs', import.meta.url));
process.env.FAKE_READER_MODE_FILE = MODE;
process.env.FAKE_READER_LOG = LOG;
const mode = (m) => writeFileSync(MODE, m);
const jobs = () => { try { return readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const { firstShownYear } = await import('../../api/v1/farm/history-rules.mjs');

const YEAR = new Date().getUTCFullYear();
const CAPS = ['farm-setup', 'crop-health', 'scan.optical', 'reports', 'report.field', 'report.executive', 'buyer-portfolio'];
const PLAN = { starter: { history_years: 2 }, growth: { history_years: 5 }, buyer: {} };

let owner; let admin; let rival; let farm; let zone; let rivalFarm; let rivalZone; let history; let kit; let withTenantConn; let engine;
const setPlan = (tenant, plan) => db.query('UPDATE iam.tenant SET plan = $2 WHERE id = $1', [tenant, plan]);
const reading = (tenant, farmId, zoneId, at, value = 0.5) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
   VALUES ($1, $2, $3, $4, 'ndvi', $5, 'index', 'satellite', $6)`, [tenant, farmId, zoneId, `ndvi:${zoneId}:${at.slice(0, 10)}`, value, at]);
const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
// A moment inside this calendar year whatever today is: noon on Jan 1, or now if earlier.
const thisYear = () => new Date(Math.min(Date.parse(`${YEAR}-01-01T12:00:00Z`), Date.now() - 60_000)).toISOString();
const subscribe = (tenant, status, planKey) => db.query(
  `INSERT INTO billing.subscription (tenant_id, stripe_customer_id, stripe_subscription_id, plan_key, status)
   VALUES ($1, 'cus_test', $2, $3, $4)`, [tenant, `sub_${Date.now()}_${Math.random()}`, planKey, status]);
const exportTotal = async (who) => {
  const files = await who.get('/farm/data-export');
  assert.equal(files.status, 200, files.text);
  return files.data.files.find((f) => f.file === 'greenness-readings.csv').total;
};
const seasons = (zoneId) => all('SELECT season, status FROM farm.history_chunk WHERE zone_id = $1 ORDER BY season DESC', [zoneId]);
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => to - i);

before(async () => {
  mode('history');
  rmSync(LOG, { force: true });
  await start();
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [CAPS]);
  for (const c of CAPS) {
    await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [c]);
  }
  [owner, admin, rival] = await Promise.all([login('owner', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  ({ id: farm } = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [owner.tenant]));
  ({ id: zone } = await one('SELECT id FROM farm.zone WHERE farm_id = $1 ORDER BY created_at LIMIT 1', [farm]));
  ({ id: rivalFarm } = await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Rival Ranch') RETURNING id`, [rival.tenant]));
  ({ id: rivalZone } = await one(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Rival zone', 'crop', ST_SetSRID(ST_GeomFromGeoJSON($3), 4326)::geography) RETURNING id`,
    [rival.tenant, rivalFarm, JSON.stringify(square(-93.1, 42.1))]));
  history = await import('../../api/v1/farm/history.mjs');
  kit = await import('../../api/v1/farm/kit.mjs');
  engine = await import('../../api/v1/farm/scans/engine.mjs');
  ({ withTenantConn } = await import('../../api/v1/db/pool.mjs'));
});
after(async () => { await stop(); rmSync(MODE, { force: true }); rmSync(LOG, { force: true }); });

describe('the plan limit hides older readings', () => {
  const dates = ['2019-06-15T16:50:00Z', `${YEAR - 3}-06-15T16:50:00Z`, `${YEAR - 2}-06-15T16:50:00Z`, ago(3)];
  const shown = (plan) => {
    const first = firstShownYear(PLAN[plan]);
    return dates.filter((d) => first === null || Number(d.slice(0, 4)) >= first).map((d) => new Date(d).toISOString());
  };
  before(async () => {
    await db.query('DELETE FROM farm.observation');
    for (const d of dates) await reading(owner.tenant, farm, zone, d);
  });
  for (const plan of ['starter', 'growth', 'buyer', 'starter']) {
    test(`on ${plan}: the page, the readings list and the export show only what the plan covers`, async () => {
      await setPlan(owner.tenant, plan);
      const want = shown(plan);
      const page = await owner.get(`/farm/farms/${farm}/crop-health`);
      assert.equal(page.status, 200, page.text);
      assert.deepEqual(page.data.zones[0].readings.map((r) => r.date), want);
      const list = await owner.get(`/farm/observations?farm_id=${farm}`);
      assert.deepEqual(list.data.map((r) => new Date(r.acquired_at).toISOString()).sort(), [...want].sort());
      const files = await owner.get('/farm/data-export');
      assert.equal(files.status, 200, files.text);
      assert.equal(files.data.files.find((f) => f.file === 'greenness-readings.csv').total, want.length);
      // Kept, not deleted.
      assert.equal((await one('SELECT count(*)::int AS n FROM farm.observation WHERE farm_id = $1', [farm])).n, dates.length);
    });
  }
  test('the kit helper and the database give the same first date', async () => {
    for (const plan of ['starter', 'growth', 'buyer']) {
      await setPlan(owner.tenant, plan);
      const first = firstShownYear(PLAN[plan]);
      const got = await withTenantConn({ tenant: { id: owner.tenant } }, (c) => kit.historyFrom(c, owner.tenant));
      assert.equal(got, first === null ? null : `${first}-01-01`, plan);
    }
  });
  test('a report leaves out what the plan hides', async () => {
    // A plan of this year only, so a 400-day report reaches past it. Test database only.
    await db.query(`UPDATE platform.plan_version SET limits = limits || '{"history_years":0}' WHERE plan_key = 'starter'`);
    try {
      await setPlan(owner.tenant, 'starter');
      await db.query('DELETE FROM farm.observation');
      await reading(owner.tenant, farm, zone, `${YEAR - 1}-12-20T16:50:00Z`, 0.4);
      await reading(owner.tenant, farm, zone, thisYear(), 0.6);
      const period = { start: ago(399), end: new Date().toISOString() };
      const r = await admin.post('/farm/reports/generate', { farm_id: farm, type: 'field', period });
      assert.equal(r.status, 201, r.text);
      const series = r.data.sections.fields[0].crop.series.map((x) => x.date.slice(0, 4));
      assert.deepEqual(series, [String(YEAR)]);
      // The executive report counts readings itself (reports.mjs), not through the shared path.
      const e = await admin.post('/farm/reports/generate', { farm_id: farm, type: 'executive-monthly', period });
      assert.equal(e.status, 201, e.text);
      const counts = e.data.sections.sections.find((x) => x.key === 'observations').data;
      assert.deepEqual([counts.total, counts.by_measurement.ndvi], [1, 1]);
    } finally {
      await db.query(`UPDATE platform.plan_version SET limits = limits || '{"history_years":2}' WHERE plan_key = 'starter'`);
    }
  });
  test('a lapsed plan shows no more than the plan did; no plan at all shows this year only', async () => {
    await db.query('DELETE FROM farm.observation');
    for (const d of dates) await reading(owner.tenant, farm, zone, d);
    await setPlan(owner.tenant, 'starter');
    const onStarter = shown('starter').length;
    assert.equal(await exportTotal(owner), onStarter);
    try {
      await subscribe(owner.tenant, 'canceled', 'starter');
      assert.equal(await exportTotal(owner), onStarter, 'cancelled: still the starter limit');
      const got = await withTenantConn({ tenant: { id: owner.tenant } }, (c) => kit.historyFrom(c, owner.tenant));
      assert.equal(got, `${firstShownYear(PLAN.starter)}-01-01`);
      await subscribe(owner.tenant, 'incomplete', 'no-such-plan');
      assert.equal(await exportTotal(owner), dates.filter((d) => Number(d.slice(0, 4)) === YEAR).length, 'no plan: this year only');
    } finally { await db.query('DELETE FROM billing.subscription WHERE tenant_id = $1', [owner.tenant]); }
    assert.equal(await exportTotal(owner), onStarter);
  });
  test('another customer cannot read the progress or the readings', async () => {
    assert.equal((await rival.get(`/farm/farms/${farm}/crop-health`)).status, 404);
  });
});

describe('past seasons are read in the background', () => {
  let credits;
  before(async () => {
    await db.query('DELETE FROM farm.observation');
    await setPlan(owner.tenant, 'starter');
    await setPlan(rival.tenant, 'buyer');
    await reading(owner.tenant, farm, zone, ago(30), 0.7);      // the first daily scan
    await reading(rival.tenant, rivalFarm, rivalZone, ago(30), 0.7);
    rmSync(LOG, { force: true });
    credits = (await one('SELECT count(*)::int AS n FROM billing.credit_entry')).n;
  });

  test('the hourly budget is kept, for all customers together', async () => {
    assert.equal(await history.tick({ budget: 2 }), 2);
    assert.equal(jobs().reduce((a, j) => a + j.zones.length, 0), 2);
    assert.equal(await history.tick({ budget: 2 }), 0, 'nothing more this hour');
    assert.equal(jobs().length, 2);
  });
  test('after the hour it goes on, to the end of each plan', async () => {
    await db.query(`UPDATE farm.history_chunk SET started_at = started_at - interval '61 minutes'`);
    await history.tick({ budget: 100 });
    const mine = firstShownYear(PLAN.starter);
    assert.deepEqual(await seasons(zone), range(mine, YEAR).map((season) => ({ season, status: 'done' })), 'stops at the plan limit');
    assert.deepEqual(await seasons(rivalZone), range(2017, YEAR).map((season) => ({ season, status: 'done' })), 'no limit: back to 2017');
    const stored = await all(`SELECT to_char(acquired_at, 'YYYY-MM-DD') AS d FROM farm.observation WHERE zone_id = $1 ORDER BY 1`, [zone]);
    assert.ok(stored.some((r) => r.d === `${mine}-06-15`), 'past seasons are stored');
    assert.ok(!stored.some((r) => r.d < `${mine}-01-01`), 'nothing before the plan limit is read');
  });
  test('each job is one customer\'s farm, and every zone-season is read once', async () => {
    const seen = new Set();
    for (const j of jobs()) {
      const owners = await all('SELECT DISTINCT farm_id, tenant_id FROM farm.zone WHERE id = ANY($1::uuid[])', [j.zones]);
      assert.equal(owners.length, 1, 'one farm per job');
      for (const z of j.zones) {
        const key = `${z}:${j.start.slice(0, 4)}`;
        assert.ok(!seen.has(key), `read twice: ${key}`);
        seen.add(key);
      }
    }
    const wrong = await one(`SELECT count(*)::int AS n FROM farm.observation o JOIN farm.zone z ON z.id = o.zone_id WHERE o.tenant_id <> z.tenant_id`);
    assert.equal(wrong.n, 0);
  });
  test('running again reads nothing', async () => {
    await db.query(`UPDATE farm.history_chunk SET started_at = started_at - interval '61 minutes'`);
    const before = jobs().length;
    assert.equal(await history.tick({ budget: 100 }), 0);
    assert.equal(jobs().length, before);
  });
  test('it costs the customer nothing', async () => {
    assert.equal((await one('SELECT count(*)::int AS n FROM billing.credit_entry')).n, credits);
  });
  test('the panel shows the progress and what the plan hides', async () => {
    const h = (await owner.get(`/farm/farms/${farm}/crop-health`)).data.history;
    const mine = firstShownYear(PLAN.starter);
    assert.deepEqual(h, { read_from: mine, read_to: YEAR, some_from: mine, some_to: YEAR, in_progress: null, waiting: 0,
      failed: [], partial: [], no_clear: [], hidden_through: mine - 1 });
  });
  test('a larger plan reads the older seasons, and only those', async () => {
    await setPlan(owner.tenant, 'growth');
    const before = jobs().length;
    await history.plan();
    const work = await history.claim(100);                 // claimed, then the process "dies"
    assert.equal(work.season, YEAR - 3);
    await db.query(`UPDATE farm.history_chunk SET started_at = now() - interval '3 hours' WHERE status = 'running'`);
    assert.equal(await history.tick({ budget: 100 }), 3, 'the abandoned season is taken up again');
    const added = jobs().slice(before).map((j) => Number(j.start.slice(0, 4)));
    assert.deepEqual(added.sort(), range(firstShownYear(PLAN.growth), YEAR - 3).sort(), 'each older season once');
    const h = (await owner.get(`/farm/farms/${farm}/crop-health`)).data.history;
    assert.deepEqual([h.read_from, h.read_to, h.hidden_through], [firstShownYear(PLAN.growth), YEAR, firstShownYear(PLAN.growth) - 1]);
  });
  test('a season that fails waits, and says so', async () => {
    const { id: z2 } = await one(
      `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'North', 'crop', ST_SetSRID(ST_GeomFromGeoJSON($3), 4326)::geography) RETURNING id`,
      [owner.tenant, farm, JSON.stringify(square(-93.6, 42.05))]);
    await reading(owner.tenant, farm, z2, ago(10));
    await db.query(`UPDATE farm.history_chunk SET started_at = started_at - interval '61 minutes'`);
    mode('crash');
    try {
      assert.equal(await history.tick({ budget: 1 }), 0);
      const [c] = await all(`SELECT status, attempts, next_try_at > now() AS later FROM farm.history_chunk WHERE zone_id = $1 AND attempts > 0`, [z2]);
      assert.deepEqual(c, { status: 'pending', attempts: 1, later: true });
      const h = (await owner.get(`/farm/farms/${farm}/crop-health`)).data.history;
      assert.equal(h.read_to, null, 'this year is not read for every zone yet');
      assert.deepEqual([h.some_from, h.some_to], [firstShownYear(PLAN.growth), YEAR], 'but it is for the first zone');
      assert.ok(h.waiting > 0);
    } finally { mode('history'); }
  });
  test('a customer that may not use the scan gets nothing read', async () => {
    await db.query(`UPDATE iam.tenant SET status = 'suspended' WHERE id = $1`, [rival.tenant]);
    try {
      const { id: z3 } = await one(
        `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Rival two', 'crop', ST_SetSRID(ST_GeomFromGeoJSON($3), 4326)::geography) RETURNING id`,
        [rival.tenant, rivalFarm, JSON.stringify(square(-93.2, 42.2))]);
      await reading(rival.tenant, rivalFarm, z3, ago(5));
      await history.plan();
      assert.deepEqual(await seasons(z3), []);
    } finally { await db.query(`UPDATE iam.tenant SET status = 'active' WHERE id = $1`, [rival.tenant]); }
  });
});

describe('what the reader could not read is never called read', () => {
  let f2; let z;
  const chunk = (season) => one('SELECT status, attempts, readings, errors, error FROM farm.history_chunk WHERE zone_id = $1 AND season = $2', [z, season]);
  const again = () => db.query(`UPDATE farm.history_chunk SET next_try_at = NULL, started_at = started_at - interval '61 minutes'`);
  before(async () => {
    await setPlan(owner.tenant, 'starter');
    await db.query('DELETE FROM farm.history_chunk');
    await db.query('DELETE FROM farm.observation');
    ({ id: f2 } = await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'History Two') RETURNING id`, [owner.tenant]));
    ({ id: z } = await one(
      `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'South', 'crop', ST_SetSRID(ST_GeomFromGeoJSON($3), 4326)::geography) RETURNING id`,
      [owner.tenant, f2, JSON.stringify(square(-93.4, 42.3))]));
    await reading(owner.tenant, f2, z, new Date().toISOString());
  });
  after(() => mode('history'));

  test('a failed search puts the season back in the line; the page does not call it read', async () => {
    mode('history-search-error');
    assert.equal(await history.tick({ budget: 1 }), 0);
    const c = await chunk(YEAR);
    assert.deepEqual([c.status, c.attempts], ['pending', 1]);
    assert.match(c.error, /search failed/);
    const h = (await owner.get(`/farm/farms/${f2}/crop-health`)).data.history;
    assert.deepEqual([h.read_from, h.read_to, h.some_from], [null, null, null]);
    assert.ok(h.waiting > 0);
  });
  test('a season with passes that could not be read is tried again, then kept and named', async () => {
    mode('history-day-error');
    await again();
    assert.equal(await history.tick({ budget: 1 }), 0, 'second try: still a pass missing, tried again');
    assert.deepEqual([(await chunk(YEAR)).status, (await chunk(YEAR)).attempts], ['pending', 2]);
    await again();
    assert.equal(await history.tick({ budget: 1 }), 1, 'last try: kept as read');
    const c = await chunk(YEAR);
    assert.deepEqual([c.status, c.errors, c.readings], ['done', 1, 1]);
    const h = (await owner.get(`/farm/farms/${f2}/crop-health`)).data.history;
    assert.deepEqual(h.partial, [YEAR]);
  });
  test('readings outside the season asked for are not stored', async () => {
    mode('history-outside');
    await again();
    const before = (await one('SELECT count(*)::int AS n FROM farm.observation WHERE zone_id = $1', [z])).n;
    assert.equal(await history.tick({ budget: 1 }), 1);
    const c = await chunk(YEAR - 1);
    assert.deepEqual([c.status, c.readings], ['done', 0]);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.observation WHERE zone_id = $1', [z])).n, before);
    const h = (await owner.get(`/farm/farms/${f2}/crop-health`)).data.history;
    assert.deepEqual(h.no_clear, [YEAR - 1]);
  });
  test('history waits while a customer\'s scan is in the line', async () => {
    mode('history');
    await again();
    let release;
    const busy = engine.enqueue(() => new Promise((r) => { release = r; }));
    const jobsBefore = jobs().length;
    try {
      assert.equal(engine.scanIdle(), false);
      assert.equal(await history.tick({ budget: 5 }), 0, 'nothing starts while a scan waits or runs');
      assert.equal(jobs().length, jobsBefore);
      assert.equal((await one(`SELECT count(*)::int AS n FROM farm.history_chunk WHERE status = 'running'`)).n, 0, 'nothing claimed');
    } finally { release(); await busy; }
    assert.equal(engine.scanIdle(), true);
    assert.equal(await history.tick({ budget: 5 }), 1, 'and goes on when the line is empty');
  });
  test('a stale run cannot finish a season someone else has claimed since', async () => {
    await db.query(`UPDATE farm.history_chunk SET status = 'pending', attempts = 0, next_try_at = NULL WHERE zone_id = $1 AND season = $2`, [z, YEAR - 2]);
    await again();
    const first = await history.claim(5);
    assert.equal(first.season, YEAR - 2);
    await db.query(`UPDATE farm.history_chunk SET started_at = now() - interval '3 hours' WHERE status = 'running'`);
    const second = await history.claim(5);                 // the abandoned claim is taken again
    assert.deepEqual(second.chunks.map((c) => c.id), first.chunks.map((c) => c.id));
    assert.equal((await history.read(first)).done, 0, 'the stale run finishes nothing');
    assert.equal((await chunk(YEAR - 2)).status, 'running');
    assert.equal((await history.read(second)).done, 1);
    assert.deepEqual([(await chunk(YEAR - 2)).status, (await chunk(YEAR - 2)).attempts], ['done', 1]);
  });
});
