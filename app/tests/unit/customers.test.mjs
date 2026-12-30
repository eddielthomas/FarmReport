// The staff Customers page: what a new account's form must hold, which short names can
// be used, when an account may be suspended or reactivated, and what the list says.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { LIVE, NAME_MAX, REASON_MAX, RESEND_GAP_MINUTES, RESERVED, SLUG_MAX, checkNewAccount, checkReason, checkSlug, checkSuspend, closeReason, refusal, sentRecently, setupOutcome, shape }
  from '../../api/v1/farm/features/customers/rules.mjs';

const GOOD = { name: 'Acme Produce', slug: 'acme-produce', plan: 'starter', owner_name: 'Dana Lee', owner_email: 'dana@acme.example' };
const errorOf = (change) => checkNewAccount({ ...GOOD, ...change }).error;

describe('a short name', () => {
  test('is lower-case letters, numbers and single hyphens, starting with a letter', () => {
    for (const ok of ['abc', 'acme', 'acme-produce', 'farm2', 'a1-b2-c3', 'x'.repeat(SLUG_MAX)]) assert.equal(checkSlug(ok), null, ok);
    for (const bad of ['ab', 'x'.repeat(SLUG_MAX + 1), 'Acme', 'acme produce', 'acme_produce', 'acme.produce', '2farms', '-acme', 'acme-', 'acme--produce',
      'acmé', 'acme/produce', '../acme', "acme'--", 'acme\n', ' acme']) assert.equal(checkSlug(bad), 'slug_format', JSON.stringify(bad));
  });
  test('must be given, as text', () => {
    for (const none of ['', undefined, null, 5, {}, ['acme']]) assert.equal(checkSlug(none), 'slug_required', JSON.stringify(none));
  });
  test('cannot be one we keep for ourselves', () => {
    for (const ours of RESERVED) assert.equal(checkSlug(ours), ours.length < 3 ? 'slug_format' : 'slug_reserved', ours);
    assert.equal(checkSlug('admin-farm'), null, 'only the whole name is kept');
  });
  test('cannot look like an account id, which the server would read as one', () => {
    assert.equal(checkSlug('abcdef12-3456-7890-abcd-ef1234567890'), 'slug_format');
    assert.equal(checkSlug('abcdef12-3456-7890-abcd-ef123456789'), null, 'one character short is only a name');
  });
});

