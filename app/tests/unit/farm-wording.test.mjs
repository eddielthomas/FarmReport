// The wording rules of the portfolio and onboarding screens (docs/core/farm-wording.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACRES_PER_HECTARE, NO_RISK_SCORE, numberOrNull, hectaresToAcres, acresText, riskShown, revenueShown,
  sizeText, SIZE_NOT_KNOWN, drawableBand, RISK_BANDS, createProblemText, partialCreateText, isBoundaryProblem,
  BOUNDARY_PROBLEM, notCalculatedText,
} from '../../src/crm/components/farm/farm-words.ts';

test('a hectare is 2.471 acres', () => {
  assert.ok(Math.abs(ACRES_PER_HECTARE - 2.4710538) < 1e-6);
  assert.ok(Math.abs(hectaresToAcres(40.4686) - 100) < 0.001);
});

test('numbers arrive as numbers or numeric strings; anything else is unknown', () => {
  assert.equal(numberOrNull(3), 3);
  assert.equal(numberOrNull('2.5'), 2.5);
  for (const v of [null, undefined, '', '  ', 'abc', NaN, Infinity, {}, []]) assert.equal(numberOrNull(v), null);
});

test('an unknown size stays unknown, never zero', () => {
  assert.equal(hectaresToAcres(null), null);
  assert.equal(hectaresToAcres(undefined), null);
  assert.equal(hectaresToAcres('x'), null);
  assert.equal(hectaresToAcres(-1), null);
  assert.equal(acresText(null), null);
  assert.equal(acresText(undefined), null);
});

test('acres are written in words people use', () => {
  assert.equal(acresText(40.4686), '100 acres');
  assert.equal(acresText('40.4686'), '100 acres');
  assert.equal(acresText(1 / ACRES_PER_HECTARE), '1 acre');
  assert.equal(acresText(1000), '2,471.1 acres');
  assert.equal(acresText(0.01), 'under 0.1 acres');
  assert.equal(acresText(0), '0 acres');
  assert.doesNotMatch(acresText(5), /\bha\b/);
});

test('risk is hidden until a score exists', () => {
  assert.equal(riskShown([]), false);
  assert.equal(riskShown([null, undefined, null]), false);
  assert.equal(riskShown([null, '0']), true, 'a real score of zero is still a score');
  assert.equal(riskShown([null, 42]), true);
});

test('revenue at risk is hidden while every figure is missing; a real 0 is a figure', () => {
  assert.equal(revenueShown([]), false);
  assert.equal(revenueShown([null, undefined, 'n/a']), false, 'the server sends null when it does not know');
  assert.equal(revenueShown([null, 0]), true);
  assert.equal(revenueShown([0, '1250.00']), true);
});

test('the placeholder says what is missing', () => {
  assert.equal(NO_RISK_SCORE, 'No risk score yet');
});

test('a size that cannot be worked out reads "Size not known", never a blank', () => {
  assert.equal(sizeText(NaN), SIZE_NOT_KNOWN);
  assert.equal(sizeText(undefined), SIZE_NOT_KNOWN);
  assert.equal(sizeText(40.4686), '100 acres');
});

test('only bands the pill can draw are drawn; others fall back to the score', () => {
  for (const b of RISK_BANDS) assert.equal(drawableBand(b), b);
  // The database comment allows low|medium|high|critical: low and medium must not reach the pill.
  for (const b of ['low', 'medium', '', null, undefined, 3]) assert.equal(drawableBand(b), null);
});

test('a failed create never shows a raw server code', () => {
  for (const [status, code] of [[400, 'unknown_supplier'], [400, 'name_required'], [500, 'internal_error'], [null, ''], [400, 'weird_code']]) {
    for (const added of [false, true]) {
      const t = createProblemText({ status, code }, added);
      assert.doesNotMatch(t, /_/, `${code}: ${t}`);
    }
  }
});

test('a bad outline before the farm exists belongs to the boundary step', () => {
  const f = { status: 422, code: 'invalid_geometry' };
  assert.equal(isBoundaryProblem(f, false), true);
  assert.equal(isBoundaryProblem(f, true), false, 'after the farm exists it is a parcel or zone');
  assert.equal(createProblemText(f, false), BOUNDARY_PROBLEM);
  assert.doesNotMatch(BOUNDARY_PROBLEM, /polygon|self-intersect/i);
});

test('once the farm exists, the message says so, says what was lost, and never says try again', () => {
  const cases = [
    [{ status: 422, code: 'invalid_geometry' }, { parcels: 0, zones: 2 }, /2 zones could not be saved/],
    [{ status: 402, code: 'over_limit' }, { parcels: 1, zones: 1 }, /1 parcel and 1 zone could not be saved/],
    [{ status: 403, code: 'missing_permission:farm:onboard' }, { parcels: 0, zones: 1 }, /1 zone could not be saved/],
    [{ status: 500, code: 'boom' }, { parcels: 0, zones: 0 }, /some parcels or zones could not be saved/],
  ];
  for (const [f, unsaved, lost] of cases) {
    const t = partialCreateText(f, unsaved);
    assert.match(t, /^Your farm was added/);
    assert.match(t, lost);
    assert.doesNotMatch(t, /try again/i, t);
    assert.doesNotMatch(t, /can't add a farm/i, 'never contradicts "your farm was added"');
    assert.doesNotMatch(t, /_/, t);
  }
});

test('the plan limit before the farm exists may say try again; trial land keeps the server\'s own sentence', () => {
  assert.match(createProblemText({ status: 402, code: 'over_limit' }, false), /try again/);
  assert.equal(createProblemText({ status: 402, code: 'trial_land_taken', detail: 'This land already had a free trial.' }, false),
    'This land already had a free trial.');
});

test('the portfolio footnote names only what is still not calculated', () => {
  assert.equal(notCalculatedText(false, false), 'Risk, yield and revenue at risk are not calculated yet.');
  assert.doesNotMatch(notCalculatedText(true, false), /^Risk/);
  assert.doesNotMatch(notCalculatedText(false, true), /revenue/);
  assert.equal(notCalculatedText(true, true), 'Yield at risk is not calculated yet.');
});

// The onboarding screen is a .tsx file the unit runner cannot load, so this guards the shape of the fix:
// the farm id must reach the error handler as an argument (state read there was stale, and a second farm
// was created), and Create must give way to "Open the farm" once the farm exists.
test('onboarding hands the new farm id to its error handler and stops a second Create', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../../src/crm/pages/farm/OnboardingCopilot.tsx', import.meta.url), 'utf8');
  assert.match(src, /handleCreateError\(e, farmId,/);
  assert.match(src, /const handleCreateError = \(e: unknown, farmId: string \| null,/);
  assert.match(src, /if \(partialFarmId\) return;/);
  assert.match(src, /partialFarmId \? \(/);
  assert.doesNotMatch(src, /Couldn't create the farm: \$\{e\.message\}/);
});
