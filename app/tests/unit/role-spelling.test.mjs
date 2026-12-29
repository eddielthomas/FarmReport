// The page gate and the API spell every role the same way.
//
// The page gate is public/role-gate.js with the generated role pack (public/role-gate-pack.js,
// from packages/config/verticals/farm.yaml), or its own built-in map when the pack is missing.
// The API is the role shim in api/v1/middleware/policy.mjs: what the roles on a sign-in grant
// before the database adds anything. The field role is field.technician on both sides; a
// spelling one side does not know opens nothing on the other. Covers the field, ops, sales and
// dashboard roles. The routes themselves: tests/integration/role-spelling.test.mjs.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// Nothing listens on port 1: the database half of the permission lookup fails at once.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '1', PGUSER: 'x', PGDATABASE: 'x' });
const { legacyGrants, hydratePermissions } = await import('../../api/v1/middleware/policy.mjs');

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = join(APP, '..');
const read = (...p) => readFileSync(join(...p), 'utf8');
const GATE = read(APP, 'public', 'role-gate.js');
const PACK = read(APP, 'public', 'role-gate-pack.js');
const SURFACES = ['tenants.html', 'staff.html', 'sales.html', 'pm.html', 'analytics.html', 'operations.html',
  'customer.html', 'vendor.html', 'field.html', 'dashboard.html'];

// Runs the real gate script. → where it sends someone with these roles who opens `surface`,
// or null when it lets them stay. `pack: false` is the gate without the generated pack.
function gate(roles, surface, { pack = true, signedIn = true } = {}) {
  let sent = null;
  const window = {
    localStorage: { getItem: () => (signedIn ? JSON.stringify({ state: { user: { id: 'u', roles } } }) : null) },
    location: { search: '', replace: (to) => { sent = to; } },
  };
  const ctx = vm.createContext({ window, document: { currentScript: { getAttribute: () => surface } } });
  if (pack) vm.runInContext(PACK, ctx);
  vm.runInContext(GATE, ctx);
  return sent;
}
// The pages the gate lets these roles open, and the page it sends them to from any other.
function pages(roles, opts) {
  const open = SURFACES.filter((s) => gate(roles, s, opts) === null);
  const shut = SURFACES.find((s) => !open.includes(s));
  return { open, start: shut ? gate(roles, shut, opts) : null };
}
const grants = (roles) => legacyGrants(roles).perms;
const BOTH = [['with the role pack', { pack: true }], ['with its built-in map', { pack: false }]];

describe('the gate script really runs here', () => {
  test('not signed in: sent to sign in', () => {
    assert.equal(gate([], 'field.html', { signedIn: false }), '/login.html?next=%2Ffield.html');
  });
  test('the role pack is in use when present', () => {
    assert.equal(gate(['farm:view'], 'tenants.html'), '/operations.html');
    assert.equal(gate(['farm:view'], 'tenants.html', { pack: false }), '/login.html');
  });
});

for (const [label, opts] of BOTH) {
  describe(`page gate ${label} and the API agree`, () => {
    test('field: field.technician opens the field app, and the API grants the field work', () => {
      assert.deepEqual(pages(['field.technician'], opts), { open: ['field.html'], start: '/field.html' });
      const p = grants(['field.technician']);
      for (const k of ['field.job.read', 'field.location.write', 'field.checkin', 'field.upload.write', 'field.task.complete']) {
        assert.ok(p.has(k), k);
      }
    });
    test('field: field:technician opens nothing, and the API grants nothing', () => {
      assert.deepEqual(pages(['field:technician'], opts), { open: [], start: '/login.html' });
      assert.equal(grants(['field:technician']).size, 0);
    });
    test('ops: ops:manage opens the operations pages, and the API grants what they call', () => {
      // With the pack, internal operations staff (no farm access) start on the staff dashboard
      // (owner, 2026-12-29; tests/unit/sign-in-landing.test.mjs). The built-in map is unchanged.
      assert.deepEqual(pages(['ops:manage'], opts),
        { open: ['pm.html', 'analytics.html', 'operations.html', 'dashboard.html'], start: opts.pack ? '/dashboard.html' : '/operations.html' });
      const p = grants(['ops:manage']);
      // cases (the /ops/ gate), the map and analytics, and the field dispatch panel.
      for (const k of ['cases.read', 'crm.dashboard.view', 'field.job.read', 'field.location.read.tenant']) assert.ok(p.has(k), k);
    });
    test('sales: sales:manage opens sales and analytics, and the API grants what they call', () => {
      assert.deepEqual(pages(['sales:manage'], opts), { open: ['sales.html', 'analytics.html'], start: '/sales.html' });
      const p = grants(['sales:manage']);
      for (const k of ['crm.lead.read', 'crm.opportunity.read', 'crm.analytics.view']) assert.ok(p.has(k), k);
    });
    test('dashboard: dashboard:view alone opens no page, and is not sent round in a loop', () => {
      const { open, start } = pages(['dashboard:view'], opts);
      assert.deepEqual(open, []);
      assert.equal(start, '/login.html');
      // Opening the old map itself sends them to sign in, not back to the map.
      assert.equal(gate(['dashboard:view'], 'dashboard.html', opts), '/login.html');
      assert.deepEqual([...grants(['dashboard:view'])], ['crm.dashboard.view']);
    });
    test('the other spelling of each of these opens nothing and grants nothing', () => {
      for (const r of ['field:technician', 'ops.manage', 'sales.manage', 'dashboard.view']) {
        assert.deepEqual(pages([r], opts).open, [], r);
        assert.equal(grants([r]).size, 0, r);
      }
    });
    test('each role still opens what it did when it carries others', () => {
      // The field role wins over ops, as before; a buyer (dashboard:view among others) starts
      // on the farm console.
      assert.equal(pages(['ops:manage', 'field.technician'], opts).start, '/field.html');
      if (opts.pack) assert.equal(pages(['farm:view', 'farm.portfolio.view', 'dashboard:view'], opts).start, '/operations.html');
    });
  });
}

