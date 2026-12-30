// Where people land after sign-in (owner, 2026-12-29). Report.Farm's internal operations staff
// (ops:manage, no customer farm access) land on the staff dashboard; customer admins and anyone
// else with farm access land on the farm console. Nothing new is granted: the pages each role
// may open are what they were. The start page is always one of those pages, so nobody is sent
// round in a loop. The staff dashboard does not ask for what operations staff may not read.
//
// Both halves of the rule are checked: the page gate (public/role-gate.js with the generated
// pack, run for real) and auth-store.ts (bundled with esbuild, as the sign-in page uses it).
import test, { describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => readFileSync(join(APP, ...p), 'utf8');
const GATE = read('public', 'role-gate.js');
const PACK = read('public', 'role-gate-pack.js');
const DASH = read('dashboard.html');
const SURFACES = ['tenants.html', 'staff.html', 'sales.html', 'pm.html', 'analytics.html', 'operations.html',
  'customer.html', 'vendor.html', 'field.html', 'dashboard.html'];

function gate(roles, surface, { pack = true } = {}) {
  let sent = null;
  const window = {
    localStorage: { getItem: () => JSON.stringify({ state: { user: { id: 'u', roles } } }) },
    location: { search: '', replace: (to) => { sent = to; } },
  };
  const ctx = vm.createContext({ window, document: { currentScript: { getAttribute: () => surface } } });
  if (pack) vm.runInContext(PACK, ctx);
  vm.runInContext(GATE, ctx);
  return sent;
}
function pages(roles, opts) {
  const open = SURFACES.filter((s) => gate(roles, s, opts) === null);
  const shut = SURFACES.find((s) => !open.includes(s));
  return { open, start: shut ? gate(roles, shut, opts) : null };
}

// The role bundles people really carry: the seeded demo accounts (100, 300) and the bundles
// dev-login and invitations give (api/v1/auth.mjs DEMO_ROLE_BUNDLES, iam/team.mjs).
const PEOPLE = {
  'ops@acme-water.demo (internal operations, seeded)': [['ops:manage', 'dashboard:view'], '/dashboard.html'],
  'internal operations with sales': [['ops:manage', 'sales:manage', 'dashboard:view'], '/dashboard.html'],
  'customer owner': [['account:owner', 'farm:view', 'farm.portfolio.view', 'farm:onboard', 'alert:manage', 'report:generate'], '/operations.html'],
  'customer manager': [['farm:view', 'farm.portfolio.view', 'farm:onboard', 'alert:manage', 'report:generate'], '/operations.html'],
  'customer viewer': [['farm:view', 'farm.portfolio.view'], '/operations.html'],
  "a customer's own farm operations (ops@demo-buyer.demo)": [['ops:manage', 'dashboard:view', 'farm:view', 'farm:onboard', 'alert:manage'], '/operations.html'],
  'buyer': [['dashboard:view', 'farm:view', 'report:generate'], '/operations.html'],
  'grower': [['customer:view', 'farm:view'], '/operations.html'],
  'platform admin': [['platform:admin', 'sales:manage', 'ops:manage', 'analytics:view', 'dashboard:view'], '/tenants.html'],
  'sales': [['sales:manage', 'dashboard:view'], '/sales.html'],
  'sales with farm access': [['sales:manage', 'farm:view', 'farm.portfolio.view'], '/sales.html'],
  'field': [['field.technician', 'farm:view'], '/field.html'],
  'vendor': [['vendor:view', 'farm:view'], '/vendor.html'],
  'analyst': [['analytics:view', 'dashboard:view'], '/analytics.html'],
  'dashboard:view alone': [['dashboard:view'], '/login.html'],
};

// What each role bundle could open before this change (the allow list is unchanged).
const OPEN_BEFORE = {
  'ops:manage': ['pm.html', 'analytics.html', 'operations.html', 'dashboard.html'],
  'farm:view': ['operations.html'],
  'sales:manage': ['sales.html', 'analytics.html'],
};

let store;
before(async () => {
  const require = createRequire(join(APP, 'package.json'));
  const esbuild = require('esbuild');
  const r = await esbuild.build({
    stdin: { contents: "export { primarySurfaceForRoles, allowedSurfacesForRoles } from './src/crm/lib/auth-store.ts';", resolveDir: APP, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    define: { 'import.meta.env': '{"DEV":false,"PROD":true,"MODE":"test"}' },
  });
  store = await import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);
});

describe('where each person lands', () => {
  for (const [who, [roles, start]] of Object.entries(PEOPLE)) {
    test(who, () => {
      const p = pages(roles);
      // A platform admin may open every page, so the gate never sends them anywhere.
      assert.equal(p.start, start === '/tenants.html' ? null : start, 'the page gate');
      assert.equal(`/${store.primarySurfaceForRoles(roles)}`, start, 'auth-store (the sign-in page)');
      if (start !== '/login.html') assert.ok(p.open.includes(start.slice(1)), 'the start page is one they may open');
    });
  }
});

describe('nothing new is granted', () => {
  test('the pages each role opens are as before', () => {
    for (const [role, open] of Object.entries(OPEN_BEFORE)) {
      assert.deepEqual(pages([role]).open.slice().sort(), open.slice().sort(), role);
      assert.deepEqual([...store.allowedSurfacesForRoles([role])].filter((s) => s !== 'login.html').sort(), open.slice().sort(), role);
    }
  });
  test('the allow list in the pack is unchanged; only the order of start pages moved', () => {
    const ctx = vm.createContext({ window: {} });
    vm.runInContext(PACK, ctx);
    const p = ctx.window.__RWR_ROLE_PACK;
    const plain = (x) => JSON.parse(JSON.stringify(x));   // made in the script's own realm
    assert.deepEqual(plain(p.roleSurfaceAllowList.map(([k, v]) => [k, v.length])), [
      ['*admin', 11], ['vendor:*', 1], ['field.technician', 1], ['ops:manage', 4], ['sales:manage', 2],
      ['farm.portfolio.view', 1], ['farm:view', 1], ['analytics:view', 1], ['customer:view', 1]]);
    assert.deepEqual(plain(p.primarySurfaceByRole.map(([k]) => k)), ['platform:admin', 'vendor:*', 'field.technician',
      'farm.portfolio.view', 'farm:view', 'ops:manage', 'sales:manage', 'analytics:view', 'customer:view']);
    assert.deepEqual(plain(Object.fromEntries(p.primarySurfaceByRole)), {
      'platform:admin': 'tenants.html', 'vendor:*': 'vendor.html', 'field.technician': 'field.html',
      'farm.portfolio.view': 'operations.html', 'farm:view': 'operations.html', 'ops:manage': 'dashboard.html',
      'sales:manage': 'sales.html', 'analytics:view': 'analytics.html', 'customer:view': 'customer.html' });
  });
});

describe('no loops for any mix of roles', () => {
  const ROLES = ['platform:admin', 'vendor:view', 'field.technician', 'ops:manage', 'sales:manage', 'farm.portfolio.view',
    'farm:view', 'analytics:view', 'customer:view', 'dashboard:view', 'account:owner'];
  test('every one of the 2048 mixes starts on a page it may open, or on sign-in', () => {
    for (let mask = 0; mask < 1 << ROLES.length; mask++) {
      const roles = ROLES.filter((_, i) => mask & (1 << i));
      const start = store.primarySurfaceForRoles(roles);
      if (start === 'login.html') continue;
      assert.ok(store.allowedSurfacesForRoles(roles).has(start), `${roles.join(',')} -> ${start}`);
    }
  });
  test('the page gate agrees on a sample of mixes', () => {
    for (let mask = 0; mask < 1 << ROLES.length; mask += 37) {
      const roles = ROLES.filter((_, i) => mask & (1 << i));
      const { open, start } = pages(roles);
      const own = store.primarySurfaceForRoles(roles);
      if (start !== null) assert.equal(start, `/${own}`, roles.join(','));
      if (own !== 'login.html') assert.ok(open.includes(own), roles.join(','));
    }
  });
});

describe('the staff dashboard asks only for what the person may read', () => {
  // The head script that defines rwrDashboardAccess, run as the page runs it.
  const from = DASH.indexOf('window.rwrSignedInRoles = function');
  const head = DASH.slice(from, DASH.indexOf('\n  };', DASH.indexOf('window.rwrDashboardAccess = function', from)) + 5);
  const access = (roles) => {
    const w = { localStorage: { getItem: () => JSON.stringify({ state: { user: { roles } } }) } };
    const ctx = vm.createContext({ window: w, localStorage: w.localStorage });
    vm.runInContext(head, ctx);
    return { ...ctx.window.rwrDashboardAccess(ctx.window.rwrSignedInRoles()) };
  };
  test('operations staff: no customer list, no organisation names', () => {
    assert.deepEqual(access(['ops:manage', 'dashboard:view']), { tenants: false, organizations: false });
  });
  test('platform admins: both; sales: organisation names only', () => {
    assert.deepEqual(access(['platform:admin']), { tenants: true, organizations: true });
    assert.deepEqual(access(['sales:manage']), { tenants: false, organizations: true });
  });

  // The tenant switcher block, run against a stand-in page: who asks for /tenants.
  const start = DASH.indexOf('(function setupTenantSwitcher(){');
  const switcher = DASH.slice(start, DASH.indexOf('})();', start) + 5);
  function runSwitcher(roles) {
    const asked = [];
    const el = (id) => ({ id, textContent: '', title: '', style: {}, classList: { contains: () => false, remove() {}, toggle() {} },
      innerHTML: '', removed: false, remove() { this.removed = true; }, querySelector: () => null, addEventListener() {}, appendChild() {} });
    const els = { tenantPill: el('tenantPill'), tenantMenu: el('tenantMenu'), tenantMenuItems: el('tenantMenuItems'), tenantPillName: el('tenantPillName') };
    const tenantsLink = el('link');
    const store = { 'rwr.auth': JSON.stringify({ state: { token: 't', user: { roles } } }), 'rwr.tenant': JSON.stringify({ state: { currentTenantName: 'Acme Water Services', currentTenantSlug: 'acme-water' } }) };
    const localStorage = { getItem: (k) => store[k] ?? null, setItem() {} };
    const window = { localStorage, addEventListener() {}, dispatchEvent() {} };
    const ctx = vm.createContext({
      window, localStorage, console, JSON,
      document: { getElementById: (id) => els[id] ?? null, querySelector: (s) => (s.includes('tenants.html') ? tenantsLink : null), createElement: () => el('x'), addEventListener() {} },
      fetch: async (url) => { asked.push(url); return { ok: false, json: async () => ({}) }; },
    });
    vm.runInContext(head, ctx);
    vm.runInContext(switcher, ctx);
    return { asked, els, tenantsLink };
  }
  test('operations staff: /tenants is not asked; the pill names their account and opens nothing', async () => {
    const { asked, els, tenantsLink } = runSwitcher(['ops:manage', 'dashboard:view']);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(asked, []);
    assert.equal(els.tenantPillName.textContent, 'Acme Water Services');
    assert.equal(els.tenantMenu.removed, true);
    assert.equal(tenantsLink.removed, true, 'no link to a page they cannot open');
  });
  test('platform admins still get the customer list', async () => {
    const { asked, els } = runSwitcher(['platform:admin']);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(asked, ['/api/v1/tenants']);
    assert.equal(els.tenantMenu.removed, false);
  });
  test('organisation names are not asked for without the right to read them', () => {
    const at = DASH.indexOf('async function resolveOrgs(projects) {');
    const body = DASH.slice(at, DASH.indexOf('/crm/organizations?limit=500', at));
    assert.match(body, /if \(!window\.rwrDashboardAccess\?\.\(window\.rwrSignedInRoles\?\.\(\) \?\? \[\]\)\.organizations\) return;/);
  });
  test('the projects panel on pm.html asks for organisations only for roles that may read them', () => {
    const src = read('src', 'crm', 'components', 'projects', 'ProjectsPanel.tsx');
    assert.match(src, /const readsOrgs = useHasAnyRole\('sales:manage'\);/);
    assert.match(src, /queryKey: \['crm-orgs'\], enabled: readsOrgs,/);
    assert.match(src, /\{readsOrgs && \(\s*<Button/);
  });
});
