// The report library's list rules: which filters and pages are understood (reports.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';

// The module opens no connection on import, but asks that database settings exist.
for (const [k, v] of Object.entries({ PGPORT: '1', PGUSER: 'x', PGDATABASE: 'x' })) process.env[k] ??= v;
const { libraryQuery, LIST_MAX } = await import('../../api/v1/farm/reports.mjs');

const ask = (s) => libraryQuery(new URLSearchParams(s));
const FARM = '6f1c1d2e-3a4b-4c5d-8e9f-0a1b2c3d4e5f';
const REP = 'A1B2C3D4-0000-4000-8000-000000000001';

test('nothing asked: everything, newest first, the most a page may hold', () => {
  assert.deepEqual(ask(''), { farmId: null, kind: null, before: null, limit: LIST_MAX });
  assert.equal(LIST_MAX, 200);
});

test('a farm, a kind, a page and a size together', () => {
  assert.deepEqual(ask(`farm_id=${FARM}&kind=executive-monthly&before=${REP}&limit=51`),
    { farmId: FARM, kind: 'executive-monthly', before: REP.toLowerCase(), limit: 51 });
});

test('empty values mean no filter', () => {
  assert.deepEqual(ask('farm_id=&kind=&before=&limit='), { farmId: null, kind: null, before: null, limit: LIST_MAX });
});

test('a farm that is not an id is refused', () => {
  for (const v of ['x', `${FARM}x`, "1' OR '1'='1"]) assert.deepEqual(ask(`farm_id=${encodeURIComponent(v)}`), { error: 'invalid_farm_id' });
});

test('a kind with anything but lower-case letters, digits, dots and hyphens is refused', () => {
  for (const v of ['Field', 'field report', '-field', 'a'.repeat(61), "field';--"]) assert.deepEqual(ask(`kind=${encodeURIComponent(v)}`), { error: 'invalid_kind' }, v);
  assert.equal(ask(`kind=${'a'.repeat(60)}`).kind, 'a'.repeat(60));
});

test('a page cursor must be a report id', () => {
  assert.deepEqual(ask('before=2026-12-01'), { error: 'invalid_before' });
});

test('page size is a whole number from 1 to 200', () => {
  for (const v of ['0', '201', '-1', '1.5', 'ten', '1e2', '0200']) assert.deepEqual(ask(`limit=${v}`), { error: 'invalid_limit' }, v);
  assert.equal(ask('limit=1').limit, 1);
  assert.equal(ask('limit=200').limit, 200);
});

test('a filter given twice is refused, not guessed', () => {
  assert.deepEqual(ask(`farm_id=${FARM}&farm_id=${FARM}`), { error: 'invalid_farm_id' });
  assert.deepEqual(ask('kind=field&kind=land'), { error: 'invalid_kind' });
});

test('a parameter it does not know is refused, so a misspelt filter never looks applied', () => {
  for (const q of [`farmId=${FARM}`, `farm_id[]=${FARM}`, 'page=2', `farm_id=${FARM}&sort=old`]) assert.deepEqual(ask(q), { error: 'unknown_parameter' }, q);
});
