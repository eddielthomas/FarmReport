// The routes behind the field, ops, sales and dashboard roles answer to the spelling the
// page gate uses (tests/unit/role-spelling.test.mjs), and refuse the other spelling.
// field.technician is the field role; field:technician opens nothing and is refused here.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import * as H from './harness.mjs';

const { start, stop, login, raw } = H;

const SLUG = 'demo-buyer';
let sign;
const callers = {};
// A caller with exactly these roles. Each is its own person: permissions are cached per person.
async function as(name, roles) {
  const me = await login(name, SLUG);
  const token = sign({ sub: me.id, email: `${name}@${SLUG}.demo`, tenant_id: me.tenant, roles, tenant_slug: SLUG });
  return { ...me, roles, get: (path) => raw('GET', path, { token, pass: me.pass }) };
}

before(async () => {
  await start();
  ({ sign } = await import('../../api/v1/middleware/auth.mjs'));
  callers.field = await login('field', SLUG);                       // dev-login's field bundle
  callers.fieldDot = await as('fielddot', ['field.technician']);
  callers.fieldColon = await as('fieldcolon', ['field:technician']);
  callers.ops = await as('opsonly', ['ops:manage']);
  callers.sales = await as('salesonly', ['sales:manage']);
  callers.dashboard = await as('dashonly', ['dashboard:view']);
  callers.opsDot = await as('opsdot', ['ops.manage']);
  callers.salesDot = await as('salesdot', ['sales.manage']);
});
after(stop);

const passes = async (who, path) => {
  const r = await who.get(path);
  assert.ok(![401, 403].includes(r.status), `${path}: ${r.status} ${r.text.slice(0, 200)}`);
};
const refused = async (who, path) => {
  const r = await who.get(path);
  assert.equal(r.status, 403, `${path}: ${r.text.slice(0, 200)}`);
};

describe('field', () => {
  test('dev-login\'s field bundle spells it field.technician', async () => {
    const { rows: [u] } = await H.db.query('SELECT roles FROM iam.user_profile WHERE id = $1', [callers.field.id]);
    assert.ok(u.roles.includes('field.technician') && !u.roles.includes('field:technician'), JSON.stringify(u.roles));
    await passes(callers.field, '/field/jobs');
  });
  for (const path of ['/field/jobs', '/field/time/active']) {
    test(`field.technician reaches ${path}`, () => passes(callers.fieldDot, path));
    test(`field:technician is refused ${path}`, () => refused(callers.fieldColon, path));
  }
  test('field.technician is not let into ops or sales, nor the managers\' map of technicians', async () => {
    await refused(callers.fieldDot, '/field/technicians/positions');
    await refused(callers.fieldDot, '/ops/cases');
    await refused(callers.fieldDot, '/sales/leads');
  });
});

describe('ops', () => {
  for (const path of ['/ops/cases', '/field/jobs', '/field/technicians/positions', '/analytics/stats']) {
    test(`ops:manage reaches ${path}`, () => passes(callers.ops, path));
  }
  test('ops.manage is refused', async () => {
    for (const path of ['/ops/cases', '/field/jobs', '/analytics/stats']) await refused(callers.opsDot, path);
  });
});

describe('sales', () => {
  for (const path of ['/sales/leads', '/analytics/stats']) {
    test(`sales:manage reaches ${path}`, () => passes(callers.sales, path));
  }
  test('sales:manage is not let into ops', () => refused(callers.sales, '/ops/cases'));
  test('sales.manage is refused', async () => {
    for (const path of ['/sales/leads', '/analytics/stats']) await refused(callers.salesDot, path);
  });
});

describe('dashboard', () => {
  // dashboard:view alone opens no page; the API lets it read the map figures and nothing
  // that belongs to field, ops or sales.
  test('dashboard:view is refused field, ops and sales', async () => {
    for (const path of ['/field/jobs', '/ops/cases', '/sales/leads']) await refused(callers.dashboard, path);
  });
});