describe('the form for a new account', () => {
  test('a complete one is accepted, tidied', () => {
    assert.deepEqual(checkNewAccount(GOOD), { value: { name: 'Acme Produce', slug: 'acme-produce', plan: 'starter', ownerName: 'Dana Lee', ownerEmail: 'dana@acme.example' } });
    const { value } = checkNewAccount({ name: '  Acme \t Produce ', slug: ' Acme-Produce ', plan: 'starter', owner_name: ' Dana   Lee ', owner_email: ' Dana@Acme.Example ' });
    assert.deepEqual(value, { name: 'Acme Produce', slug: 'acme-produce', plan: 'starter', ownerName: 'Dana Lee', ownerEmail: 'dana@acme.example' });
  });
  test('each part is needed', () => {
    assert.equal(errorOf({ name: '' }), 'name_required');
    assert.equal(errorOf({ name: 'A' }), 'name_required');
    assert.equal(errorOf({ name: '   ' }), 'name_required');
    assert.equal(errorOf({ slug: '' }), 'slug_required');
    assert.equal(errorOf({ plan: '' }), 'plan_required');
    assert.equal(errorOf({ owner_name: ' ' }), 'owner_name_required');
    assert.equal(errorOf({ owner_email: '' }), 'invalid_email');
    for (const k of Object.keys(GOOD)) { const { [k]: _gone, ...rest } = GOOD; assert.ok(checkNewAccount(rest).error, `without ${k}`); }
  });
  test('lengths are limited', () => {
    assert.equal(errorOf({ name: 'x'.repeat(NAME_MAX) }), undefined);
    assert.equal(errorOf({ name: 'x'.repeat(NAME_MAX + 1) }), 'name_too_long');
    assert.equal(errorOf({ owner_name: 'x'.repeat(NAME_MAX + 1) }), 'owner_name_too_long');
    assert.equal(errorOf({ owner_email: `${'x'.repeat(250)}@a.io` }), 'invalid_email');
  });
  test('the short name is checked', () => {
    assert.equal(errorOf({ slug: 'acme produce' }), 'slug_format');
    assert.equal(errorOf({ slug: 'admin' }), 'slug_reserved');
  });
  test('the email must look like one', () => {
    for (const bad of ['dana', 'dana@', '@acme.example', 'dana@acme', 'dana lee@acme.example', 'dana@acme .example', 'a@b@c.example']) {
      assert.equal(errorOf({ owner_email: bad }), 'invalid_email', bad);
    }
  });
  test('the email may not carry markup, quotes or a made-up domain (the sign-up page\'s test)', () => {
    for (const bad of ['<img/src=x/onerror=alert(1)>@evil.com', '"dana"@acme.example', 'dana,lee@acme.example', 'dana;x@acme.example', 'dana:x@acme.example',
      'dana(x)@acme.example', 'dana[x]@acme.example', 'dana\\x@acme.example', 'dana@acme_x.example', 'dana@-acme.example', 'dana@acme.example-', 'dana@acme..example',
      `${'x'.repeat(65)}@acme.example`]) {
      assert.equal(errorOf({ owner_email: bad }), 'invalid_email', bad);
    }
    for (const good of ['dana.lee+farm@acme.example', "o'neil@acme.example", 'dana@mail.acme-produce.example', 'd@a.co']) assert.equal(errorOf({ owner_email: good }), undefined, good);
  });
  test('a name that starts like a spreadsheet formula is refused', () => {
    for (const bad of ['=cmd|"/c calc"!A1', '+1 Farms', '-Acme', '@Acme', ' =Acme']) {
      assert.equal(errorOf({ name: bad }), 'name_format', bad);
      assert.equal(errorOf({ owner_name: bad }), 'owner_name_format', bad);
    }
    for (const good of ['3 Rivers Ranch', 'Acme = Produce', 'Dana-Lee', "O'Neil"]) assert.equal(errorOf({ name: good, owner_name: good }), undefined, good);
  });
  test('a plan that could not be a plan is refused before anyone looks it up', () => {
    for (const bad of ['Starter', 'starter; DROP', '__proto__', '1st', 'x'.repeat(33)]) assert.equal(errorOf({ plan: bad }), 'unknown_plan', bad);
  });
  test('anything that is not text, or not asked for, is refused', () => {
    for (const body of [null, undefined, 'name=Acme', 5, [], [GOOD], Buffer.from('{}')]) assert.equal(checkNewAccount(body).error, 'invalid_body', String(body));
    for (const v of [5, null, true, {}, ['Acme']]) assert.equal(errorOf({ name: v }), 'invalid_body', JSON.stringify(v));
    for (const extra of ['status', 'roles', 'tenant_id', 'id', 'role']) assert.equal(errorOf({ [extra]: 'x' }), 'unknown_field', extra);
    assert.equal(checkNewAccount(JSON.parse(`{"__proto__": {"name": "Acme"}, "name": "Acme Produce"}`)).error, 'unknown_field');
    assert.equal(errorOf({ name: 'Acme\u0000Produce' }), 'invalid_body', 'a control character');
    assert.equal(errorOf({ owner_email: 'dana\u0007@acme.example' }), 'invalid_body');
  });
});

describe('the reason for suspending', () => {
  test('must say something, briefly', () => {
    assert.deepEqual(checkReason({ reason: '  Invoice 12 \n unpaid ' }), { value: 'Invoice 12 unpaid' });
    for (const none of [{}, { reason: '' }, { reason: '  ' }, { reason: 'no' }]) assert.equal(checkReason(none).error, 'reason_required', JSON.stringify(none));
    assert.equal(checkReason({ reason: 'x'.repeat(REASON_MAX) }).error, undefined);
    assert.equal(checkReason({ reason: 'x'.repeat(REASON_MAX + 1) }).error, 'reason_too_long');
  });
  test('and be text, alone', () => {
    for (const body of [null, undefined, 'unpaid', ['unpaid']]) assert.equal(checkReason(body).error, 'invalid_body', String(body));
    assert.equal(checkReason({ reason: 5 }).error, 'invalid_body');
    assert.equal(checkReason({ reason: 'unpaid', status: 'active' }).error, 'unknown_field');
    assert.equal(checkReason({ reason: 'un\u0000paid' }).error, 'invalid_body');
  });
  test('may say yes to locking out Report.Farm staff, only as true or false', () => {
    assert.deepEqual(checkSuspend({ reason: 'Invoice unpaid' }), { value: { reason: 'Invoice unpaid', confirmStaff: false } });
    assert.deepEqual(checkSuspend({ reason: 'Invoice unpaid', confirm_staff: true }), { value: { reason: 'Invoice unpaid', confirmStaff: true } });
    assert.deepEqual(checkSuspend({ reason: 'Invoice unpaid', confirm_staff: false }), { value: { reason: 'Invoice unpaid', confirmStaff: false } });
    for (const v of ['true', 1, null, {}]) assert.equal(checkSuspend({ reason: 'Invoice unpaid', confirm_staff: v }).error, 'invalid_body', JSON.stringify(v));
    assert.equal(checkSuspend({ reason: 'no', confirm_staff: true }).error, 'reason_required');
  });
});

