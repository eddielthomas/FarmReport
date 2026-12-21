// card-gate (docs/core/card-gate.md), through a real API process:
//   1. a server that cannot run the trial card check takes no self sign-ups; one that can does;
//   2. a trial whose card is not checked uses nothing that calls an outside service
//      (platform.capability.calls_outside, 625), and still reads its farms and reports.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { startFakeKeycloak } from '../fixtures/fake-keycloak.mjs';

const h = await import('./harness.mjs');
const { fakePort } = h;
const OUTSIDE = `http://127.0.0.1:${fakePort(2)}`;   // every outside source points here, and is counted
Object.assign(process.env, {
  OIDC_ISSUER_URL: `http://127.0.0.1:${fakePort(1)}/realms/report-farm`, OIDC_CLIENT_ID: 'report-farm',
  OIDC_CLIENT_SECRET: 'secret', APP_ORIGIN: 'http://localhost:5275', ACCOUNT_ERASER: '0',
  // The card check can run on this server (nothing here calls Stripe: the address is a dead stand-in).
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_API_BASE: `http://127.0.0.1:${fakePort(3)}`, TRIAL_CARD_SECRET: 'c'.repeat(40),
  NWS_BASE_URL: OUTSIDE, NASA_POWER_BASE_URL: OUTSIDE, SOIL_DATA_URL: `${OUTSIDE}/sda`, CROP_MAP_URL: `${OUTSIDE}/cdl`,
  FEMA_NFHL_URL: `${OUTSIDE}/fema`, USGS_HYDRO_URL: `${OUTSIDE}/usgs`, USDM_BASE_URL: `${OUTSIDE}/usdm`,
  NOAA_MAPS_BASE_URL: `${OUTSIDE}/noaa`, STRUCTURES_BUILDINGS_URL: `${OUTSIDE}/b`, STRUCTURES_PLACES_URL: `${OUTSIDE}/p`,
  STRUCTURES_WATER_URL: `${OUTSIDE}/w`, LAND_READER_SCRIPT: `${process.cwd()}/no-such-reader.py`,
  ANTHROPIC_BASE_URL: OUTSIDE, ANTHROPIC_API_KEY: 'test-key',
});
const db = { query: (...a) => h.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];

// Exactly what 625 marks, with the service each calls (the migration lists them).
const FLAGGED = ['assistant', 'auto-trace', 'gateway-scan', 'land-profile', 'report.land', 'scan.optical',
  'scan.regional', 'scan.structures', 'water-map', 'weather-alerts', 'webhooks'];

