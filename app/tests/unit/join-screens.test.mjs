// The screen-side rules finished after wave three (docs/core/join-screens.md): who a panel or
// page is shown to, what the studio says when a build's start or progress cannot be known,
// whose saved project a browser key holds, and who sees the map-layer controls.
//
// These rules sit inside screen files that import React and the app's own paths, which Node
// cannot load. Each file marks its pure part ("--- pure: ... ---" to "--- end pure ---"); the
// part has no imports, so it is cut out, its types stripped, and loaded on its own here.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { clearStudioStorage } from '../../src/crm/lib/studio-storage.ts';

const read = (rel) => readFileSync(new URL(`../../src/crm/${rel}`, import.meta.url), 'utf8');

async function pure(rel) {
  const src = read(rel);
  const m = /\/\/ --- pure:[^\n]*\n([\s\S]*?)\/\/ --- end pure ---/.exec(src);
  assert.ok(m, `${rel} has no marked pure part`);
  assert.doesNotMatch(m[1], /^\s*import\s/m, `${rel}: the pure part must not import`);
  const js = stripTypeScriptTypes(m[1]);
  return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
}

const { maySeeFor } = await pure('features/registry.tsx');
const scan = await pure('lib/scan-jobs.ts');
const { activeProjectKey, LEGACY_ACTIVE_KEY } = await pure('lib/customer-scenes.ts');
const scanless = await pure('components/gis/GisLayersCard.tsx');
const { mayChangeLayers } = scanless;

const MANAGER = ['farm:onboard', 'alert:manage'];
const VIEWER = ['farm:view'];
const STAFF = ['platform:admin'];

describe('who a panel or page is shown to', () => {
  const page = { capability: 'buyer-portfolio', roles: ['farm:onboard'], wholeAccount: true };
  test('a manager who sees every supplier, while it is available', () => {
    assert.equal(maySeeFor(page, { roles: MANAGER, limited: false, status: 'available' }), true);
  });
  test('not someone limited to one supplier, even a manager', () => {
    assert.equal(maySeeFor(page, { roles: MANAGER, limited: true, status: 'available' }), false);
  });
  test('not a viewer: the role is missing', () => {
    assert.equal(maySeeFor(page, { roles: VIEWER, limited: false, status: 'available' }), false);
  });
  test('staff always pass the role and supplier checks, never the capability', () => {
    assert.equal(maySeeFor(page, { roles: STAFF, limited: true, status: 'available' }), true);
    assert.equal(maySeeFor(page, { roles: STAFF, limited: false, status: 'unavailable' }), false);
  });
  test('a limited person still sees what is not for the whole account', () => {
    assert.equal(maySeeFor({ capability: 'farm-setup', roles: ['farm:onboard'] }, { roles: MANAGER, limited: true, status: 'available' }), true);
  });
  test('a manager-only farm panel is hidden from viewers', () => {
    const panel = { capability: 'farm-setup', reading: true, roles: ['farm:onboard'] };
    assert.equal(maySeeFor(panel, { roles: VIEWER, limited: false, status: 'available' }), false);
    assert.equal(maySeeFor(panel, { roles: MANAGER, limited: false, status: 'available' }), true);
  });
  test('paused shows only what is marked as reading; unknown or not loaded is no', () => {
    assert.equal(maySeeFor({ capability: 'x', reading: true }, { roles: VIEWER, limited: false, status: 'paused' }), true);
    assert.equal(maySeeFor({ capability: 'x' }, { roles: VIEWER, limited: false, status: 'paused' }), false);
    for (const status of [undefined, 'coming_soon', 'upgrade', 'unavailable', 'nonsense']) {
      assert.equal(maySeeFor({ capability: 'x', reading: true }, { roles: MANAGER, limited: false, status }), false, String(status));
    }
  });
  test('no capability, no roles, not whole-account: everyone, as before', () => {
    assert.equal(maySeeFor({}, { roles: [], limited: true }), true);
  });
});

