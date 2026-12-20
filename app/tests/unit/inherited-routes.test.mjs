// Who may use the older RWR parts: reports engine, map layers, team rosters, the people
// directory, and the live chat and field rooms (docs/core/inherited-routes.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
// The handler files load the database pool; nothing here connects to it.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const { inheritedRefusal, INHERITED_ACCESS: A, isId } = await import('../../api/v1/iam/teams.mjs');
const { socketOrigins, originAllowed, tenantRooms, userRoom, tenantLive } = await import('../../api/v1/chat/socket.mjs');
const { checkTenantUpdate } = await import('../../api/v1/tenants.mjs');
const { resolveRange } = await import('../../api/v1/reports/index.mjs');

const S = '11111111-1111-4111-8111-111111111111';
const T = '22222222-2222-4222-8222-222222222222';
const who = (roles, perms = []) => ({ roles, permissions: new Set(perms) });

// The three roles real customers have (iam/team.mjs) and the older bundles (auth.mjs).
const owner = who(['account:owner', 'farm:view', 'farm.portfolio.view', 'farm:onboard', 'alert:manage', 'report:generate']);
const manager = who(['farm:view', 'farm.portfolio.view', 'farm:onboard', 'alert:manage', 'report:generate']);
const viewer = who(['farm:view', 'farm.portfolio.view']);
const ops = who(['ops:manage', 'dashboard:view', 'farm:view']);
const analyst = who(['analytics:view', 'dashboard:view']);
const sales = who(['sales:manage']);
const customer = who(['customer:view', 'farm:view'], ['crm.chat.read']);
const staff = who(['platform:admin']);

test('the reports engine: analytics, sales, operations and staff only', () => {
  for (const u of [analyst, sales, ops, staff]) assert.equal(inheritedRefusal(u, null, A.reports), null);
  for (const u of [owner, manager, viewer, customer]) assert.equal(inheritedRefusal(u, null, A.reports), 'not_allowed');
});

test('map layers: customer portal reads, sales, operations and staff also change', () => {
  for (const u of [customer, sales, ops, staff]) assert.equal(inheritedRefusal(u, null, A.gis), null);
  for (const u of [owner, manager, viewer, analyst]) assert.equal(inheritedRefusal(u, null, A.gis), 'not_allowed');
  // The read-only portal role never uploads, renames or deletes.
  for (const u of [sales, ops, staff]) assert.equal(inheritedRefusal(u, null, A.gisWrite), null);
  for (const u of [customer, owner, manager, viewer, analyst]) assert.equal(inheritedRefusal(u, null, A.gisWrite), 'not_allowed');
});

test('team rosters: operations and staff only', () => {
  for (const u of [ops, staff]) assert.equal(inheritedRefusal(u, null, A.rosters), null);
  for (const u of [owner, manager, viewer, sales, analyst, customer]) assert.equal(inheritedRefusal(u, null, A.rosters), 'not_allowed');
});

test('the people directory: those who assign work, not viewers', () => {
  for (const u of [owner, manager, ops, sales, staff]) assert.equal(inheritedRefusal(u, null, A.directory), null);
  for (const u of [viewer, analyst, customer]) assert.equal(inheritedRefusal(u, null, A.directory), 'not_allowed');
  // A limited manager keeps it: the list itself leaves out other suppliers' people.
  assert.equal(inheritedRefusal(manager, S, A.directory), null);
  assert.equal(inheritedRefusal(viewer, S, A.directory), 'not_allowed');
});

test('someone limited to one supplier is refused what reads the whole account', () => {
  for (const rule of [A.reports, A.gis, A.gisWrite, A.rosters, A.chat, A.chatBus, A.field]) {
    assert.equal(inheritedRefusal(ops, S, rule), 'whole_account_only');
  }
  // Staff are never limited.
  assert.equal(inheritedRefusal(staff, S, A.reports), null);
});

test('permissions from database roles count as well as the older role names', () => {
  assert.equal(inheritedRefusal(who([], ['crm.chat.write']), null, A.chat), null);
  assert.equal(inheritedRefusal(who([], ['field.job.read']), null, A.field), null);
  assert.equal(inheritedRefusal(who([], ['platform.admin.all']), null, A.rosters), null);
  // A chat permission is not a field one: field rooms carry technicians' positions.
  assert.equal(inheritedRefusal(who([], ['crm.chat.read']), null, A.field), 'not_allowed');
});

test('nothing to go on is a refusal', () => {
  assert.equal(inheritedRefusal(null, null, A.reports), 'not_allowed');
  assert.equal(inheritedRefusal({}, null, A.reports), 'not_allowed');
  assert.equal(inheritedRefusal({ roles: 'platform:admin' }, null, A.reports), 'not_allowed');
  assert.equal(inheritedRefusal(staff, null, undefined), 'not_allowed');
});

