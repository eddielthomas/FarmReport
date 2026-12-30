import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scopeOf, scopeChangeRefusal, supplierForNewFarm, supplierChangeRefusal, accountView, reportPlacement, personSees, labelPart, PART_NOTE,
} from '../../api/v1/farm/supplier-scope.mjs';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

test('scopeOf reads only a well-formed supplier id from the request', () => {
  assert.equal(scopeOf({ tenant: { id: 't', supplier_id: A } }), A);
  assert.equal(scopeOf({ tenant: { id: 't', supplier_id: A.toUpperCase() } }), A);
  assert.equal(scopeOf({ tenant: { id: 't' } }), null);
  assert.equal(scopeOf({ tenant: { id: 't', supplier_id: 'nonsense' } }), null);
  assert.equal(scopeOf({}), null);
});

test('who may change a scope', () => {
  const owner = { id: 'o', role: 'owner', scope: null };
  const manager = { id: 'm', role: 'manager', scope: null };
  const viewer = { id: 'v', role: 'viewer', scope: null };
  const limited = { id: 'l', role: 'manager', scope: A };
  const person = { id: 'p', role: 'viewer' };
  assert.equal(scopeChangeRefusal({ actor: owner, target: person, supplierId: A }), null);
  assert.equal(scopeChangeRefusal({ actor: manager, target: person, supplierId: A }), null);
  assert.equal(scopeChangeRefusal({ actor: manager, target: person, supplierId: null }), null);
  assert.equal(scopeChangeRefusal({ actor: viewer, target: person, supplierId: A }), 'owner_or_manager_required');
  // A limited person never changes anyone's scope, their own included, even to their own supplier.
  assert.equal(scopeChangeRefusal({ actor: limited, target: person, supplierId: A }), 'limited_people_cannot_change_scopes');
  assert.equal(scopeChangeRefusal({ actor: limited, target: { id: 'l', role: 'manager' }, supplierId: null }), 'limited_people_cannot_change_scopes');
  assert.equal(scopeChangeRefusal({ actor: manager, target: { id: 'm', role: 'manager' }, supplierId: A }), 'cannot_change_your_own_scope');
  assert.equal(scopeChangeRefusal({ actor: owner, target: { id: 'x', role: 'owner' }, supplierId: A }), 'owners_see_the_whole_account');
  assert.equal(scopeChangeRefusal({ actor: owner, target: { id: 'x', role: 'owner' }, supplierId: null }), null);
  assert.equal(scopeChangeRefusal({ actor: owner, target: { id: 'x', role: 'operator' }, supplierId: null }), 'not_yours_to_change');
  assert.equal(scopeChangeRefusal({ actor: { id: 's', role: 'operator', scope: null, operator: true }, target: person, supplierId: A }), null);
});

test('a limited person adds farms only to their supplier', () => {
  assert.deepEqual(supplierForNewFarm(null, null), { supplierId: null });
  assert.deepEqual(supplierForNewFarm(null, B), { supplierId: B });
  assert.deepEqual(supplierForNewFarm(A, null), { supplierId: A });
  assert.deepEqual(supplierForNewFarm(A, A), { supplierId: A });
  assert.deepEqual(supplierForNewFarm(A, B), { error: 'farm_must_belong_to_your_supplier' });
  assert.equal(supplierChangeRefusal(null, B), null);
  assert.equal(supplierChangeRefusal(null, null), null);
  assert.equal(supplierChangeRefusal(A, A), null);
  assert.equal(supplierChangeRefusal(A, B), 'farm_must_belong_to_your_supplier');
  assert.equal(supplierChangeRefusal(A, null), 'farm_must_belong_to_your_supplier');
});

test('account-wide screens: all, a part, or refused', () => {
  assert.equal(accountView('portfolio.rollup', null), 'all');
  assert.equal(accountView('portfolio.rollup', A), 'refuse');
  assert.equal(accountView('portfolio.regions', A), 'refuse');
  assert.equal(accountView('portfolio.suppliers', A), 'part');
  assert.equal(accountView('attention', A), 'part');
  assert.equal(accountView('something-new', A), 'refuse');   // unknown screens are refused
  assert.equal(accountView('constructor', A), 'refuse');
});

test('where a report belongs', () => {
  assert.deepEqual(reportPlacement({ scope: null, reportScope: 'farm', kind: 'field' }), { wholeAccount: false, supplierId: null });
  assert.deepEqual(reportPlacement({ scope: null, reportScope: 'account', kind: 'attention' }), { wholeAccount: true, supplierId: null });
  assert.deepEqual(reportPlacement({ scope: null, reportScope: 'farm', kind: 'executive-monthly' }), { wholeAccount: true, supplierId: null });
  assert.deepEqual(reportPlacement({ scope: A, reportScope: 'farm', kind: 'field' }), { wholeAccount: false, supplierId: null });
  assert.deepEqual(reportPlacement({ scope: A, reportScope: 'account', kind: 'attention' }), { wholeAccount: false, supplierId: A });
  assert.deepEqual(reportPlacement({ scope: A, reportScope: 'farm', kind: 'executive-monthly' }), { refused: 'whole_account_only' });
  assert.deepEqual(reportPlacement({ scope: A, reportScope: 'account', kind: 'land' }), { wholeAccount: false, supplierId: A });
  // An account report kind nobody has judged is refused to a limited person, open to everyone else.
  assert.deepEqual(reportPlacement({ scope: A, reportScope: 'account', kind: 'anything-new' }), { refused: 'whole_account_only' });
  assert.deepEqual(reportPlacement({ scope: A, reportScope: 'account', kind: 'constructor' }), { refused: 'whole_account_only' });
  assert.deepEqual(reportPlacement({ scope: null, reportScope: 'account', kind: 'anything-new' }), { wholeAccount: true, supplierId: null });
});

test('one supplier\'s part of an account report says so', () => {
  const made = { title: 'Fields requiring attention', summary: 'Of 1 field: 1 steady.', body: { missing: ['Old note.'], farms: 1 } };
  const got = labelPart(made, 'attention', 'Supplier one');
  assert.equal(got.title, "Fields requiring attention: one supplier's farms only");
  assert.equal(got.summary, "Only Supplier one's farms. Of 1 field: 1 steady.");
  assert.deepEqual(got.body.missing, [PART_NOTE, 'Old note.']);
  assert.equal(got.body.farms, 1);
  assert.deepEqual(made.body.missing, ['Old note.'], 'the original is not changed');
  assert.ok(!JSON.stringify(got.body).includes('Supplier one'), 'no supplier name in what shared links show');
  assert.deepEqual(labelPart({ title: 'T', summary: null, body: {} }, 'anything-new', null).body.missing, [PART_NOTE]);
  assert.equal(labelPart(made, 'land', 'Supplier one'), made, 'a land report is about an outline, not farms');
});

test('who can read a report', () => {
  assert.equal(personSees(null, { wholeAccount: true, supplierId: null }), true);
  assert.equal(personSees(A, { wholeAccount: true, supplierId: A }), false);
  assert.equal(personSees(A, { wholeAccount: false, supplierId: A }), true);
  assert.equal(personSees(A, { wholeAccount: false, supplierId: B }), false);
  assert.equal(personSees(A, { wholeAccount: false, supplierId: null }), false);   // a farm with no supplier
});
