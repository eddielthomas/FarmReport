// Repair follow-up: the form's times are the farm's wall clock, stored as UTC instants, shown on
// the farm's clock again (src/crm/features/irrigation-recovery/farm-time.ts). Includes both
// daylight-saving changes, and a farm far from the device's own zone.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { farmZone, showAt, showDay, wallToIso, wallWords } from '../../src/crm/features/irrigation-recovery/farm-time.ts';

const CHI = 'America/Chicago';

describe('the farm\'s wall clock to an instant', () => {
  test('winter and summer use the farm\'s offset at that date', () => {
    assert.deepEqual(wallToIso('2026-01-15T08:00', CHI), { iso: '2026-01-15T14:00:00.000Z' });   // CST, UTC-6
    assert.deepEqual(wallToIso('2026-07-15T08:00', CHI), { iso: '2026-07-15T13:00:00.000Z' });   // CDT, UTC-5
  });
  test('across the spring change (Mar 8, 2026): either side is right, the skipped hour is refused', () => {
    assert.deepEqual(wallToIso('2026-03-08T01:59', CHI), { iso: '2026-03-08T07:59:00.000Z' });
    assert.deepEqual(wallToIso('2026-03-08T02:30', CHI), { error: 'time_does_not_exist' });
    assert.deepEqual(wallToIso('2026-03-08T03:00', CHI), { iso: '2026-03-08T08:00:00.000Z' });
    // One minute of wall clock apart across the gap is one minute of real time.
    assert.equal(Date.parse(wallToIso('2026-03-08T03:00', CHI).iso) - Date.parse(wallToIso('2026-03-08T01:59', CHI).iso), 60_000);
  });
  test('across the autumn change (Nov 1, 2026): the repeated hour is refused, not guessed', () => {
    assert.deepEqual(wallToIso('2026-11-01T00:59', CHI), { iso: '2026-11-01T05:59:00.000Z' });
    assert.deepEqual(wallToIso('2026-11-01T01:30', CHI), { error: 'time_ambiguous' });
    assert.deepEqual(wallToIso('2026-11-01T02:00', CHI), { iso: '2026-11-01T08:00:00.000Z' });
  });
  test('a repair spanning the change is measured in real hours', () => {
    const found = Date.parse(wallToIso('2026-03-07T20:00', CHI).iso);
    const fixed = Date.parse(wallToIso('2026-03-08T08:00', CHI).iso);
    assert.equal((fixed - found) / 3_600_000, 11, '12 hours on the clock, 11 real hours');
  });
  test('the southern hemisphere and zones with no daylight saving', () => {
    assert.deepEqual(wallToIso('2026-04-05T02:30', 'Australia/Sydney'), { error: 'time_ambiguous' });   // clocks go back at 3:00
    assert.deepEqual(wallToIso('2026-10-04T02:30', 'Australia/Sydney'), { error: 'time_does_not_exist' });
    assert.deepEqual(wallToIso('2026-03-08T02:30', 'America/Phoenix'), { iso: '2026-03-08T09:30:00.000Z' });
    assert.deepEqual(wallToIso('2026-03-08T02:30', 'UTC'), { iso: '2026-03-08T02:30:00.000Z' });
  });
  test('bad input', () => {
    for (const v of ['', '2026-02-30T10:00', '2026-01-01T24:00', '2026-01-01 10:00', 'x']) assert.deepEqual(wallToIso(v, CHI), { error: 'invalid_time' }, v);
  });
  test('an unknown or missing zone is UTC', () => {
    assert.equal(farmZone('Not/AZone'), 'UTC');
    assert.equal(farmZone(null), 'UTC');
    assert.equal(farmZone(CHI), CHI);
    assert.deepEqual(wallToIso('2026-03-08T02:30', 'Not/AZone'), { iso: '2026-03-08T02:30:00.000Z' });
  });
});

describe('shown on the farm\'s clock, with the zone named', () => {
  test('an instant reads as the farm\'s time, whichever side of the change', () => {
    assert.equal(showAt('2026-03-08T07:59:00.000Z', CHI), 'Mar 8, 2026, 1:59 AM CST');
    assert.equal(showAt('2026-03-08T08:00:00.000Z', CHI), 'Mar 8, 2026, 3:00 AM CDT');
    assert.equal(showAt('2026-11-01T08:00:00.000Z', CHI), 'Nov 1, 2026, 2:00 AM CST');
  });
  test('the day is the farm\'s calendar day, not UTC\'s', () => {
    assert.equal(showDay('2027-01-01T03:00:00.000Z', CHI), 'Dec 31, 2026');
    assert.equal(showDay('2027-01-01T03:00:00.000Z', 'UTC'), 'Jan 1, 2027');
  });
  test('what is entered is what is shown', () => {
    for (const local of ['2026-01-15T08:00', '2026-03-08T03:15', '2026-07-04T23:45', '2026-11-01T02:00']) {
      const { iso } = wallToIso(local, CHI);
      const [d, t] = local.split('T');
      const [h, m] = t.split(':').map(Number);
      assert.match(showAt(iso, CHI), new RegExp(`, ${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} C[SD]T$`), `${local} (${d})`);
    }
  });
  test('the refusals say what to do', () => {
    assert.match(wallWords('time_does_not_exist'), /clocks went forward/);
    assert.match(wallWords('time_ambiguous'), /clocks went back/);
  });
});

describe('the form and the API', () => {
  const UI = readFileSync(new URL('../../src/crm/features/irrigation-recovery/index.tsx', import.meta.url), 'utf8');
  const API = readFileSync(new URL('../../api/v1/farm/features/irrigation-recovery/feature.mjs', import.meta.url), 'utf8');
  test('the API sends the farm\'s zone; the form converts with it and never with the device\'s', () => {
    assert.match(API, /SELECT timezone FROM farm\.farm_profile WHERE id = \$1 AND tenant_id = \$2/);
    assert.match(API, /time_zone: timezone/);
    assert.match(UI, /wallToIso\(found, tz\)/);
    assert.match(UI, /wallToIso\(fixed, tz\)/);
    assert.doesNotMatch(UI, /new Date\((found|fixed)\)/, 'a datetime-local value is never read in the device\'s zone');
    assert.doesNotMatch(UI, /this device's time zone\. /);
    assert.match(UI, /on the farm's clock/);
  });
});