describe('what may be done to an account', () => {
  test('one whose people can sign in may be suspended, once', () => {
    for (const s of LIVE) assert.equal(refusal('suspend', s), null, s);
    assert.equal(refusal('suspend', 'suspended'), 'already_suspended');
    for (const s of ['read_only', 'provisioning', 'something-new', null, undefined]) assert.equal(refusal('suspend', s), 'cannot_suspend', String(s));
  });
  test('never the one the staff member is in: that would lock them out of undoing it', () => {
    for (const s of [...LIVE, 'suspended', 'read_only']) assert.equal(refusal('suspend', s, true), 'your_own_account', s);
  });
  test('one that Report.Farm staff belong to only when staff say yes to locking them out too', () => {
    for (const s of LIVE) {
      assert.equal(refusal('suspend', s, false, 1), 'holds_staff', s);
      assert.equal(refusal('suspend', s, false, 1, true), null, s);
      assert.equal(refusal('suspend', s, false, 0), null, s);
    }
    assert.equal(refusal('suspend', 'read_only', false, 1, true), 'cannot_suspend');
    assert.equal(refusal('suspend', 'suspended', false, 2), 'already_suspended');
    assert.equal(refusal('suspend', 'active', true, 2), 'your_own_account');
    assert.equal(refusal('reactivate', 'suspended', false, 2), null, 'reactivating locks nobody out');
  });
  test('only a suspended one may be reactivated', () => {
    assert.equal(refusal('reactivate', 'suspended'), null);
    assert.equal(refusal('reactivate', 'suspended', true), null);
    for (const s of [...LIVE, 'read_only', 'provisioning', null]) assert.equal(refusal('reactivate', s), 'not_suspended', String(s));
  });
  test('nothing else is known', () => { assert.throws(() => refusal('delete', 'active')); });
});

describe('the set-up email', () => {
  test('is not needed by someone who already has a password, and otherwise was sent or was not', () => {
    assert.equal(setupOutcome({ hasPassword: true, emailed: false }), 'not_needed');
    assert.equal(setupOutcome({ hasPassword: false, emailed: true }), 'sent');
    assert.equal(setupOutcome({ hasPassword: false, emailed: false }), 'not_sent');
  });
});

describe('sending the set-up email again', () => {
  test('waits a few minutes after one went out, and never waits after one that did not', () => {
    assert.equal(RESEND_GAP_MINUTES, 5);
    for (const m of [0, 1, 4.99]) assert.equal(sentRecently('sent', m), true, String(m));
    for (const m of [5, 60, null, undefined, -1, NaN]) assert.equal(sentRecently('sent', m), false, String(m));
    for (const s of ['not_sent', 'not_needed', null]) assert.equal(sentRecently(s, 1), false, String(s));
  });
});

