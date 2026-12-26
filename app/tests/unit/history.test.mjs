// How far back greenness goes: the plan limit and which past seasons to read.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  EARLIEST_YEAR, historyYears, firstShownYear, firstReadYear, seasonsToRead, budgetLeft, progress,
} from '../../api/v1/farm/history-rules.mjs';

const NOW = Date.parse('2026-12-19T12:00:00Z');

describe('the plan limit', () => {
  test('no history_years means no limit', () => {
    for (const l of [null, undefined, {}, { users: 10 }, { history_years: '2' }, { history_years: null }, { history_years: NaN }]) {
      assert.equal(historyYears(l), null);
      assert.equal(firstShownYear(l, NOW), null);
    }
  });
  test('whole years: this year and N before it', () => {
    assert.equal(firstShownYear({ history_years: 2 }, NOW), 2024);
    assert.equal(firstShownYear({ history_years: 5 }, NOW), 2021);
    assert.equal(firstShownYear({ history_years: 0 }, NOW), 2026);
    assert.equal(firstShownYear({ history_years: 2 }, Date.parse('2027-01-01T00:00:00Z')), 2025);
  });
  test('odd values are made safe, not trusted', () => {
    assert.equal(historyYears({ history_years: -3 }), 0);
    assert.equal(historyYears({ history_years: 2.9 }), 2);
    assert.equal(historyYears({ history_years: 1e9 }), 1000);
  });
  test('reading back never goes before the imagery exists', () => {
    assert.equal(firstReadYear({}, NOW), EARLIEST_YEAR);
    assert.equal(firstReadYear({ history_years: 50 }, NOW), EARLIEST_YEAR);
    assert.equal(firstReadYear({ history_years: 2 }, NOW), 2024);
  });
});

describe('seasons to read', () => {
  test('newest first, up to the day before the first reading', () => {
    assert.deepEqual(seasonsToRead({ firstReading: '2026-08-21T16:50:00Z', fromYear: 2024 }), [
      { season: 2026, start: '2026-01-01', end: '2026-08-20' },
      { season: 2025, start: '2025-01-01', end: '2025-12-31' },
      { season: 2024, start: '2024-01-01', end: '2024-12-31' },
    ]);
  });
  test('a first reading on January 1 leaves nothing of that year to read', () => {
    assert.deepEqual(seasonsToRead({ firstReading: '2026-01-01T10:00:00Z', fromYear: 2025 }).map((s) => s.season), [2025]);
  });
  test('never before 2017', () => {
    const s = seasonsToRead({ firstReading: '2018-03-01T00:00:00Z', fromYear: 2000 });
    assert.deepEqual(s.map((x) => x.season), [2018, 2017]);
  });
  test('nothing measured, nothing to read', () => {
    assert.deepEqual(seasonsToRead({ firstReading: null, fromYear: 2020 }), []);
    assert.deepEqual(seasonsToRead({ firstReading: 'soon', fromYear: 2020 }), []);
  });
});

describe('the hourly budget', () => {
  test('what is left this hour', () => {
    assert.equal(budgetLeft(20, 0), 20);
    assert.equal(budgetLeft(20, 15), 5);
    assert.equal(budgetLeft(20, 30), 0);
    assert.equal(budgetLeft(0, 0), 0);
  });
});

describe('progress on the page', () => {
  const c = (season, status) => ({ season, status });
  test('nothing planned says nothing', () => {
    assert.equal(progress([], { limits: {}, now: NOW }), null);
  });
  test('read back to 2021, 2020 in progress, 2019 and earlier hidden', () => {
    const chunks = [2026, 2025, 2024, 2023, 2022, 2021].map((y) => c(y, 'done')).concat([c(2020, 'running'), c(2020, 'done')]);
    assert.deepEqual(progress(chunks, { limits: { history_years: 6 }, now: NOW }), {
      read_from: 2021, read_to: 2026, some_from: 2020, some_to: 2026, in_progress: 2020, waiting: 0, failed: [],
      partial: [], no_clear: [], hidden_through: 2019,
    });
  });
  test('a new field waiting for this year: nothing is read for every field, but older years are for some', () => {
    const chunks = [c(2026, 'pending'), c(2026, 'done'), c(2025, 'done'), c(2024, 'done')];
    const p = progress(chunks, { limits: { history_years: 2 }, now: NOW });
    assert.deepEqual([p.read_from, p.read_to, p.some_from, p.some_to, p.waiting], [null, null, 2024, 2026, 1]);
  });
  test('seasons with passes that could not be read, or no clear pass, are named', () => {
    const p = progress([{ season: 2025, status: 'done', readings: 4, errors: 2 }, { season: 2024, status: 'done', readings: 0, errors: 0 }],
      { limits: {}, now: NOW });
    assert.deepEqual([p.read_from, p.partial, p.no_clear], [2024, [2025], [2024]]);
  });
  test('a first year given by the database wins over the limits', () => {
    const p = progress([c(2026, 'done'), c(2025, 'done')], { limits: {}, first: 2026, now: NOW });
    assert.deepEqual([p.read_from, p.hidden_through], [2026, 2025]);
    assert.equal(progress([c(2020, 'done')], { limits: { history_years: 1 }, first: null, now: NOW }).read_from, 2020);
  });
  test('years after the newest planned season were read by the daily scan', () => {
    const p = progress([c(2024, 'done'), c(2023, 'pending'), c(2023, 'done')], { limits: {}, now: NOW });
    assert.deepEqual([p.read_from, p.read_to, p.waiting, p.hidden_through], [2024, 2026, 1, null]);
  });
  test('a failed season breaks the run and is named', () => {
    const p = progress([c(2026, 'done'), c(2025, 'failed'), c(2024, 'done')], { limits: {}, now: NOW });
    assert.deepEqual([p.read_from, p.read_to, p.failed], [2026, 2026, [2025]]);
  });
  test('seasons the plan hides are left out', () => {
    const p = progress([c(2025, 'done'), c(2024, 'done'), c(2023, 'pending')], { limits: { history_years: 2 }, now: NOW });
    assert.deepEqual([p.read_from, p.waiting, p.hidden_through], [2024, 0, 2023]);
  });
});