let kc; let outside; let hits = 0;
before(async () => {
  kc = await startFakeKeycloak(fakePort(1));
  outside = createServer((req, res) => { hits += 1; req.resume(); res.writeHead(500).end(); });
  await new Promise((r) => outside.listen(fakePort(2), '127.0.0.1', r));
  await h.start();
  // Switch on what these tests use and everything it depends on, in every plan (test database only).
  const ids = [...FLAGGED, 'farm-setup', 'reports'];
  await db.query(`
    WITH RECURSIVE need(id) AS (SELECT unnest($1::text[]) UNION SELECT d FROM need n JOIN platform.capability k ON k.id = n.id, unnest(k.depends_on) d)
    UPDATE platform.capability SET state = 'on' WHERE id IN (SELECT id FROM need)`, [ids]);
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id)
                  SELECT v.id, c FROM platform.plan_version v, unnest($1::text[]) c ON CONFLICT DO NOTHING`, [ids]);
});
after(async () => { await h.stop(); await kc.close(); await new Promise((r) => outside.close(r)); });

async function account(slug, { plan = 'trial', checked = false } = {}) {
  const { rows: [t] } = await db.query(`INSERT INTO iam.tenant (slug, display_name, plan) VALUES ($1, $1, $2) RETURNING id`, [slug, plan]);
  if (checked) await db.query(`INSERT INTO platform.trial_card_check (tenant_id, state, checked_at) VALUES ($1, 'checked', now())`, [t.id]);
  const who = await h.login('owner', slug);   // an owner: the one who may check the card
  // A farm with an outline, so anything let through would have a place to look up.
  const f = await who.post('/farm/farms', { name: `${slug} farm`, boundaries: h.square(-93.5, 42.03, 0.001) });
  assert.equal(f.status, 201, f.text);
  return { ...who, farm: f.data.id };
}

// One route per marked capability: [method, path, body, capability].
const routes = (farm) => [
  ['GET', `/farm/farms/${farm}/weather`, undefined, 'weather-alerts'],
  ['GET', `/farm/farms/${farm}/season-weather`, undefined, 'weather-alerts'],
  ['GET', `/farm/farms/${farm}/land`, undefined, 'land-profile'],
  ['GET', `/farm/farms/${farm}/assistant`, undefined, 'assistant'],
  ['POST', `/farm/farms/${farm}/assistant`, { question: 'How is my farm?' }, 'assistant'],
  ['POST', '/farm/gw/parcel', { lat: 42.03, lon: -93.5 }, 'auto-trace'],
  ['GET', '/farm/gw/surface/menu', undefined, 'gateway-scan'],
  ['GET', `/farm/farms/${farm}/water-map`, undefined, 'water-map'],
  ['GET', `/farm/farms/${farm}/structures`, undefined, 'scan.structures'],
  ['GET', '/farm/regional-outlook', undefined, 'scan.regional'],
  ['POST', '/farm/report-land/check', { boundaries: h.square(-93.4, 42.03, 0.001) }, 'report.land'],
  ['GET', '/farm/webhooks', undefined, 'webhooks'],
];
const call = (who, [method, path, body]) => h.raw(method, path, { token: who.token, pass: who.pass, body });
const accessOf = async (id, tenant) => (await one('SELECT platform.access($1, $2, NULL, false, true, true) AS r', [id, tenant])).r;
// The 5-argument form the workers ask (farmsWith, each refreshFarm).
const workerAccessOf = async (id, tenant, reading) => (await one('SELECT platform.access($1, $2, NULL, false, $3) AS r', [id, tenant, reading])).r;
const catalogueOf = async (who) => Object.fromEntries((await who.get('/farm/catalogue')).data.map((i) => [i.id, i]));
// Background lookups are started without waiting: give them a moment to reach the stand-in.
async function hitsAfter(seen, ms = 6000) {
  for (let t = 0; t < ms && hits === seen; t += 100) await new Promise((r) => setTimeout(r, 100));
  return hits - seen;
}

describe('self sign-up follows the card check', () => {
  test('a server that can run the check takes sign-ups, and says the card will be asked for', async () => {
    const c = await h.raw('GET', '/auth/config');
    assert.equal(c.data.sign_up, true, c.text);
    assert.equal(c.data.card_check, true);
    await db.query('DELETE FROM platform.signup');
    const r = await h.raw('POST', '/auth/signup', { body: { name: 'Gail Gate', email: 'gail@gate-farm.example', company: 'Gate Farm' } });
    assert.equal(r.status, 200, r.text);
    assert.equal((await one(`SELECT plan FROM iam.tenant WHERE display_name = 'Gate Farm'`)).plan, 'trial');
  });

  describe('a server that cannot', () => {
    const PORT = fakePort(4);
    const BASE = `http://127.0.0.1:${PORT}`;
    let child; let log = '';
    before(async () => {
      const env = { ...process.env, PORT: String(PORT), MIGRATE_ON_BOOT: '0' };
      for (const k of ['STRIPE_SECRET_KEY', 'STRIPE_API_BASE', 'TRIAL_CARD_SECRET']) delete env[k];
      child = spawn(process.execPath, ['api/server.mjs'], { cwd: new URL('../..', import.meta.url), env, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', (d) => { log += d; });
      child.stderr.on('data', (d) => { log += d; });
      for (let i = 0; i < 120; i++) {
        if (child.exitCode !== null) throw new Error(`server exited:\n${log.slice(-3000)}`);
        try { if ((await fetch(`${BASE}/readyz`)).ok) return; } catch { /* not up yet */ }
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error(`server did not come up:\n${log.slice(-3000)}`);
    });
    after(async () => {
      if (child && child.exitCode === null) { child.kill(); await new Promise((r) => { child.once('exit', r); setTimeout(r, 5000); }); }
    });
    const at = async (method, path, { token, pass, body } = {}) => {
      const headers = { 'x-report-farm': '1' };
      if (token) headers.authorization = `Bearer ${token}`;
      if (pass) headers['x-access-pass'] = pass;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const r = await fetch(`${BASE}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
      return { status: r.status, json, data: json?.data, text };
    };

    test('takes no sign-ups, and creates nothing', async () => {
      const c = await at('GET', '/auth/config');
      assert.equal(c.data.sign_in, true, 'people can still sign in');
      assert.equal(c.data.sign_up, false, c.text);
      assert.equal(c.data.card_check, false);
      const before = (await one('SELECT count(*)::int AS n FROM iam.tenant')).n;
      const r = await at('POST', '/auth/signup', { body: { name: 'Pat Paused', email: 'pat@paused.example', company: 'Paused Farm' } });
      assert.deepEqual([r.status, r.json?.error], [404, 'signup_off'], r.text);
      assert.equal((await one('SELECT count(*)::int AS n FROM iam.tenant')).n, before);
    });

    test('existing and paying accounts work as before', async () => {
      const pass = await h.passToken();
      const li = await at('POST', '/auth/dev-login', { pass, body: { tenant_slug: 'demo-buyer', email: 'ops@demo-buyer.demo' } });
      assert.equal(li.status, 200, li.text);
      const farms = await at('GET', '/farm/farms', { token: li.data.token, pass });
      assert.equal(farms.status, 200, farms.text);
      assert.ok(farms.data.length >= 1);
      const weather = await at('GET', `/farm/farms/${farms.data[0].id}/weather`, { token: li.data.token, pass });
      assert.notEqual(weather.status, 402, 'a paid plan is never asked for a card');
    });
  });
});

describe('a trial whose card is not checked', () => {
  let trial;
  before(async () => { trial = await account('gate-unchecked'); });

  test('is refused every capability that calls an outside service, and nothing is fetched', async () => {
    const seen = hits;
    for (const r of routes(trial.farm)) {
      const res = await call(trial, r);
      assert.equal(res.status, 402, `${r[0]} ${r[1]}: ${res.text}`);
      assert.equal(res.json.error, 'card_check_required', r[1]);
      assert.equal(res.json.feature, r[3], r[1]);
      assert.match(res.json.detail, /Add a card/, 'this server can run the check, so it says to add one');
    }
    for (const id of FLAGGED) assert.equal(await accessOf(id, trial.tenant), 'card_required', id);
    assert.equal(hits, seen, 'no outside source was asked anything');
  });

  test('workers are refused the same: nothing is fetched for it in the background', async () => {
    for (const id of FLAGGED) {
      assert.equal(await workerAccessOf(id, trial.tenant, false), 'card_required', `${id}, new work`);
      assert.equal(await workerAccessOf(id, trial.tenant, true), 'card_required', `${id}, reading`);
    }
  });

  test('making a report asks no outside service for it (the refreshers check the card too)', async () => {
    const seen = hits;
    for (const type of ['field', 'drainage']) {
      const r = await trial.post('/farm/reports/generate', { farm_id: trial.farm, type });
      assert.notEqual(r.status, 500, `${type}: ${r.text}`);
    }
    assert.equal(await hitsAfter(seen, 3000), 0, 'no outside source was asked anything');
  });

  test('the catalogue says a card is needed, instead of offering panels that can only fail', async () => {
    const items = await catalogueOf(trial);
    for (const id of FLAGGED) {
      if (!items[id]) continue;   // not shown to customers (visible = false)
      assert.equal(items[id].status, 'card_required', id);
      assert.match(items[id].detail, /Add a card/, id);
    }
    assert.ok(FLAGGED.some((id) => items[id]), 'at least one marked capability is listed');
    assert.equal(items['farm-setup']?.status, 'available', 'setting up is not marked');
    assert.equal(items['farm-setup']?.detail, null);
  });

  test('someone who cannot check the card is told an owner must', async () => {
    const viewer = await h.login('viewer', 'gate-unchecked');
    const r = await call(viewer, routes(trial.farm)[0]);
    assert.deepEqual([r.status, r.json?.error], [402, 'card_check_required'], r.text);
    assert.match(r.json.detail, /an owner of this account needs to do it/);
    assert.doesNotMatch(r.json.detail, /^Add a card/);
    assert.match((await catalogueOf(viewer))['weather-alerts'].detail, /an owner of this account needs to do it/);
  });

  test('still reads its farms and its reports, and looks around', async () => {
    const report = (await one(`INSERT INTO farm.report (tenant_id, farm_id, title, status) VALUES ($1, $2, 'Field report', 'final') RETURNING id`,
      [trial.tenant, trial.farm])).id;
    for (const path of ['/farm/farms', `/farm/farms/${trial.farm}`, '/farm/reports', `/farm/reports/${report}`, '/farm/catalogue', '/billing/trial/card']) {
      const r = await trial.get(path);
      assert.equal(r.status, 200, `${path}: ${r.text}`);
    }
    assert.ok((await trial.get('/farm/farms')).data.some((f) => f.id === trial.farm));
    assert.equal((await trial.get('/billing/trial/card')).data.checked, false);
  });

  test('added its farm (in account() above), and still may not draw a zone', async () => {
    const z = await trial.post(`/farm/farms/${trial.farm}/zones`, { name: 'Z', type: 'crop', geom: h.square(-93.5, 42.03, 0.0005) });
    assert.deepEqual([z.status, z.json?.error], [402, 'card_check_required'], z.text);
  });
});

describe('the card decides, and nothing else changes', () => {
  test('a trial whose card is checked passes the gate', async () => {
    const t = await account('gate-checked', { checked: true });
    for (const id of FLAGGED) assert.equal(await accessOf(id, t.tenant), 'ok', id);
    // Only routes that ask nothing outside here (a GET of a farm's own weather and questions, the
    // account's webhooks) and the gateway, which the harness points at a closed port.
    for (const r of routes(t.farm).filter(([method, path]) => (method === 'GET' && /\/(weather|assistant|webhooks)$/.test(path)) || path === '/farm/gw/parcel')) {
      const res = await call(t, r);
      assert.notEqual(res.status, 402, `${r[0]} ${r[1]}: ${res.text}`);
      assert.notEqual(res.json?.error, 'card_check_required', r[1]);
    }
    const items = await catalogueOf(t);
    for (const id of FLAGGED) if (items[id]) assert.equal(items[id].status, 'available', id);
  });

  test('a checked trial really reaches the outside services (the gate opens, not only answers)', async () => {
    const t = await account('gate-checked-out', { checked: true });
    for (const path of [`/farm/farms/${t.farm}/land`, `/farm/farms/${t.farm}/water-map`]) {
      const seen = hits;
      const r = await t.get(path);
      assert.notEqual(r.status, 402, `${path}: ${r.text}`);
      assert.ok(await hitsAfter(seen) > 0, `${path} asked the stand-in`);
    }
  });

  test('a paid account is never asked, card or not', async () => {
    const p = await account('gate-paid', { plan: 'basic' });
    for (const id of FLAGGED) assert.equal(await accessOf(id, p.tenant), 'ok', id);
    const w = await call(p, routes(p.farm)[0]);
    assert.notEqual(w.status, 402, w.text);
  });

  test('staff are not asked either', async () => {
    const trial = await one(`SELECT id FROM iam.tenant WHERE slug = 'gate-unchecked'`);
    for (const id of FLAGGED) {
      assert.equal((await one('SELECT platform.access($1, $2, NULL, true, false, false) AS r', [id, trial.id])).r, 'ok', id);
    }
  });

  test('exactly the capabilities that call outside services are marked, and no state, price or plan was set by 625', async () => {
    const { rows } = await db.query('SELECT id FROM platform.capability WHERE calls_outside ORDER BY id');
    assert.deepEqual(rows.map((r) => r.id), FLAGGED);
    const kinds = await db.query(`SELECT id FROM platform.capability WHERE id = ANY($1) AND kind = 'scan' AND NOT calls_outside`, [FLAGGED]);
    assert.equal(kinds.rows.length, 0);
    // The migration is safe to run twice.
    const { readFile } = await import('node:fs/promises');
    const sql = await readFile(new URL('../../api/v1/db/sql/625_card_gate.sql', import.meta.url), 'utf8');
    assert.doesNotMatch(sql, /SET\s+state\b|credits\s*=|(INSERT INTO|DELETE FROM|UPDATE)\s+platform\.plan/i);
    await db.query(sql);
    assert.deepEqual((await db.query('SELECT id FROM platform.capability WHERE calls_outside ORDER BY id')).rows.map((r) => r.id), FLAGGED);
  });

  test('a scan still lets an unchecked trial look at what it has, as before 625', async () => {
    await db.query(`INSERT INTO platform.capability (id, kind, name, summary, built, state) VALUES ('scan.gate-test','scan','Test scan','For tests.',true,'on') ON CONFLICT DO NOTHING`);
    await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'scan.gate-test' FROM platform.plan_version ON CONFLICT DO NOTHING`);
    const trial = await one(`SELECT id FROM iam.tenant WHERE slug = 'gate-unchecked'`);
    assert.equal(await accessOf('scan.gate-test', trial.id), 'ok', 'looking at an unmarked scan');
    assert.equal((await one(`SELECT platform.access('scan.gate-test', $1, NULL, false, false, false) AS r`, [trial.id])).r, 'card_required', 'running it');
  });
});
