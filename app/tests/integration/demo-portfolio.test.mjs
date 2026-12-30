// The sales demonstration portfolio, end to end on a throwaway database: the loader (twice,
// a changed file, removal), the banner on farm pages, reports, shared links and report
// emails, and the staff menu's route with the demo switch off and on.
//   node scripts/dev/test.mjs tests/integration/demo-portfolio.test.mjs
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const harness = await import('./harness.mjs');
const { start, stop, login, raw, fakePort } = harness;
const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES = join(APP, 'tests', 'fixtures', 'demo-portfolio');
const DATABASE = process.env.PGDATABASE;   // the harness's throwaway database
const LINE = 'Public reference property, not a customer. Outlines: estimated from Test parcel dataset and Second test dataset.';

// The loader, as the owner would run it, against this test's database only.
const loader = (args, env = {}) => new Promise((res) => {
  execFile(process.execPath, ['scripts/demo/load-portfolio.mjs', '--database', DATABASE, ...args],
    { cwd: APP, env: { ...process.env, NODE_ENV: 'development', DEMO_PORTFOLIO: '1', ...env }, timeout: 120_000 },
    (err, stdout, stderr) => res({ code: err?.code ?? 0, out: stdout + stderr }));
});
const load = async (dir = FIXTURES) => { const r = await loader(['--manifests', dir]); assert.equal(r.code, 0, r.out); return r.out; };

// Everything the loader writes, with the times it was changed: equal snapshots mean nothing changed.
const snapshot = async () => ({
  accounts: await all(`SELECT d.scenario, t.id, t.slug, t.display_name, t.plan, t.status, t.updated_at FROM platform.demo_account d JOIN iam.tenant t ON t.id = d.tenant_id ORDER BY d.scenario`),
  people: await all(`SELECT u.id, u.tenant_id, u.email, u.roles FROM iam.user_profile u JOIN platform.demo_account d ON d.tenant_id = u.tenant_id ORDER BY u.email`),
  farms: await all(`SELECT f.id, f.name, f.crops, f.supplier_id, f.updated_at, ST_AsText(f.boundaries) AS outline FROM farm.farm_profile f JOIN platform.demo_account d ON d.tenant_id = f.tenant_id ORDER BY f.name`),
  parcels: await all(`SELECT p.id, p.name FROM farm.parcel p JOIN platform.demo_account d ON d.tenant_id = p.tenant_id ORDER BY p.name, p.id`),
  zones: await all(`SELECT z.id, z.name, z.type FROM farm.zone z JOIN platform.demo_account d ON d.tenant_id = z.tenant_id ORDER BY z.name, z.id`),
  zoneMeta: await all('SELECT * FROM farm.public_reference_zone ORDER BY zone_id'),
  suppliers: await all(`SELECT s.id, s.name, s.updated_at FROM farm.supplier s JOIN platform.demo_account d ON d.tenant_id = s.tenant_id ORDER BY s.name`),
  references: await all('SELECT * FROM farm.public_reference ORDER BY property_id'),
  versions: await all('SELECT farm_id, version, manifest_hash FROM farm.public_reference_version ORDER BY farm_id, version'),
});
// Everything that is not demo data.
const others = async () => ({
  tenants: await all(`SELECT id, slug, display_name, plan, status, updated_at FROM iam.tenant WHERE id NOT IN (SELECT tenant_id FROM platform.demo_account) ORDER BY id`),
  people: await all(`SELECT id, email FROM iam.user_profile WHERE tenant_id NOT IN (SELECT tenant_id FROM platform.demo_account) ORDER BY id`),
  farms: await all(`SELECT id, name, updated_at FROM farm.farm_profile WHERE tenant_id NOT IN (SELECT tenant_id FROM platform.demo_account) ORDER BY id`),
  zones: await all(`SELECT id FROM farm.zone WHERE tenant_id NOT IN (SELECT tenant_id FROM platform.demo_account) ORDER BY id`),
  suppliers: await all(`SELECT id FROM farm.supplier WHERE tenant_id NOT IN (SELECT tenant_id FROM platform.demo_account) ORDER BY id`),
  reports: await all(`SELECT id FROM farm.report WHERE tenant_id NOT IN (SELECT tenant_id FROM platform.demo_account) ORDER BY id`),
});
const accountOf = async (scenario) => (await all('SELECT tenant_id FROM platform.demo_account WHERE scenario = $1', [scenario]))[0]?.tenant_id;
const farmOf = async (id) => (await all('SELECT farm_id, tenant_id FROM farm.public_reference WHERE property_id = $1', [id]))[0];

