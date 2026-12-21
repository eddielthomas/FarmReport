// The sales demonstration portfolio: the switch, where the loader may write, the property
// files, the banner's words and the staff menu's route. Notes: docs/core/demo-portfolio.md.
//   node --test tests/unit/demo-portfolio.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

// kit.mjs (imported by the feature) opens a pool from these; nothing listens on port 1.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '1', PGUSER: 'nobody', PGDATABASE: 'farm_unit_test' });

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES = join(APP, 'tests', 'fixtures', 'demo-portfolio');
const { startupProblems, DEV_ONLY } = await import('../../api/v1/lib/hardening.mjs');
const demo = await import('../../api/v1/platform/demo-portfolio.mjs');
const { demoTarget } = await import('../../scripts/demo/target.mjs');
// The screen rules, cut from their marked pure parts (the join-screens.test.mjs method:
// Node cannot load the screens themselves, which import React and the app's paths).
async function pure(rel) {
  const text = readFileSync(join(APP, 'src/crm', rel), 'utf8');
  const m = /\/\/ --- pure:[^\n]*\n([\s\S]*?)\/\/ --- end pure ---/.exec(text);
  assert.ok(m, `${rel} has no marked pure part`);
  assert.doesNotMatch(m[1], /^\s*import\s/m, `${rel}: the pure part must not import`);
  return import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(m[1])).toString('base64')}`);
}
const fixture = (id) => JSON.parse(readFileSync(join(FIXTURES, `${id}.json`), 'utf8'));
const DEV = { NODE_ENV: 'development', DEMO_PORTFOLIO: '1' };
const DB = { PGHOST: '127.0.0.1', PGPORT: '5444', PGUSER: 'farm', PGDATABASE: 'farm' };

describe('the demo switch', () => {
  test('is off by default and on only in development', () => {
    assert.equal(demo.demoPortfolioOn({}), false);
    assert.equal(demo.demoPortfolioOn({ NODE_ENV: 'development' }), false);
    assert.equal(demo.demoPortfolioOn({ NODE_ENV: 'development', DEMO_PORTFOLIO: '0' }), false);
    assert.equal(demo.demoPortfolioOn({ NODE_ENV: 'development', DEMO_PORTFOLIO: 'yes' }), false);
    assert.equal(demo.demoPortfolioOn(DEV), true);
    for (const NODE_ENV of ['production', 'staging', 'test', undefined]) assert.equal(demo.demoPortfolioOn({ NODE_ENV, DEMO_PORTFOLIO: '1' }), false, String(NODE_ENV));
  });

  test('the start-up guard refuses it outside development', () => {
    assert.ok(Object.hasOwn(DEV_ONLY, 'DEMO_PORTFOLIO'));
    const prod = { APP_ORIGIN: 'https://report.farm', OIDC_ISSUER_URL: 'https://id.report.farm/realms/farm', RWR_VERTICAL: 'farm' };
    for (const NODE_ENV of ['production', 'staging', 'test', undefined]) {
      const { errors } = startupProblems({ ...prod, NODE_ENV, DEMO_PORTFOLIO: '1' });
      assert.match(errors.join(' '), /development-only settings.*DEMO_PORTFOLIO/, String(NODE_ENV));
    }
    // Unset, empty or 0 is off, and is no reason to stop.
    for (const v of [undefined, '', '0']) {
      const { errors } = startupProblems({ ...prod, NODE_ENV: 'production', ...(v === undefined ? {} : { DEMO_PORTFOLIO: v }) });
      assert.doesNotMatch(errors.join(' '), /DEMO_PORTFOLIO/, String(v));
    }
    assert.deepEqual(startupProblems({ NODE_ENV: 'development', DEMO_PORTFOLIO: '1' }).errors, []);
  });
});

describe('where the loader may write', () => {
  test('a named Report.Farm database on this computer, with the switch on', () => {
    assert.equal(demoTarget({ ...DB, ...DEV }, { database: 'farm_demo_test' }).database, 'farm_demo_test');
    assert.equal(demoTarget({ ...DB, ...DEV, PGHOST: 'localhost' }, { database: 'farm_demo_test' }).host, 'localhost');
  });
  test('refuses with the switch off or outside development', () => {
    for (const env of [{ ...DB }, { ...DB, NODE_ENV: 'development' }, { ...DB, NODE_ENV: 'production', DEMO_PORTFOLIO: '1' }, { ...DB, DEMO_PORTFOLIO: '1' }]) {
      assert.throws(() => demoTarget(env, { database: 'farm_demo_test' }), /refusing: the demo switch is off/);
    }
  });
  test('refuses without a database named on the command line, even when PGDATABASE is set', () => {
    assert.throws(() => demoTarget({ ...DB, ...DEV }, {}), /--database/);
    assert.throws(() => demoTarget({ ...DB, ...DEV }, { database: '  ' }), /--database/);
  });
  test('refuses the development database without --dev', () => {
    assert.throws(() => demoTarget({ ...DB, ...DEV }, { database: 'farm' }), /development database.*--dev/);
    assert.equal(demoTarget({ ...DB, ...DEV }, { database: 'farm', dev: true }).database, 'farm');
  });
  test('refuses another computer, even with FARM_SCRIPT_ALLOW_REMOTE_DB', () => {
    for (const PGHOST of ['db.example.com', '10.0.0.5', '192.168.1.2']) {
      assert.throws(() => demoTarget({ ...DB, ...DEV, PGHOST }, { database: 'farm_demo_test' }), /not this computer/, PGHOST);
      assert.throws(() => demoTarget({ ...DB, ...DEV, PGHOST, FARM_SCRIPT_ALLOW_REMOTE_DB: '1' }, { database: 'farm_demo_test' }), /not this computer/, PGHOST);
    }
  });
  test('refuses other products\' databases and port 5434', () => {
    for (const database of ['rwr', 'postgres', 'farm_demo', 'customers']) assert.throws(() => demoTarget({ ...DB, ...DEV }, { database }), /not a Report\.Farm database/, database);
    assert.throws(() => demoTarget({ ...DB, ...DEV, PGPORT: '5434' }, { database: 'farm_demo_test' }), /port 5434/);
  });

  // The script itself, run with bad settings: one "refusing" line, exit 2, and no
  // connection (port 1, where nothing listens, would show ECONNREFUSED).
  const run = (env, args) => new Promise((res) => {
    execFile(process.execPath, ['scripts/demo/load-portfolio.mjs', '--manifests', FIXTURES, ...args], { cwd: APP, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, timeout: 30000 },
      (err, stdout, stderr) => res({ code: err?.code ?? 0, out: stdout + stderr }));
  });
  const BAD = { PGHOST: '127.0.0.1', PGPORT: '1', PGUSER: 'farm', PGDATABASE: 'farm' };
  for (const [what, env, args] of [
    ['switch off', { ...BAD, NODE_ENV: 'development' }, ['--database', 'farm_demo_test']],
    ['production', { ...BAD, NODE_ENV: 'production', DEMO_PORTFOLIO: '1' }, ['--database', 'farm_demo_test']],
    ['no --database', { ...BAD, ...DEV }, []],
    ['the dev database', { ...BAD, ...DEV }, ['--database', 'farm']],
    ['another computer', { ...BAD, ...DEV, PGHOST: 'db.example.com', FARM_SCRIPT_ALLOW_REMOTE_DB: '1' }, ['--database', 'farm_demo_test']],
    ['--remove with the switch off', { ...BAD, NODE_ENV: 'development' }, ['--database', 'farm_demo_test', '--remove']],
  ]) {
    test(`the script refuses: ${what}`, async () => {
      const { code, out } = await run(env, args);
      assert.equal(code, 2, out);
      assert.match(out, /\[load-portfolio\] refusing: /);
      assert.doesNotMatch(out, /ECONNREFUSED|at .*\.mjs:\d+/);
    });
  }
  test('--check reads the files and connects to nothing', async () => {
    const { code, out } = await run({}, ['--check']);
    assert.equal(code, 0, out);
    assert.match(out, /3 file\(s\) ready, 0 problem/);
  });
});

describe('the property files', () => {
  test('the fixtures pass, and keep what the loader needs', () => {
    const { value, errors } = demo.checkManifest(fixture('RF-90'), 'RF-90.json');
    assert.deepEqual(errors, []);
    assert.equal(value.plan, 'pro_640');
    assert.equal(value.parcels.length, 2);
    assert.deepEqual(value.zones.map((z) => [z.name, z.kind, z.crop, z.confidence]), [['North block', 'vineyard', 'grapes', 'estimated'], ['South pasture', 'pasture', null, 'estimated']]);
  });
  const bad = (change, re) => {
    const m = structuredClone(fixture('RF-90'));
    change(m);
    const { value, errors } = demo.checkManifest(m, 'RF-90.json');
    assert.equal(value, null);
    assert.match(errors.join(' | '), re);
  };
  test('anything unclear is refused', () => {
    bad((m) => { m.label = 'Public reference'; }, /label must be exactly/);
    bad((m) => { m.public_reference = false; }, /public_reference must be true/);
    bad((m) => { m.plan = 'pro'; }, /plan must be one of/);
    bad((m) => { m.id = 'RF-7'; }, /id must look like/);
    bad((m) => { m.id = 'RF-91'; }, /must be named RF-91\.json/);
    bad((m) => { m.parcels = []; }, /parcels must list/);
    bad((m) => { m.parcels[0].geometry.coordinates[0].pop(); }, /not closed/);
    bad((m) => { m.parcels[0].geometry.coordinates[0][1] = [500, 38.5]; }, /outside longitude\/latitude/);
    bad((m) => { m.parcels[0].geometry = { type: 'Point', coordinates: [1, 2] }; }, /Polygon or MultiPolygon/);
    bad((m) => { m.zones[0].geometry = { type: 'Point', coordinates: [1, 2] }; }, /zone 1: geometry must be a Polygon or MultiPolygon/);
    bad((m) => { m.parcels[0].confidence = 'likely'; }, /confidence must be/);
    bad((m) => { delete m.parcels[0].licence; }, /licence is missing/);
    bad((m) => { m.parcels[0].retrieved = 'Dec 20'; }, /retrieved must be YYYY-MM-DD/);
    bad((m) => { m.zones[0].kind = 'field'; }, /kind must be one of/);
    bad((m) => { m.mapped_acres = '170'; }, /mapped_acres must be a number/);
    assert.deepEqual(demo.checkManifest([], 'x.json').errors, ['the file is not a JSON object']);
  });
  test('long text the format allows is accepted, and too-long text is never called missing', () => {
    const m = structuredClone(fixture('RF-90'));
    m.parcels[0].licence = `unclear (commercial-use terms unconfirmed). ${'x'.repeat(600)}`;
    m.parcels[0].why = 'w'.repeat(3000);
    m.zones[0].licence = 'l'.repeat(1200);
    m.sources_tried = [{ name: 'n'.repeat(300), url: 'https://example.invalid', result: 'licence unclear' }];
    m.missing = ['m'.repeat(2500)];
    const ok = demo.checkManifest(m, 'RF-90.json');
    assert.deepEqual(ok.errors, []);
    assert.equal(ok.value.parcels[0].licence.length, m.parcels[0].licence.length);
    bad((x) => { x.parcels[0].licence = 'x'.repeat(10_001); }, /parcel 1: licence is too long \(10001 characters; at most 10000\)/);
    bad((x) => { x.sources_tried = [{ name: 'n'.repeat(10_001) }]; }, /sources_tried 1: name is too long/);
    bad((x) => { x.sources_tried = [{ url: 'https://example.invalid' }]; }, /sources_tried 1: name is missing/);
    bad((x) => { x.parcels[0].licence = '   '; }, /parcel 1: licence is missing/);
    const long = structuredClone(fixture('RF-90'));
    long.parcels[0].licence = 'x'.repeat(10_001);
    assert.doesNotMatch(demo.checkManifest(long, 'RF-90.json').errors.join(' | '), /licence is missing/);
  });
  test('an account report\'s banner SQL takes one farm\'s row, or every reference farm of the account when there is no farm', () => {
    const sql = demo.referenceSql('$1::uuid', '$2::uuid');
    assert.match(sql, /pr\.farm_id = \$1::uuid AND pr\.tenant_id = \$2::uuid/);
    assert.match(sql, /WHERE \$1::uuid IS NULL AND pr\.tenant_id = \$2::uuid/);
    assert.match(sql, /HAVING count\(\*\) > 0/);
    for (const f of ['api/v1/farm/reports.mjs', 'api/v1/farm/report-share.mjs', 'api/v1/farm/report-schedule.mjs']) {
      assert.match(readFileSync(join(APP, f), 'utf8'), /referenceSql\(/, f);
    }
  });
  test('every zone gets a name of its own and one polygon, and nothing else changes', () => {
    const m = structuredClone(fixture('RF-90'));
    const sq = (lon) => [[[lon, 38.5], [lon + 0.001, 38.5], [lon + 0.001, 38.501], [lon, 38.501], [lon, 38.5]]];
    m.zones = [
      { ...m.zones[0], name: 'Building', geometry: { type: 'Polygon', coordinates: sq(-121.4) } },
      { ...m.zones[0], name: 'Building', geometry: { type: 'Polygon', coordinates: sq(-121.398) } },
      { ...m.zones[0], name: 'Building (2)', geometry: { type: 'Polygon', coordinates: sq(-121.396) } },
      { ...m.zones[0], name: 'Building', geometry: { type: 'Polygon', coordinates: sq(-121.394) } },
      { ...m.zones[1], name: 'Yard', geometry: { type: 'MultiPolygon', coordinates: [sq(-121.392), sq(-121.39)] } },
    ];
    const { value, errors } = demo.checkManifest(m, 'RF-90.json');
    assert.deepEqual(errors, []);
    assert.deepEqual(value.zones.map((z) => z.name), ['Building', 'Building (3)', 'Building (2)', 'Building (4)', 'Yard (part 1)', 'Yard (part 2)']);
    assert.ok(value.zones.every((z) => z.geometry.type === 'Polygon'));
    assert.deepEqual(value.zones[5].geometry.coordinates, sq(-121.39));
    assert.equal(value.zones[5].kind, 'pasture');
    assert.equal(new Set(value.zones.map((z) => z.name)).size, value.zones.length);
  });
  test('a height given as a third number is dropped from outlines', () => {
    const m = structuredClone(fixture('RF-90'));
    m.parcels[0].geometry.coordinates[0] = m.parcels[0].geometry.coordinates[0].map(([x, y]) => [x, y, 12.5]);
    const { value } = demo.checkManifest(m, 'RF-90.json');
    assert.ok(value.parcels[0].geometry.coordinates[0].every((pt) => pt.length === 2));
    assert.deepEqual(value.parcels[0].geometry, demo.checkManifest(fixture('RF-90'), 'RF-90.json').value.parcels[0].geometry);
  });
  test('a geometry change is told apart from a change of words', () => {
    const m = demo.checkManifest(fixture('RF-90'), 'RF-90.json').value;
    const words = { ...m, acreage_note: 'changed' };
    const land = structuredClone(m); land.parcels[0].geometry.coordinates[0][2][0] += 0.001;
    assert.equal(demo.fingerprint(demo.geometryOf(words)), demo.fingerprint(demo.geometryOf(m)));
    assert.notEqual(demo.fingerprint(words), demo.fingerprint(m));
    assert.notEqual(demo.fingerprint(demo.geometryOf(land)), demo.fingerprint(demo.geometryOf(m)));
    // Key order never matters.
    assert.equal(demo.fingerprint({ a: 1, b: [1, { c: 2, d: 3 }] }), demo.fingerprint({ b: [1, { d: 3, c: 2 }], a: 1 }));
  });
});

describe('the banner', () => {
  test('says what the property is and where its outlines come from', () => {
    const m = demo.checkManifest(fixture('RF-90'), 'RF-90.json').value;
    const pr = demo.publicReference({ outline_confidence: demo.outlineConfidence(m.parcels), outline_sources: demo.outlineSources(m) });
    assert.equal(pr.line, 'Public reference property, not a customer. Outlines: estimated from Test parcel dataset and Second test dataset.');
    assert.equal(pr.label, demo.LABEL);
    assert.deepEqual(pr.outline_sources, ['Test parcel dataset', 'Second test dataset']);
  });
  test('verified only when every parcel is', () => {
    assert.equal(demo.outlineConfidence([{ confidence: 'verified' }, { confidence: 'verified' }]), 'verified');
    assert.equal(demo.outlineConfidence([{ confidence: 'verified' }, { confidence: 'estimated' }]), 'estimated');
    assert.equal(demo.outlineConfidence([]), 'estimated');
    assert.equal(demo.publicReference({ outline_confidence: 'certain', outline_sources: [] }).outline_confidence, 'estimated');
  });
  test('long source lists are shortened, and nothing is invented when none are recorded', () => {
    assert.equal(demo.referenceLine({ outline_confidence: 'verified', outline_sources: ['A', 'B', 'C', 'D', 'E', 'F'] }),
      'Public reference property, not a customer. Outlines: verified from A, B, C, D and 2 more.');
    assert.equal(demo.referenceLine({ outline_confidence: 'verified', outline_sources: ['RPG'] }), 'Public reference property, not a customer. Outlines: verified from RPG.');
    assert.match(demo.referenceLine({ outline_confidence: 'estimated', outline_sources: [] }), /estimated from sources not recorded\.$/);
  });
  test('every other farm has none', () => {
    for (const raw of [null, undefined, 'x', 0]) assert.equal(demo.publicReference(raw), null);
  });
  test('a report email carries it only for a public reference farm', async () => {
    const { farmReport } = await import('../../api/v1/email/templates.mjs');
    const base = { title: 'Field report: Test', report_id: '00000000-0000-4000-8000-000000000001', farm_id: '00000000-0000-4000-8000-000000000002', start: '2026-11-01', end: '2026-12-01', points: ['Greener than last month.'] };
    const marked = farmReport({ ...base, public_reference: { outline_confidence: 'verified', outline_sources: [{ source: 'RPG' }] } });
    assert.match(marked.text, /Public reference property, not a customer\. Outlines: verified from RPG\./);
    assert.match(marked.html, /Public reference property, not a customer\. Outlines: verified from RPG\./);
    for (const pr of [undefined, null]) {
      const plain = farmReport({ ...base, public_reference: pr });
      assert.doesNotMatch(plain.text + plain.html, /Public reference/);
    }
  });
  test('an alert email carries it only for a public reference farm', async () => {
    const { farmAlert } = await import('../../api/v1/email/templates.mjs');
    const base = { farm: 'Test farm', farm_id: '00000000-0000-4000-8000-000000000002', changes: [{ title: 'Zone lost greenness', summary: 'Test.' }], kind: 'greenness' };
    const marked = farmAlert({ ...base, public_reference: { outline_confidence: 'estimated', outline_sources: [{ source: 'RPG' }] } });
    assert.match(marked.text, /Public reference property, not a customer\. Outlines: estimated from RPG\./);
    assert.match(marked.html, /Public reference property, not a customer\. Outlines: estimated from RPG\./);
    for (const pr of [undefined, null]) {
      const plain = farmAlert({ ...base, public_reference: pr });
      assert.doesNotMatch(plain.text + plain.html, /Public reference/);
    }
  });
  test('the farm page, every report and shared links draw it from the server, and only when it is there', () => {
    const src = (p) => readFileSync(join(APP, p), 'utf8');
    const banner = src('src/crm/components/farm/PublicReferenceBanner.tsx');
    assert.match(banner, /export function PublicReferenceBanner[^\n]*\n  if \(!reference \|\| !bannerLine\(reference\)\) return null;/);
    assert.match(banner, /export function PublicReferenceTag[^\n]*\n  if \(!reference \|\| !bannerLine\(reference\)\) return null;/);
    assert.match(src('src/crm/pages/farm/FarmDetail.tsx'), /<PublicReferenceBanner reference=\{f\?\.public_reference\} \/>/);
    // The home farm list and the buyer portfolio: a banner at the top and a tag on each farm.
    for (const page of ['src/crm/pages/farm/MyFarms.tsx', 'src/crm/pages/farm/PortfolioDashboard.tsx']) {
      const p = src(page);
      assert.match(p, /<PublicReferenceBanners items=\{(q|farms)\.data\} \/>/, page);
      assert.match(p, /<PublicReferenceTag reference=\{f\.public_reference\} \/>/, page);
    }
    const view = src('src/crm/pages/farm/ReportView.tsx');
    // Shared link, a current report, and the older plain form.
    assert.equal(view.match(/<ReferenceNote of=\{/g)?.length, 3);
  });
});

describe('what the screens draw', () => {
  const ref = (line, label = 'Public reference property, not a customer') => ({ label, line, outline_confidence: 'estimated', outline_sources: ['RPG'] });
  const LINE_A = 'Public reference property, not a customer. Outlines: estimated from RPG.';
  const LINE_B = 'Public reference property, not a customer. Outlines: verified from NAIP.';
  test('a farm, report or shared link with a reference draws its line, and anything else draws nothing', async () => {
    const { referenceOf, bannerLine } = await pure('components/farm/PublicReferenceBanner.tsx');
    assert.equal(bannerLine(referenceOf({ public_reference: ref(LINE_A) })), LINE_A);
    for (const x of [{ public_reference: null }, {}, null, undefined, { public_reference: { line: '' } }, { public_reference: ref('') }]) {
      assert.equal(bannerLine(referenceOf(x)), null, JSON.stringify(x));
    }
    assert.equal(bannerLine(null), null);
  });
  test('a list of farms draws one banner per distinct line, and none for customers\' farms', async () => {
    const { distinctReferences } = await pure('components/farm/PublicReferenceBanner.tsx');
    const farms = [{ id: 1, public_reference: ref(LINE_A) }, { id: 2, public_reference: ref(LINE_A) }, { id: 3, public_reference: ref(LINE_B) }, { id: 4, public_reference: null }];
    assert.deepEqual(distinctReferences(farms).map((r) => r.line), [LINE_A, LINE_B]);
    assert.deepEqual(distinctReferences([{ id: 4, public_reference: null }, { id: 5 }]), []);
    assert.deepEqual(distinctReferences(undefined), []);
    assert.deepEqual(distinctReferences([]), []);
  });
  test('the demo menu: platform staff only, and only when the server lists demo accounts', async () => {
    const { demoMenuShown, isStaff } = await pure('components/shell/DemoPlanMenu.tsx');
    const accounts = [{ scenario: 'trial', plan: 'trial', id: 'x', slug: 'demo-plan-trial', display_name: 'Demo: Trial' }];
    assert.equal(demoMenuShown(['platform:admin'], accounts), true);
    for (const roles of [['account:owner'], ['farm:view', 'alert:manage'], [], null, undefined]) {
      assert.equal(demoMenuShown(roles, accounts), false, String(roles));
      assert.equal(isStaff(roles), false);
    }
    // The switch off: the route answers 404, nothing is listed, nothing is drawn, even for staff.
    for (const none of [undefined, null, []]) assert.equal(demoMenuShown(['platform:admin'], none), false);
  });
});

describe('the staff "Switch demo plan" menu', () => {
  test('its route exists only with the switch on, and is for staff only', async () => {
    const { routesFor } = await import('../../api/v1/farm/features/demo-portfolio/feature.mjs');
    assert.deepEqual(routesFor({}), []);
    assert.deepEqual(routesFor({ NODE_ENV: 'production', DEMO_PORTFOLIO: '1' }), []);
    assert.deepEqual(routesFor({ NODE_ENV: 'development', DEMO_PORTFOLIO: '0' }), []);
    const on = routesFor(DEV);
    assert.equal(on.length, 1);
    assert.equal(on[0].path, '/farm/demo/accounts');
    assert.equal(on[0].needs, 'operator');
    assert.equal(on[0].capability, undefined);
  });
  test('the page shows it to platform staff only', () => {
    const nav = readFileSync(join(APP, 'src/crm/components/shell/TopNav.tsx'), 'utf8');
    assert.match(nav, /\(user\?\.roles \?\? \[\]\)\.includes\('platform:admin'\) && <DemoPlanMenu \/>/);
    const menu = readFileSync(join(APP, 'src/crm/components/shell/DemoPlanMenu.tsx'), 'utf8');
    assert.match(menu, /if \(!demoMenuShown\(user\?\.roles, q\.data\) \|\| !q\.data\) return null;/);
    assert.match(menu, /enabled: staff,/);
  });
  test('seven accounts, one per plan, named "Demo: <plan>"', () => {
    assert.deepEqual(demo.SCENARIO_ORDER, ['trial', 'basic', 'pro_160', 'pro_640', 'pro_2000', 'business', 'buyer']);
    assert.deepEqual(demo.SCENARIO_ORDER.map(demo.accountName), ['Demo: Trial', 'Demo: Basic', 'Demo: Pro 160', 'Demo: Pro 640', 'Demo: Pro 2000', 'Demo: Business', 'Demo: Buyer']);
    assert.equal(demo.accountSlug('pro_640'), 'demo-plan-pro-640');
    assert.match(demo.demoPerson('buyer', 'owner').email, /\.invalid$/);
  });
});