describe('the studio: starting a build', () => {
  test('a start that could not be confirmed is not offered again', () => {
    const t = scan.scanStartFailureText({ message: 'scan_status_unknown', status: 504 });
    assert.equal(t, scan.SCAN_UNKNOWN_TEXT);
    assert.match(t, /could not confirm/);
    assert.match(t, /before starting another/);
    assert.doesNotMatch(t, /try again/i);
  });
  test('anything else did not start, and says to try again', () => {
    for (const e of [{ message: 'gateway_not_answering', status: 502 }, { message: 'aoi_from_geom_no_id', status: 502 }, { message: 'scan_not_started', status: 400 }, new Error('x'), null, undefined, 'text']) {
      assert.equal(scan.scanStartFailureText(e), scan.SCAN_NOT_STARTED_TEXT);
      assert.equal(scan.scanStartUnknown(e), false);
    }
  });
  test('a scan request that got no clear answer may have started a scan', () => {
    for (const e of [
      new TypeError('Failed to fetch'),            // the line dropped after the request went out
      { message: 'http_504', status: 504 },         // a proxy in front of the API gave up
      { message: 'http_500', status: 500 },
      { message: 'scan_status_unknown', status: 504 },
      null,
    ]) assert.equal(scan.scanMayHaveStarted(e), true, String(e?.message ?? e));
  });
  test('a clear refusal, not answering or not connected did not start one', () => {
    for (const e of [
      { message: 'farm_scan_rejected', status: 400 }, { message: 'forbidden', status: 403 },
      { message: 'feature_not_available', status: 403 }, { message: 'rate_limited', status: 429 },
      { message: 'gateway_not_answering', status: 502 }, { message: 'gateway_unconfigured', status: 503 },
    ]) assert.equal(scan.scanMayHaveStarted(e), false, e.message);
  });
  test('the scan request\'s failure becomes the words the page shows', () => {
    const dropped = scan.scanRequestError(new TypeError('Failed to fetch'));
    assert.equal(scan.scanStartFailureText(dropped), scan.SCAN_UNKNOWN_TEXT);
    assert.equal(scan.scanStartUnknown(dropped), true);
    assert.equal(scan.scanStartFailureText(scan.scanRequestError({ message: 'http_504', status: 504 })), scan.SCAN_UNKNOWN_TEXT);
    const refused = scan.scanRequestError({ message: 'farm_scan_rejected', status: 400 });
    assert.equal(scan.scanStartFailureText(refused), scan.SCAN_NOT_STARTED_TEXT);
    assert.equal(refused.status, 400);
  });
  test('launching wraps only the scan request; the page holds the button after an unknown start', () => {
    const src = read('lib/scan-jobs.ts');
    assert.match(src, /try \{ res = await runScan\(aoi\.aoiId, args\.signals\); \}\s*\n\s*catch \(err\) \{ throw scanRequestError\(err\); \}/);
    assert.ok(scan.SCAN_UNKNOWN_HOLD_MS >= 5 * 60 * 1000);
    const map = read('pages/farm/studio/StudioMap.tsx');
    assert.match(map, /setScanMsg\(\{ text: scanStartFailureText\(e\), failed: true, hold: unknown \}\)/);
    assert.match(map, /disabled=\{!bbox \|\| scanBusy \|\| !!scanMsg\?\.hold/);
    assert.match(map, /if \(!bbox \|\| scanBusy \|\| scanMsg\?\.hold\) return;/);
    assert.match(map, /scanMsg\?\.failed\s*\?\s*<p role="alert" className="[^"]*text-\[var\(--risk-high\)\]"/);
  });
});

describe('the studio: following a build', () => {
  test('a job the server no longer knows ends at once, not after 12 minutes', () => {
    assert.equal(scan.streamFailureFinal({ message: 'job_events_404', status: 404 }), scan.SCAN_FORGOTTEN_TEXT);
    assert.match(scan.SCAN_FORGOTTEN_TEXT, /no longer have a record of this scan/);
  });
  test('not connected ends it too', () => {
    assert.equal(scan.streamFailureFinal({ message: 'gateway_unconfigured', status: 503 }), scan.SCAN_NOT_CONNECTED_TEXT);
  });
  test('a dropped stream or a busy service is tried again', () => {
    for (const e of [{ message: 'job_events_502', status: 502 }, { message: 'job_events_504', status: 504 }, new TypeError('Failed to fetch'), null, undefined]) {
      assert.equal(scan.streamFailureFinal(e), null, JSON.stringify(e));
    }
  });
  test('each stream event decides the job\'s next state', () => {
    assert.deepEqual(scan.jobEventStep({ event: 'farm.complete', data: {} }), { kind: 'complete' });
    // The relay's refusal for a job the scanning service has no record of (rules.mjs refusalFrame).
    const refused404 = { event: 'farm.error', data: { type: 'error', error: 'farm_job_events_rejected', message: 'The scanning service has no record of this scan.' } };
    assert.deepEqual(scan.jobEventStep(refused404), { kind: 'error', text: scan.SCAN_FORGOTTEN_TEXT });
    assert.deepEqual(scan.jobEventStep({ event: 'farm.error', data: { error: 'job_not_found' } }), { kind: 'error', text: scan.SCAN_FORGOTTEN_TEXT });
    assert.deepEqual(scan.jobEventStep({ event: 'farm.error', data: { status: 404 } }), { kind: 'error', text: scan.SCAN_FORGOTTEN_TEXT });
    // Any other failure: fixed words, never the service's own.
    const other = scan.jobEventStep({ event: 'farm.error', data: { error: 'farm_job_events_rejected', message: 'Traceback at /srv/alphageo/worker.py' } });
    assert.deepEqual(other, { kind: 'error', text: scan.SCAN_FAILED_TEXT });
    assert.deepEqual(scan.jobEventStep({ event: 'farm.progress', data: { pct: 0.4, stage: 'composing' } }), { kind: 'progress', pct: 40, stage: 'composing' });
    assert.deepEqual(scan.jobEventStep({ event: 'farm.progress', data: { progress: 250 } }), { kind: 'progress', pct: 100, stage: 'progress' });
    assert.deepEqual(scan.jobEventStep({ event: 'farm.progress', data: null }), { kind: 'progress', pct: undefined, stage: 'progress' });
  });
  test('the words carry nothing internal', () => {
    for (const k of ['SCAN_NOT_STARTED_TEXT', 'SCAN_UNKNOWN_TEXT', 'SCAN_FORGOTTEN_TEXT', 'SCAN_NOT_CONNECTED_TEXT', 'SCAN_FAILED_TEXT', 'SCAN_NO_RESULT_TEXT', 'SCAN_READY_TEXT', 'SCAN_TIMED_OUT_TEXT']) {
      assert.equal(typeof scan[k], 'string', k);
      assert.doesNotMatch(scan[k], /AlphaGeo|gateway|AOI|backend|twin/i, k);
    }
  });
  test('the drive loop uses the rule, and never shows the service\'s own error words', () => {
    const src = read('lib/scan-jobs.ts');
    assert.match(src, /const final = streamFailureFinal\(err\);\s*\n\s*if \(final\) \{ patchJob\(localId, \{ status: 'error', message: final \}\); settle\(\); return; \}/);
    assert.match(src, /const step = jobEventStep\(ev\);/);
    // The service's message is only read to recognise "no record"; it is never shown.
    assert.equal(src.split('d.message').length - 1, (src.match(/NO_RECORD\.test\(String\(d\.message/g) ?? []).length);
    assert.doesNotMatch(src, /'Backend error\.'|'HD twin ready\.'|message: '/);
    const map = read('pages/farm/studio/StudioMap.tsx');
    assert.doesNotMatch(map, /catch \{ setScanMsg\("The build didn't start/);
  });
});

describe('the project last open in the customer portal', () => {
  const T1 = '11111111-1111-4111-8111-111111111111';
  const T2 = '22222222-2222-4222-8222-222222222222';
  const U1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const U2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  test('one key per customer and person, never the old shared one', () => {
    const keys = [activeProjectKey(T1, U1), activeProjectKey(T2, U1), activeProjectKey(T1, U2)];
    assert.equal(new Set(keys).size, 3);
    for (const k of keys) { assert.ok(k.includes(':')); assert.notEqual(k, LEGACY_ACTIVE_KEY); }
    assert.ok(activeProjectKey(T1, U1).endsWith(`${T1}:${U1}`));
  });
  test('nobody known, or odd ids: no key at all', () => {
    for (const [t, u] of [[null, U1], [T1, null], [undefined, undefined], ['', U1], [T1, 'a:b'], ['../x', U1], [42, U1], ['x'.repeat(101), U1]]) {
      assert.equal(activeProjectKey(t, u), null, JSON.stringify([t, u]));
    }
  });
  test('signing out removes it, with the old shared key', () => {
    const m = new Map([[activeProjectKey(T1, U1), 'p1'], [activeProjectKey(T2, U2), 'p2'], [LEGACY_ACTIVE_KEY, 'p0'], ['rwr.surface-mode', 'dark']]);
    const store = {
      get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,
      getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k),
    };
    assert.equal(clearStudioStorage(store), 3);
    assert.deepEqual([...m.keys()], ['rwr.surface-mode']);
  });
  test('the screens read and write only through the scoped key', () => {
    const src = read('lib/customer-scenes.ts');
    assert.doesNotMatch(src, /localStorage\.(get|set)Item\(ACTIVE_KEY/);
    assert.match(src, /window\.localStorage\.removeItem\(LEGACY_ACTIVE_KEY\)/);
  });
});

describe('map layers on the customer page', () => {
  test('sales, operations and staff may change them', () => {
    for (const roles of [['sales:manage'], ['ops:manage'], ['customer:view', 'sales:manage'], STAFF]) {
      assert.equal(mayChangeLayers(roles, false), true, roles.join());
    }
  });
  test('a customer-portal person or a farm role may not; nor anyone limited to one supplier', () => {
    for (const roles of [['customer:view'], ['farm:view'], MANAGER, ['account:owner'], []]) assert.equal(mayChangeLayers(roles, false), false, roles.join());
    assert.equal(mayChangeLayers(['ops:manage'], true), false);
    assert.equal(mayChangeLayers(STAFF, true), true);
  });
  test('the same roles as the server', async () => {
    // The server file loads the database pool; nothing here connects to it.
    Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
    const { INHERITED_ACCESS } = await import('../../api/v1/iam/teams.mjs');
    const { LAYER_WRITERS } = await pure('components/gis/GisLayersCard.tsx');
    assert.deepEqual([...LAYER_WRITERS].sort(), [...INHERITED_ACCESS.gisWrite.roles].sort());
    assert.deepEqual(INHERITED_ACCESS.gisWrite.perms, []);
    assert.ok(!INHERITED_ACCESS.gisWrite.limitedOk);
  });
  test('a change to a layer is confirmed in words, and a failed one says so', () => {
    const { layerChangeText } = scanless;
    assert.match(layerChangeText('delete', 'Pivots', true), /^Deleted .Pivots.\.$/);
    assert.match(layerChangeText('hide', 'Pivots', true), /hidden from the map/);
    assert.match(layerChangeText('show', 'Pivots', true), /shown on the map/);
    assert.match(layerChangeText('rename', 'New name', true), /Renamed to .New name./);
    assert.match(layerChangeText('recolor', 'Pivots', true), /color/);
    for (const c of ['show', 'hide', 'rename', 'recolor', 'delete']) {
      assert.match(layerChangeText(c, 'Pivots', false), /^Couldn't .*Reload the page/, c);
    }
  });
  test('a list that could not be loaded is not shown as empty', () => {
    const src = read('components/gis/GisLayersCard.tsx');
    assert.match(src, /\{layersQuery\.isError && \(\s*<p role="alert"[^>]*>Couldn't load your map layers\. Reload the page to try again\.<\/p>/);
    assert.match(src, /\{layersQuery\.isSuccess && layers\.length === 0 && \(/);
    assert.match(src, /\{layersQuery\.isSuccess && <Badge/);
    for (const m of ['toggleMut', 'renameMut', 'deleteMut']) {
      const at = src.indexOf(`const ${m} = useMutation(`);
      assert.ok(at > 0, m);
      assert.match(src.slice(at, src.indexOf('\n  });', at)), /onError: /, m);
    }
    assert.match(src, /: <p role="alert" className="[^"]*">\{notice\.text\}<\/p>/);
  });
  test('every control that changes a layer sits behind the rule, and delete asks in the page', () => {
    const src = read('components/gis/GisLayersCard.tsx');
    assert.doesNotMatch(src, /(^|[^\w.])confirm\(/);
    assert.match(src, /\{!mayChange \? \(/);
    for (const label of ["aria-label={layer.visible ? 'Hide layer' : 'Show layer'}", 'aria-label="Change color"', 'onClick={() => setEditing(true)}', 'onClick={() => setAsking(true)}']) {
      const at = src.indexOf(label);
      assert.ok(at > 0, label);
      assert.match(src.slice(Math.max(0, at - 1500), at), /mayChange \? \(|!mayChange \? \(|mayChange && \(/, label);
    }
  });
});

describe('the screens that use the new registry fields', () => {
  test('the suppliers and import pages are for people who see every supplier', () => {
    for (const f of ['supplier-admin', 'supplier-import']) {
      assert.match(read(`features/${f}/index.tsx`), /roles: \['farm:onboard'\], wholeAccount: true/, f);
    }
  });
  test('the farm details panel is for managers and owners', () => {
    assert.match(read('features/farm-settings/index.tsx'), /capability: 'farm-setup', reading: true, roles: \['farm:onboard'\]/);
  });
  test('the portfolio links to the suppliers page only for those it is shown to', () => {
    const src = read('pages/farm/PortfolioDashboard.tsx');
    assert.match(src, /const manageSuppliers = !!supplierPage && maySee\(supplierPage\);/);
    assert.match(src, /manageSuppliers \? \(\s*<a href="\/operations\.html\?view=supplier-admin"/);
  });
  test('useMaySee hands the person\'s supplier limit to the rule', () => {
    const src = read('features/registry.tsx');
    // Until the account is known, a supplier-limited person counts as limited.
    assert.match(src, /const limited = useAuthStore\(\(s\) => !!s\.user\?\.supplier_id && \(!tenantId \|\| s\.user\.tenant_id === tenantId\)\);/);
    assert.match(src, /maySeeFor\(x, \{\s*roles, limited,/);
  });
  test('useCapability says when the list could not be loaded', () => {
    assert.match(read('lib/catalogue.ts'), /failed: q\.isError/);
  });
});

describe('plain words', () => {
  test('the studio map says no internal names', () => {
    const src = read('pages/farm/studio/StudioMap.tsx');
    assert.doesNotMatch(src, /Connect the AlphaGeo gateway|No AOI on this property/);
  });
  test('the zone editor says the water settings are saved for later and not checked', () => {
    const src = read('components/farm/ZoneIntentEditor.tsx');
    assert.doesNotMatch(src, />Monitoring intent</);
    assert.doesNotMatch(src, /Standing water flags/);
    assert.match(src, /The water settings and vegetation priority are saved for later: nothing checks them yet\./);
    // Sensitivity is only the starting level: a zone rule set on the farm page wins (change-alerts.mjs).
    assert.match(src, /Alert sensitivity is the starting setting/);
    assert.match(src, /that rule is used instead/);
    assert.match(src, /\{ZONE_INTENT_NOTE\}/);
  });
});