test('live rooms: each person joins only the tenant-wide rooms their roles use', () => {
  assert.deepEqual(tenantRooms(viewer, null, T), []);
  assert.deepEqual(tenantRooms(owner, null, T), []);
  // The tenant-wide chat room carries every new conversation's subject: chat admins only.
  assert.deepEqual(tenantRooms(customer, null, T), []);
  assert.deepEqual(tenantRooms(ops, null, T), [`field:tenant:${T}`]);
  assert.deepEqual(tenantRooms(sales, null, T), [`field:tenant:${T}`]);
  assert.deepEqual(tenantRooms(who([], ['crm.chat.admin']), null, T), [`chat:tenant:${T}`]);
  assert.deepEqual(tenantRooms(staff, null, T), [`chat:tenant:${T}`, `field:tenant:${T}`]);
  assert.deepEqual(tenantRooms(sales, S, T), []);
  // Joining one conversation (membership still checked) stays open to chat readers.
  assert.equal(inheritedRefusal(customer, null, A.chat), null);
  assert.equal(userRoom(S), `chat:user:${S}`);
});

test('a connection stays only while its account is active or on trial', () => {
  assert.equal(tenantLive('active'), true);
  assert.equal(tenantLive('trial'), true);
  for (const s of ['suspended', 'read_only', 'provisioning', undefined]) assert.equal(tenantLive(s), false);
});

test('ids: only the real shape passes, not 36 dashes', () => {
  assert.equal(isId(S), true);
  assert.equal(isId('-'.repeat(36)), false);
  assert.equal(isId('0'.repeat(36)), false);
  assert.equal(isId(undefined), false);
});

test('changing a customer by PUT: checked, and never suspending', () => {
  assert.deepEqual(checkTenantUpdate({ display_name: ' Acme ', plan: 'pro' }), { fields: { display_name: 'Acme', plan: 'pro' } });
  assert.deepEqual(checkTenantUpdate({ status: 'trial' }), { fields: { status: 'trial' } });
  assert.equal(checkTenantUpdate({ status: 'suspended', reason: 'late' }).error, 'use_customers_suspend');
  assert.equal(checkTenantUpdate({ status: 'banana' }).error, 'invalid_status');
  assert.equal(checkTenantUpdate({ status: { x: 1 } }).error, 'invalid_status');
  assert.equal(checkTenantUpdate({ display_name: 'x'.repeat(201) }).error, 'invalid_display_name');
  assert.equal(checkTenantUpdate({ display_name: 5 }).error, 'invalid_display_name');
  assert.equal(checkTenantUpdate({ plan: 'Robert); DROP' }).error, 'invalid_plan');
  assert.equal(checkTenantUpdate({}).error, 'no_fields_to_update');
  assert.equal(checkTenantUpdate([]).error, 'invalid_body');
});

test('outside development a browser may connect only from our own pages', () => {
  const prod = socketOrigins({ NODE_ENV: 'production', CORS_ORIGIN: 'https://app.example.com/, *', APP_ORIGIN: 'https://app.example.com' });
  assert.deepEqual(prod, ['https://app.example.com']);
  assert.ok(!prod.includes('http://localhost:5275'));
  assert.deepEqual(socketOrigins({ NODE_ENV: 'production' }), []);
  assert.equal(originAllowed('https://app.example.com', prod), true);
  assert.equal(originAllowed('https://evil.example', prod), false);
  assert.equal(originAllowed('null', prod), false);
  assert.equal(originAllowed(undefined, prod), true, 'not a browser: sign-in alone decides');
  const dev = socketOrigins({ NODE_ENV: 'development' });
  assert.ok(dev.includes('http://localhost:5275'));
  assert.equal(originAllowed('http://anything:1', dev, true), true);
  // An unset environment is not development.
  assert.ok(!socketOrigins({}).includes('http://localhost:5275'));
});

test('report dates: defaults, and nonsense is refused', () => {
  const r = resolveRange({});
  assert.ok(r && new Date(r.to) - new Date(r.from) === 90 * 24 * 3600 * 1000);
  assert.deepEqual(resolveRange({ from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' }),
    { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' });
  assert.equal(resolveRange({ from: 'yesterday' }), null);
  assert.equal(resolveRange({ to: 12 }), null);
  assert.equal(resolveRange({ from: '2026-03-01', to: '2026-02-01' }), null);
  assert.equal(resolveRange({ from: 'x'.repeat(41) }), null);
});