let admin; let owner; let before0;
before(async () => {
  await start();
  [admin, owner] = await Promise.all([login('admin', 'demo-buyer'), login('owner', 'demo-buyer')]);
  before0 = await others();
});
after(stop);

describe('the loader', () => {
  test('refuses the development database name without --dev, before connecting', async () => {
    const r = await execLoader(['--database', 'farm', '--manifests', FIXTURES]);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /refusing: "farm" is the development database/);
  });

  test('makes seven demo accounts and the farms of the files', async () => {
    const out = await load();
    assert.match(out, /RF-90 Test Reference Farm Ninety \(Demo: Pro 640\): created/);
    const s = await snapshot();
    assert.deepEqual(s.accounts.map((a) => [a.scenario, a.slug, a.display_name, a.plan, a.status]), [
      ['basic', 'demo-plan-basic', 'Demo: Basic', 'starter', 'active'], ['business', 'demo-plan-business', 'Demo: Business', 'enterprise', 'active'],
      ['buyer', 'demo-plan-buyer', 'Demo: Buyer', 'buyer', 'active'], ['pro_160', 'demo-plan-pro-160', 'Demo: Pro 160', 'growth', 'active'],
      ['pro_2000', 'demo-plan-pro-2000', 'Demo: Pro 2000', 'growth', 'active'], ['pro_640', 'demo-plan-pro-640', 'Demo: Pro 640', 'growth', 'active'],
      ['trial', 'demo-plan-trial', 'Demo: Trial', 'trial', 'active']]);
    // The plan comes from the account itself: no Stripe subscription anywhere.
    assert.equal((await all(`SELECT count(*)::int AS n FROM billing.subscription WHERE tenant_id IN (SELECT tenant_id FROM platform.demo_account)`))[0].n, 0);
    for (const a of s.accounts) assert.ok((await all('SELECT platform.plan_for($1) AS p', [a.id]))[0].p, `${a.scenario} has a plan`);
    // An owner and a viewer in each, at addresses that can never receive mail.
    assert.equal(s.people.length, 14);
    for (const p of s.people) assert.match(p.email, /^(owner|viewer)@demo-plan-[a-z0-9-]+\.demo-portfolio\.invalid$/);
    assert.ok(s.people.filter((p) => p.email.startsWith('owner@')).every((p) => p.roles.includes('account:owner')));
    assert.ok(s.people.filter((p) => p.email.startsWith('viewer@')).every((p) => !p.roles.includes('account:owner') && !p.roles.includes('farm:onboard')));

    const rf90 = await farmOf('RF-90');
    assert.equal(rf90.tenant_id, await accountOf('pro_640'));
    // Two parcels, one of them in two pieces: three parcel rows, and one outline of all of them.
    assert.deepEqual((await all('SELECT name FROM farm.parcel WHERE farm_id = $1 ORDER BY name', [rf90.farm_id])).map((r) => r.name),
      ['Home parcel', 'Split parcel (part 1)', 'Split parcel (part 2)']);
    const [farm] = await all(`SELECT name, crops, ST_NumGeometries(boundaries::geometry) AS parts, total_area_ha FROM farm.farm_profile WHERE id = $1`, [rf90.farm_id]);
    assert.deepEqual([farm.name, farm.crops, farm.parts], ['Test Reference Farm Ninety', ['grapes'], 3]);
    // Zones keep their kind, crop, source and confidence.
    assert.deepEqual(await all(`SELECT z.name, z.type, r.kind, r.crop, r.source, r.confidence FROM farm.zone z JOIN farm.public_reference_zone r ON r.zone_id = z.id WHERE z.farm_id = $1 ORDER BY z.name`, [rf90.farm_id]), [
      { name: 'North block', type: 'vineyard', kind: 'vineyard', crop: 'grapes', source: 'Test parcel dataset', confidence: 'estimated' },
      { name: 'South pasture', type: 'pasture', kind: 'pasture', crop: null, source: 'Test parcel dataset', confidence: 'estimated' }]);
    const [pr] = await all('SELECT * FROM farm.public_reference WHERE property_id = $1', ['RF-90']);
    assert.equal(pr.label, 'Public reference property, not a customer');
    assert.equal(pr.outline_confidence, 'estimated');   // one parcel is estimated
    assert.equal(pr.geometry_version, 1);
    assert.deepEqual(pr.outline_sources.map((x) => [x.parcel, x.source, x.confidence]), [['Home parcel', 'Test parcel dataset', 'verified'], ['Split parcel', 'Second test dataset', 'estimated']]);
    assert.equal(pr.outline_sources[0].licence, 'Test licence (https://example.invalid/licence)');
    assert.deepEqual(pr.missing, ['Everything: this is a test fixture.']);

    // The buyer account: two supplier farms under two suppliers.
    const buyer = await accountOf('buyer');
    assert.deepEqual(await all(`SELECT f.name AS farm, s.name AS supplier FROM farm.farm_profile f JOIN farm.supplier s ON s.id = f.supplier_id WHERE f.tenant_id = $1 ORDER BY f.name`, [buyer]), [
      { farm: 'Test Reference Supplier One', supplier: 'Test Reference Supplier One (public reference)' },
      { farm: 'Test Reference Supplier Two', supplier: 'Test Reference Supplier Two (public reference)' }]);
  });

  test('loading twice changes nothing', async () => {
    const first = await snapshot();
    const out = await load();
    assert.equal((out.match(/: unchanged/g) ?? []).length, 3, out);
    assert.deepEqual(await snapshot(), first);
  });

  test('a changed file updates the farm, with a new geometry version for a new outline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'demo-portfolio-'));
    try {
      cpSync(FIXTURES, dir, { recursive: true });
      const file = join(dir, 'RF-90.json');
      const m = JSON.parse(readFileSync(file, 'utf8'));
      const rf90 = await farmOf('RF-90');
      const zonesBefore = Object.fromEntries((await all('SELECT name, id FROM farm.zone WHERE farm_id = $1', [rf90.farm_id])).map((z) => [z.name, z.id]));

      // Words only: same geometry version, same zones.
      m.acreage_note = 'A different note.';
      writeFileSync(file, JSON.stringify(m));
      assert.match(await load(dir), /RF-90 .*: details updated, outline unchanged/);
      let [pr] = await all('SELECT geometry_version, acreage_note FROM farm.public_reference WHERE property_id = $1', ['RF-90']);
      assert.deepEqual(pr, { geometry_version: 1, acreage_note: 'A different note.' });

      // A wider home parcel and a moved pasture zone: version 2; the unchanged zone keeps its id.
      m.parcels[0].geometry.coordinates[0] = [[-121.40, 38.50], [-121.395, 38.50], [-121.395, 38.505], [-121.40, 38.505], [-121.40, 38.50]];
      m.zones[1].geometry.coordinates[0] = [[-121.397, 38.503], [-121.396, 38.503], [-121.396, 38.504], [-121.397, 38.504], [-121.397, 38.503]];
      writeFileSync(file, JSON.stringify(m));
      assert.match(await load(dir), /RF-90 .*: outline changed: geometry version 2/);
      [pr] = await all('SELECT geometry_version FROM farm.public_reference WHERE property_id = $1', ['RF-90']);
      assert.equal(pr.geometry_version, 2);
      assert.deepEqual((await all('SELECT version FROM farm.public_reference_version WHERE farm_id = $1 ORDER BY version', [rf90.farm_id])).map((r) => r.version), [1, 2]);
      const zonesAfter = Object.fromEntries((await all('SELECT name, id FROM farm.zone WHERE farm_id = $1', [rf90.farm_id])).map((z) => [z.name, z.id]));
      assert.equal(zonesAfter['North block'], zonesBefore['North block']);
      assert.notEqual(zonesAfter['South pasture'], zonesBefore['South pasture']);
      const [{ area }] = await all('SELECT ST_Area(geom) AS area FROM farm.parcel WHERE farm_id = $1 AND name = $2', [rf90.farm_id, 'Home parcel']);
      assert.ok(area > 200_000, `the new home parcel is about 24 ha, got ${area} m²`);
      // And loading the changed file again changes nothing more.
      const s = await snapshot();
      assert.match(await load(dir), /RF-90 .*: unchanged/);
      assert.deepEqual(await snapshot(), s);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('refuses an invalid outline and writes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'demo-portfolio-'));
    try {
      cpSync(FIXTURES, dir, { recursive: true });
      const file = join(dir, 'RF-91.json');
      const m = JSON.parse(readFileSync(file, 'utf8'));
      // A bow tie: closed, but crossing itself.
      m.parcels[0].geometry.coordinates[0] = [[-121.30, 38.40], [-121.29, 38.41], [-121.29, 38.40], [-121.30, 38.41], [-121.30, 38.40]];
      m.name = 'Renamed';
      writeFileSync(file, JSON.stringify(m));
      const s = await snapshot();
      const r = await loader(['--manifests', dir]);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /invalid outline\(s\), not repaired:\s+RF-91 parcel "Home parcel": Self-intersection/);
      assert.deepEqual(await snapshot(), s);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('the banner', () => {
  let rf90; let ownFarm;
  before(async () => {
    rf90 = await farmOf('RF-90');
    [{ id: ownFarm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 LIMIT 1', [owner.tenant]);
    await all(`UPDATE platform.capability SET state = 'on' WHERE id = 'reports'`);
  });
  const asStaffIn = (tenant) => (path) => raw('GET', path, { token: admin.token, pass: admin.pass, tenant });

  test('on a public reference farm\'s page, and on no other farm', async () => {
    const r = await asStaffIn(rf90.tenant_id)(`/farm/farms/${rf90.farm_id}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.public_reference.line, LINE);
    assert.equal(r.data.public_reference.label, 'Public reference property, not a customer');
    const list = await asStaffIn(rf90.tenant_id)('/farm/farms');
    assert.equal(list.data.find((f) => f.id === rf90.farm_id).public_reference.line, LINE);
    // A customer's own farms: never.
    const mine = await owner.get('/farm/farms');
    assert.equal(mine.status, 200);
    assert.ok(mine.data.length > 0);
    for (const f of mine.data) assert.equal(f.public_reference, null, f.name);
    assert.equal((await owner.get(`/farm/farms/${ownFarm}`)).data.public_reference, null);
  });

  // A report in the current form, written straight into the table (making one is tested elsewhere).
  const report = async (tenantId, farmId) => (await all(
    `INSERT INTO farm.report (tenant_id, farm_id, type, title, period_start, period_end, status, summary, sections)
     VALUES ($1, $2, 'on-demand', 'Field report: test', now() - interval '30 days', now(), 'final', 'Test.', '{"version":2,"kind":"field","highlights":["Test."]}')
     RETURNING id, tenant_id, farm_id, title, period_start, period_end, summary, sections, whole_account, supplier_id`, [tenantId, farmId]))[0];
  const shareLink = async (r) => {
    const token = randomBytes(32).toString('base64url');
    await all(`INSERT INTO farm.report_share (tenant_id, report_id, token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '7 days')`,
      [r.tenant_id, r.id, createHash('sha256').update(token).digest('hex')]);
    return raw('POST', '/shared/report', { pass: admin.pass, body: { token } });
  };

  test('on its reports and shared links, and on no other report', async () => {
    const demoReport = await report(rf90.tenant_id, rf90.farm_id);
    const ownReport = await report(owner.tenant, ownFarm);
    const r = await asStaffIn(rf90.tenant_id)(`/farm/reports/${demoReport.id}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.public_reference.line, LINE);
    const o = await owner.get(`/farm/reports/${ownReport.id}`);
    assert.equal(o.status, 200, o.text);
    assert.equal(o.data.public_reference, null);

    const shared = await shareLink(demoReport);
    assert.equal(shared.status, 200, shared.text);
    assert.equal(shared.data.public_reference.line, LINE);
    assert.ok(!JSON.stringify(shared.data.public_reference).includes(rf90.farm_id), 'no ids on a shared link');
    const sharedOwn = await shareLink(ownReport);
    assert.equal(sharedOwn.status, 200, sharedOwn.text);
    assert.ok(!('public_reference' in sharedOwn.data), 'another report\'s link answers as it always did');
  });

  // A report about the whole account (command, attention, land, executive…): farm_id is null.
  const accountReport = async (tenantId) => (await all(
    `INSERT INTO farm.report (tenant_id, farm_id, type, title, period_start, period_end, status, summary, sections, whole_account)
     VALUES ($1, NULL, 'on-demand', 'Field report: test', now() - interval '30 days', now(), 'final', 'Test.', '{"version":2,"kind":"command","highlights":["Test."]}', true)
     RETURNING id, tenant_id, farm_id, title, period_start, period_end, summary, sections, whole_account, supplier_id`, [tenantId]))[0];

  test('on whole-account reports of a demo account (page, shared link, email), and on no customer\'s', async () => {
    const demoReport = await accountReport(rf90.tenant_id);
    const ownReport = await accountReport(owner.tenant);
    const r = await asStaffIn(rf90.tenant_id)(`/farm/reports/${demoReport.id}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.public_reference.line, LINE);
    const o = await owner.get(`/farm/reports/${ownReport.id}`);
    assert.equal(o.status, 200, o.text);
    assert.equal(o.data.public_reference, null);

    const shared = await shareLink(demoReport);
    assert.equal(shared.status, 200, shared.text);
    assert.equal(shared.data.farm_id, null);
    assert.equal(shared.data.public_reference.line, LINE);
    const sharedOwn = await shareLink(ownReport);
    assert.equal(sharedOwn.status, 200, sharedOwn.text);
    assert.ok(!('public_reference' in sharedOwn.data), 'a customer\'s account report link answers as it always did');

    const { queueReportEmails } = await import('../../api/v1/farm/report-schedule.mjs');
    const [demoOwner] = await all(`SELECT email FROM iam.user_profile WHERE tenant_id = $1 AND email LIKE 'owner@%'`, [rf90.tenant_id]);
    const [ownOwner] = await all('SELECT email FROM iam.user_profile WHERE id = $1', [owner.id]);
    const c = await harness.db.connect();
    try {
      await queueReportEmails(c, rf90.tenant_id, demoReport, [demoOwner.email]);
      await queueReportEmails(c, owner.tenant, ownReport, [ownOwner.email]);
    } finally { c.release(); }
    const vars = async (id) => (await all(`SELECT payload FROM email.outbox WHERE kind = 'farm_report' AND payload->'vars'->>'report_id' = $1`, [id]))[0].payload.vars;
    const { farmReport } = await import('../../api/v1/email/templates.mjs');
    assert.match(farmReport(await vars(demoReport.id)).text, new RegExp(LINE.replace(/[.()]/g, '\\$&')));
    const ownMail = farmReport(await vars(ownReport.id));
    assert.doesNotMatch(ownMail.text + ownMail.html, /Public reference/);
  });

  test('an account report joins the sources of every reference farm in the account', async () => {
    const { referenceSql, publicReference } = await import('../../api/v1/platform/demo-portfolio.mjs');
    const ref = async (farm, tenant) => publicReference((await all(`SELECT ${referenceSql('$1::uuid', '$2::uuid')} AS ref`, [farm, tenant]))[0].ref);
    const buyer = await accountOf('buyer');
    assert.equal((await ref(null, buyer)).line, 'Public reference property, not a customer. Outlines: verified from Test parcel dataset.');
    assert.equal((await ref(null, rf90.tenant_id)).line, LINE);
    assert.equal((await ref(rf90.farm_id, rf90.tenant_id)).line, LINE);
    assert.equal(await ref(null, owner.tenant), null);
    assert.equal(await ref(ownFarm, owner.tenant), null);
    // A customer's farm id with a demo account's farm elsewhere: still nothing.
    assert.equal(await ref(ownFarm, buyer), null);
  });

  test('in its alert emails, and in no other', async () => {
    const { queueAlertEmails } = await import('../../api/v1/farm/alert-emails.mjs');
    const alerts = [{ title: 'Test alert: banner', summary: 'Test.' }];
    const c = await harness.db.connect();
    try {
      await queueAlertEmails(c, rf90.tenant_id, { farm: 'Test Reference Farm Ninety', farmId: rf90.farm_id, alerts, kind: 'other', note: 'Test.' });
      await queueAlertEmails(c, owner.tenant, { farm: 'Own farm', farmId: ownFarm, alerts, kind: 'other', note: 'Test.' });
    } finally { c.release(); }
    const sent = async (tenant) => (await all(`SELECT payload FROM email.outbox WHERE kind = 'farm_alert' AND tenant_id = $1 AND payload->'vars'->'changes'->0->>'title' = 'Test alert: banner'`, [tenant])).map((r) => r.payload.vars);
    const { farmAlert } = await import('../../api/v1/email/templates.mjs');
    const demoMails = await sent(rf90.tenant_id);
    assert.ok(demoMails.length > 0, 'the demo owner is on the list');
    for (const v of demoMails) {
      const m = farmAlert(v);
      assert.match(m.text, new RegExp(LINE.replace(/[.()]/g, '\\$&')));
      assert.match(m.html, /Public reference property, not a customer/);
    }
    const ownMails = await sent(owner.tenant);
    assert.ok(ownMails.length > 0, 'the customer\'s owner is on the list');
    for (const v of ownMails) {
      assert.equal(v.public_reference, null);
      const m = farmAlert(v);
      assert.doesNotMatch(m.text + m.html, /Public reference/);
    }
  });

  test('in its report emails, and in no other', async () => {
    const { queueReportEmails } = await import('../../api/v1/farm/report-schedule.mjs');
    const demoReport = await report(rf90.tenant_id, rf90.farm_id);
    const ownReport = await report(owner.tenant, ownFarm);
    const [demoOwner] = await all(`SELECT email FROM iam.user_profile WHERE tenant_id = $1 AND email LIKE 'owner@%'`, [rf90.tenant_id]);
    const [ownOwner] = await all('SELECT email FROM iam.user_profile WHERE id = $1', [owner.id]);
    const c = await harness.db.connect();
    try {
      await queueReportEmails(c, rf90.tenant_id, demoReport, [demoOwner.email]);
      await queueReportEmails(c, owner.tenant, ownReport, [ownOwner.email]);
    } finally { c.release(); }
    const payload = async (id) => (await all(`SELECT payload FROM email.outbox WHERE kind = 'farm_report' AND payload->'vars'->>'report_id' = $1`, [id]))[0].payload;
    const { farmReport } = await import('../../api/v1/email/templates.mjs');
    const demoMail = farmReport((await payload(demoReport.id)).vars);
    assert.match(demoMail.text, new RegExp(LINE.replace(/[.()]/g, '\\$&')));
    const ownMail = farmReport((await payload(ownReport.id)).vars);
    assert.doesNotMatch(ownMail.text + ownMail.html, /Public reference/);
  });
});

describe('the staff "Switch demo plan" menu', () => {
  test('with the switch off, there is no list, even for staff', async () => {
    const r = await admin.get('/farm/demo/accounts');
    assert.equal(r.status, 200);
    assert.deepEqual(r.data, []);
  });

  test('with the switch on, staff get the seven accounts in plan order, and nobody else does', async () => {
    const port = fakePort(3);
    const child = spawn(process.execPath, ['api/server.mjs'], { cwd: APP, env: { ...process.env, PORT: String(port), DEMO_PORTFOLIO: '1', SCAN_WORKER: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
    try {
      const at = (path, who) => fetch(`http://127.0.0.1:${port}/api/v1${path}`, { headers: { authorization: `Bearer ${who.token}`, 'x-access-pass': who.pass }, signal: AbortSignal.timeout(20_000) });
      let up = false;
      for (let i = 0; i < 120 && !up; i++) {
        if (child.exitCode !== null) break;
        try { up = (await fetch(`http://127.0.0.1:${port}/readyz`)).ok; } catch { /* not yet */ }
        if (!up) await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(up, `the second API did not start:\n${log.slice(-2000)}`);
      const r = await at('/farm/demo/accounts', admin);
      assert.equal(r.status, 200);
      const list = (await r.json()).data;
      assert.deepEqual(list.map((x) => x.display_name), ['Demo: Trial', 'Demo: Basic', 'Demo: Pro 160', 'Demo: Pro 640', 'Demo: Pro 2000', 'Demo: Business', 'Demo: Buyer']);
      assert.equal(list.find((x) => x.scenario === 'pro_640').id, await accountOf('pro_640'));
      assert.equal((await at('/farm/demo/accounts', owner)).status, 403);
      // The existing staff switch takes staff into a demo account: its farms answer.
      const farms = await fetch(`http://127.0.0.1:${port}/api/v1/farm/farms`, { headers: { authorization: `Bearer ${admin.token}`, 'x-access-pass': admin.pass, 'x-tenant-id': list[3].id } });
      assert.equal(farms.status, 200);
      assert.deepEqual((await farms.json()).data.map((f) => f.name), ['Test Reference Farm Ninety']);
    } finally {
      child.kill();
      await new Promise((r) => { child.once('exit', r); setTimeout(r, 5000); });
    }
  });
});

describe('removal', () => {
  test('removes every demo account and everything in it, and nothing else', async () => {
    const demoIds = (await all('SELECT tenant_id FROM platform.demo_account')).map((x) => x.tenant_id);
    assert.equal(demoIds.length, 7);
    const r = await loader(['--remove']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /removed 7 demo account\(s\)/);
    // Uploaded files go too (close-account.mjs's way), or the owner is told why not.
    assert.match(r.out, /removed \d+ uploaded file\(s\) of the demo accounts|MINIO_ENDPOINT is not set|MINIO_ENDPOINT \(.*\) is not this computer|uploaded files of .* not removed/);
    const s = await snapshot();
    for (const [k, v] of Object.entries(s)) assert.deepEqual(v, [], k);
    assert.equal((await all(`SELECT count(*)::int AS n FROM iam.tenant WHERE slug LIKE 'demo-plan-%'`))[0].n, 0);
    for (const t of ['farm.public_reference', 'farm.public_reference_zone', 'farm.public_reference_version', 'platform.demo_account']) {
      assert.equal((await all(`SELECT count(*)::int AS n FROM ${t}`))[0].n, 0, t);
    }
    // A demo account that staff looked into keeps only its append-only audit records; its
    // account row stays renamed and closed, holding nothing else.
    for (const id of demoIds) {
      const [t] = await all('SELECT slug, display_name, status, deleted_at FROM iam.tenant WHERE id = $1', [id]);
      if (!t) continue;
      assert.match(t.slug, /^erased-/); assert.equal(t.display_name, 'Erased account'); assert.equal(t.status, 'suspended'); assert.ok(t.deleted_at);
      for (const table of ['iam.user_profile', 'farm.farm_profile', 'farm.zone', 'farm.parcel', 'farm.supplier', 'farm.report']) {
        assert.equal((await all(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [id]))[0].n, 0, table);
      }
    }
    // Other customers' rows are exactly as they were before the first load (the reports
    // the banner tests wrote for demo-buyer aside).
    const now = await others();
    const banner = (await all(`SELECT id FROM farm.report WHERE title = 'Field report: test'`)).map((x) => x.id);
    assert.deepEqual({ ...now, tenants: now.tenants.filter((x) => !demoIds.includes(x.id)), reports: now.reports.filter((x) => !banner.includes(x.id)) }, before0);
    // Again: nothing left to remove, nothing else touched.
    const again = await loader(['--remove']);
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /removed 0 demo account\(s\)/);
  });
});

// The loader with arguments as given, no --database added.
function execLoader(args) {
  return new Promise((res) => {
    execFile(process.execPath, ['scripts/demo/load-portfolio.mjs', ...args],
      { cwd: APP, env: { ...process.env, NODE_ENV: 'development', DEMO_PORTFOLIO: '1' }, timeout: 60_000 },
      (err, stdout, stderr) => res({ code: err?.code ?? 0, out: stdout + stderr }));
  });
}