describe('a row of the list', () => {
  const ROW = { id: 'a1', name: 'Acme Produce', slug: 'acme-produce', status: 'active', created_at: '2026-12-01T10:00:00Z',
    plan_key: 'starter', plan_name: 'Basic', plan_status: 'draft', people: 3, farms: 2, last_sign_in: '2026-12-17T09:00:00Z',
    suspended_at: null, suspended_reason: null, email_state: null, email_at: null, owner_email: null, owner_name: null, owner_signed_in: null };
  test('says what we know', () => {
    assert.deepEqual(shape(ROW), { id: 'a1', name: 'Acme Produce', slug: 'acme-produce', status: 'active', created_at: '2026-12-01T10:00:00Z',
      plan: { key: 'starter', name: 'Basic', draft: true }, people: 3, farms: 2, last_sign_in: '2026-12-17T09:00:00Z',
      suspended: null, closed: null, setup: null, yours: false, staff: 0, can_suspend: true, can_reactivate: false });
    assert.equal(shape({ ...ROW, plan_status: 'approved' }).plan.draft, false);
  });
  test('and leaves what we do not know empty: no plan, nobody signed in yet', () => {
    const r = shape({ ...ROW, plan_key: null, plan_name: null, plan_status: null, last_sign_in: null, people: 0, farms: 0 });
    assert.deepEqual([r.plan, r.last_sign_in, r.people, r.farms], [null, null, 0, 0]);
    const bare = shape({ id: 'a2', name: 'Bare', slug: 'bare', status: 'active' });
    assert.deepEqual([bare.plan, bare.people, bare.farms, bare.last_sign_in, bare.created_at, bare.setup], [null, null, null, null, null, null]);
  });
  test('a suspended one carries when and why, and can only be reactivated', () => {
    const r = shape({ ...ROW, status: 'suspended', suspended_at: '2026-12-18T08:00:00Z', suspended_reason: 'Invoice unpaid' });
    assert.deepEqual([r.suspended, r.can_suspend, r.can_reactivate], [{ at: '2026-12-18T08:00:00Z', reason: 'Invoice unpaid' }, false, true]);
    assert.deepEqual(shape({ ...ROW, status: 'suspended' }).suspended, { at: null, reason: null }, 'suspended some other way: no record of why');
    assert.equal(shape({ ...ROW, suspended_at: '2026-12-01T08:00:00Z', suspended_reason: 'old' }).suspended, null, 'an active account is not shown as suspended');
  });
  test('a closed one says when it is erased: 30 days after an owner\'s close, the same day after a lapse', () => {
    const at = '2026-12-18T08:00:00.000Z';
    const closed = (g) => shape({ ...ROW, status: 'suspended', closed_at: at, erase_grace_days: g }).closed;
    assert.deepEqual(closed(30), { at, reason: 'owner', erase_on: '2027-01-17T08:00:00.000Z' });
    assert.deepEqual(closed(0), { at, reason: 'lapsed', erase_on: at }, 'closed after its plan lapsed: erased that day (2026-12-28)');
    assert.equal(closed(null).erase_on, '2027-01-17T08:00:00.000Z', 'closed before 672: the old 30 days');
  });
  test('a closed one says why it closed: by its owner, or because its paid plan lapsed', () => {
    const at = '2026-12-18T08:00:00.000Z';
    const row = (extra) => shape({ ...ROW, status: 'suspended', closed_at: at, ...extra });
    assert.deepEqual([row({ erase_grace_days: 30 }).closed.reason, row({ erase_grace_days: 30 }).suspended.reason], ['owner', 'Closed by its owner']);
    assert.deepEqual([row({ erase_grace_days: 0 }).closed.reason, row({ erase_grace_days: 0 }).suspended.reason], ['lapsed', 'Closed: its paid plan lapsed']);
    assert.equal(row({ erase_grace_days: null, close_reason: 'lapsed' }).suspended.reason, 'Closed: its paid plan lapsed', 'closed before 672: its audit record says');
    assert.equal(row({ erase_grace_days: null, close_reason: null }).suspended.reason, 'Closed by its owner');
    assert.equal(row({ erase_grace_days: 0, suspended_reason: 'Invoice unpaid' }).suspended.reason, 'Invoice unpaid', 'a staff suspension says its own reason');
    assert.equal(closeReason({ erase_grace_days: 30, close_reason: 'owner' }), 'owner');
    assert.equal(shape({ ...ROW, status: 'suspended' }).suspended.reason, null, 'not closed: no close reason');
  });
  test('the staff member\'s own account is marked and cannot be suspended', () => {
    const r = shape(ROW, ['zz', 'a1']);
    assert.deepEqual([r.yours, r.can_suspend], [true, false]);
  });
  test('one that Report.Farm staff belong to says how many, and may still be suspended (the page asks more)', () => {
    const r = shape({ ...ROW, staff: 2 });
    assert.deepEqual([r.staff, r.can_suspend, r.can_reactivate], [2, true, false]);
    assert.equal(shape({ ...ROW, staff: 2 }, ['a1']).can_suspend, false);
    assert.equal(shape({ ...ROW, staff: 2, status: 'suspended' }).can_reactivate, true);
  });
  test('the set-up email is shown only while the first owner has not signed in', () => {
    const owner = { owner_email: 'dana@acme.example', owner_name: 'Dana Lee', email_at: '2026-12-18T08:00:00Z' };
    assert.deepEqual(shape({ ...ROW, ...owner, email_state: 'not_sent', email_at: null }).setup, { state: 'not_sent', name: 'Dana Lee', email: 'dana@acme.example', at: null });
    assert.deepEqual(shape({ ...ROW, ...owner, email_state: 'sent' }).setup, { state: 'sent', name: 'Dana Lee', email: 'dana@acme.example', at: '2026-12-18T08:00:00Z' });
    assert.equal(shape({ ...ROW, ...owner, email_state: 'sent', owner_signed_in: '2026-12-18T09:00:00Z' }).setup, null, 'they are in');
    assert.equal(shape({ ...ROW, ...owner, email_state: 'not_needed' }).setup, null, 'they had a password already');
    assert.equal(shape({ ...ROW, email_state: 'not_sent' }).setup, null, 'the owner has left the account');
  });
});
