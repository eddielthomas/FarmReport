// The Customers page's own words: the short-name hint must agree with the server's rule,
// every refusal the server gives has a sentence, and a missing date stays missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSlug, RESERVED } from '../../api/v1/farm/features/customers/rules.mjs';
import { day, reasonText, slugLooksRight, statusText, suggestSlug } from '../../src/crm/features/customers/words.ts';

test('the form judges a short name as the server does (except names we keep, which only the server knows)', () => {
  for (const s of ['abc', 'acme-produce', 'farm2', 'ab', 'Acme', 'acme--x', '-acme', 'acme-', '2farms', 'x'.repeat(40), 'x'.repeat(41), 'acmé', '']) {
    const server = checkSlug(s);
    assert.equal(slugLooksRight(s), server === null || server === 'slug_reserved', JSON.stringify(s));
  }
});

test('the suggested short name is one the server accepts, or empty', () => {
  for (const name of ['Acme Produce', 'Ünïcode Farms, LLC', '  Two   Spaces  ', '3 Rivers Ranch', 'R&D -- Growers', 'Café', '!!', 'x'.repeat(80)]) {
    const s = suggestSlug(name);
    assert.ok(s === '' || checkSlug(s) === null || RESERVED.includes(s), `${name} → ${s}`);
  }
  assert.equal(suggestSlug('Acme Produce'), 'acme-produce');
  assert.equal(suggestSlug('3 Rivers Ranch'), 'rivers-ranch');
});

test('every refusal the server can give has its own sentence', () => {
  // Every error code in rules.mjs and feature.mjs, plus the platform's operator check and 404.
  const codes = ['invalid_body', 'unknown_field', 'name_required', 'name_too_long', 'slug_required', 'slug_format', 'slug_reserved',
    'slug_taken', 'plan_required', 'unknown_plan', 'owner_name_required', 'owner_name_too_long', 'invalid_email',
    'sign_in_not_configured', 'sign_in_service_unavailable', 'email_not_sent', 'already_set_up', 'nothing_to_send',
    'account_not_active', 'reason_required', 'reason_too_long', 'your_own_account', 'already_suspended', 'cannot_suspend',
    'not_suspended', 'operator_required', 'not_found', 'name_format', 'owner_name_format', 'sent_recently', 'holds_staff'];
  const generic = reasonText('no_such_reason');
  for (const c of codes) assert.notEqual(reasonText(c), generic, c);
  assert.equal(reasonText(undefined), generic);
  assert.equal(reasonText('__proto__'), generic);
});

test('every refusal that means the list was stale has a sentence too', async () => {
  const { STALE } = await import('../../src/crm/features/customers/words.ts');
  const generic = reasonText('no_such_reason');
  for (const c of STALE) assert.notEqual(reasonText(c), generic, c);
});

test('dates read "Dec 18"; a missing or broken one stays missing', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  assert.equal(day('2026-12-18T15:00:00Z', now), 'Dec 18');
  assert.equal(day('2025-03-02T15:00:00Z', now), 'Mar 2, 2025');
  for (const none of [null, undefined, '', 'not a date']) assert.equal(day(none, now), null);
});

test('statuses are words', () => {
  assert.equal(statusText('suspended'), 'Suspended');
  assert.equal(statusText('provisioning'), 'Being set up');
  assert.equal(statusText('toString'), 'toString');
});