describe('no role name is known to one side under a spelling the other does not know', () => {
  // Every role the pack routes on and every role the API knows, each also tried with its
  // separator swapped (field.technician ↔ field:technician).
  const pack = vm.createContext({ window: {} });
  vm.runInContext(PACK, pack);
  const routed = pack.window.__RWR_ROLE_PACK.primarySurfaceByRole.map(([k]) => k)
    .concat(pack.window.__RWR_ROLE_PACK.roleSurfaceAllowList.map(([k]) => k));
  const known = ['platform:admin', 'sales:manage', 'ops:manage', 'analytics:view', 'dashboard:view',
    'customer:view', 'vendor:view', 'field.technician'];
  const names = [...new Set([...routed, ...known])].filter((k) => !k.includes('*'));
  const swap = (k) => (k.includes(':') ? k.replace(':', '.') : k.replace('.', ':'));
  for (const name of names) {
    const other = swap(name);
    if (other === name) continue;
    test(other, () => {
      const onPage = pages([other]).open.length > 0 || pages([other], { pack: false }).open.length > 0;
      const byApi = grants([other]).size > 0;
      assert.equal(onPage, byApi, `${other}: page ${onPage}, API ${byApi}`);
      assert.equal(byApi, false, `${other} is not a role anybody is given`);
    });
  }
  test('the API knows each role listed above', () => {
    for (const k of known) assert.ok(grants([k]).size > 0, k);
  });
});

describe('the colon spelling is written nowhere that decides access', () => {
  const files = [
    [APP, 'public', 'role-gate.js'], [APP, 'public', 'role-gate-pack.js'],
    [APP, 'src', 'crm', 'lib', 'auth-store.ts'], [APP, 'src', 'crm', 'lib', 'solution-pack.generated.ts'],
    [ROOT, 'packages', 'config', 'verticals', 'farm.yaml'], [ROOT, 'packages', 'config', 'verticals', 'rwr.yaml'],
    [APP, 'api', 'v1', 'middleware', 'policy.mjs'], [APP, 'api', 'v1', 'auth.mjs'],
  ];
  for (const f of files) {
    test(f.slice(-2).join('/'), () => {
      // Comments may name it; code and data may not.
      const code = read(...f).split('\n').filter((l) => !/^\s*(\/\/|#|\*|\/\*)/.test(l)).join('\n');
      assert.doesNotMatch(code, /field:technician/);
    });
  }
});

describe('the API grants the same through the full permission lookup', () => {
  test('field.technician yes, field:technician no (database out of reach, roles only)', async () => {
    const quiet = console.error; console.error = () => {};
    try {
      const dot = { user: { sub: randomUUID(), tenant_id: randomUUID(), roles: ['field.technician'] } };
      const colon = { user: { sub: randomUUID(), tenant_id: randomUUID(), roles: ['field:technician'] } };
      await hydratePermissions(dot);
      await hydratePermissions(colon);
      assert.ok(dot.user.permissions.has('field.job.read'));
      assert.equal(colon.user.permissions.size, 0);
    } finally { console.error = quiet; }
  });
});
