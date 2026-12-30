// The health page's rules: which numbers mean trouble, what a list may be asked for,
// and what is taken out of a row before staff see it.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, SECTIONS, SECTION_IDS, listQuery, maskEmail, overall, scrub, section, tidy, wrongIn } from '../../api/v1/farm/features/ops-health/rules.mjs';
const SLACK = ['https://hooks', 'slack', 'com/services/'].join('.');

const NOW = Date.parse('2026-12-18T12:00:00Z');
const MIN = 60_000;
const ago = (ms) => new Date(NOW - ms).toISOString();
const q = (s) => new URLSearchParams(s);
const outcomes = (o = {}) => Object.fromEntries(['complete', 'failed', 'skipped', 'running'].map((k) => [k, { day: 0, week: 0, ...o[k] }]));

describe('what is wrong', () => {
  test('nothing counted is nothing wrong, in every check', () => {
    for (const id of SECTION_IDS) assert.deepEqual(section(id, { counts: {}, rows: [] }, NOW).wrong, [], id);
    for (const id of SECTION_IDS) assert.deepEqual(section(id, null, NOW).wrong, [], id);
  });
  test('scans: a failure or a skip in the last day is; one from earlier in the week is history', () => {
    assert.deepEqual(wrongIn('scans', { counts: { failed: 3 }, outcomes: outcomes({ failed: { day: 0, week: 3 } }) }), []);
    assert.deepEqual(wrongIn('scans', { counts: { failed: 3 }, outcomes: outcomes({ failed: { day: 1, week: 3 } }) }), ['failed']);
    assert.deepEqual(wrongIn('scans', { counts: { skipped: 2 }, outcomes: outcomes({ skipped: { day: 2, week: 2 } }) }), ['skipped']);
    assert.deepEqual(wrongIn('scans', { counts: { stuck: 1 }, outcomes: outcomes({ running: { day: 0, week: 0 } }) }), ['stuck']);
    assert.deepEqual(wrongIn('scans', { counts: {}, outcomes: outcomes({ complete: { day: 40, week: 280 }, running: { day: 2, week: 2 } }) }), [], 'finished and running are fine');
  });
  test('forecasts, land, events: any row is', () => {
    assert.deepEqual(wrongIn('forecasts', { counts: { old: 1, failed: 2 } }), ['old', 'failed']);
    assert.deepEqual(wrongIn('land', { counts: { stuck: 1 } }), ['stuck']);
    assert.deepEqual(wrongIn('events', { counts: { behind: 1, failing: 0 } }), ['behind']);
  });
  test('emails: mail waiting its turn is normal; mail set aside, or waiting too long, is not', () => {
    const fresh = { counts: { waiting: 4, retrying: 1, set_aside: 0 }, oldest_waiting_at: ago(2 * MIN) };
    assert.deepEqual(wrongIn('emails', fresh, NOW), []);
    assert.deepEqual(wrongIn('emails', { ...fresh, oldest_waiting_at: ago(LIMITS.email_wait_minutes * MIN) }, NOW), [], 'the limit itself is still fine');
    assert.deepEqual(wrongIn('emails', { ...fresh, oldest_waiting_at: ago((LIMITS.email_wait_minutes + 1) * MIN) }, NOW), ['oldest']);
    assert.deepEqual(wrongIn('emails', { counts: { set_aside: 1 }, oldest_waiting_at: null }, NOW), ['set_aside']);
    assert.deepEqual(wrongIn('emails', { counts: {}, oldest_waiting_at: 'not a date' }, NOW), []);
  });
  test('reports: a skip someone can act on, or a late one, is; "nothing to report" is not', () => {
    assert.deepEqual(wrongIn('reports', { counts: { empty: 5 } }), []);
    assert.deepEqual(wrongIn('reports', { counts: { skipped: 1, late: 1, empty: 5 } }), ['skipped', 'late']);
  });
  test('credits: held for running work is fine; held past the limit is not', () => {
    assert.deepEqual(wrongIn('credits', { counts: { open: 3 } }), []);
    assert.deepEqual(wrongIn('credits', { counts: { open: 3, overdue: 1 } }), ['overdue']);
  });
  test('an unknown check has nothing to say', () => { assert.deepEqual(wrongIn('nope', { counts: { failed: 9 } }), []); });
  test('"nothing wrong" needs every check to have run and found nothing', () => {
    const clean = SECTION_IDS.map((id) => section(id, { counts: {}, rows: [] }, NOW));
    assert.deepEqual(overall(clean), { wrong: 0, unchecked: 0 });
    assert.deepEqual(overall([...clean.slice(1), { id: 'scans', unavailable: true }]), { wrong: 0, unchecked: 1 });
    assert.deepEqual(overall([...clean.slice(2), section('land', { counts: { failed: 2 } }, NOW), { id: 'scans', unavailable: true }]), { wrong: 1, unchecked: 1 });
  });
});

describe('a section as the page gets it', () => {
  test('every kind has a number, and a kind nobody counted is zero', () => {
    for (const id of SECTION_IDS) assert.deepEqual(Object.keys(section(id, { counts: {} }, NOW).counts), SECTIONS[id].kinds, id);
    assert.deepEqual(section('credits', { counts: { overdue: 2 }, credits_overdue: 180 }, NOW), { id: 'credits', counts: { overdue: 2, open: 0 }, rows: [], credits_overdue: 180, wrong: ['overdue'] });
  });
  test('scans carry the four outcomes for the day and the week', () => {
    const s = section('scans', { counts: { failed: 2 }, outcomes: { complete: { day: 5, week: 30 }, failed: { day: 1, week: 2 }, weird: { day: 9, week: 9 } } }, NOW);
    assert.deepEqual(s.outcomes, { complete: { day: 5, week: 30 }, failed: { day: 1, week: 2 }, skipped: { day: 0, week: 0 }, running: { day: 0, week: 0 } });
    assert.deepEqual(s.wrong, ['failed']);
  });
  test('with no mail waiting there is no "oldest": null, not zero and not now', () => {
    assert.equal(section('emails', { counts: {}, oldest_waiting_at: null }, NOW).oldest_waiting_at, null);
    assert.equal(section('emails', { counts: { waiting: 1 }, oldest_waiting_at: new Date(NOW - 90_000) }, NOW).oldest_waiting_at, ago(90_000));
  });
  test('rows of a kind the section does not have are dropped', () => {
    assert.equal(section('land', { rows: [{ kind: 'failed', customer: 'A' }, { kind: 'open' }, { kind: null }, null] }, NOW).rows.length, 1);
  });
});

describe('asking for a list', () => {
  test('no question: every kind, a hundred rows', () => {
    assert.deepEqual(listQuery('emails', q('')), { kind: null, kinds: ['waiting', 'retrying', 'set_aside'], limit: 100 });
  });
  test('one kind and a limit', () => {
    assert.deepEqual(listQuery('emails', q('kind=set_aside&limit=5')), { kind: 'set_aside', kinds: ['set_aside'], limit: 5 });
    assert.equal(listQuery('scans', q('limit=200')).limit, 200);
  });
  test('what it does not understand is refused', () => {
    for (const [id, s, error] of [
      ['emails', 'kind=failed', 'invalid_kind'], ['emails', 'kind=', 'invalid_kind'], ['emails', 'kind=waiting&kind=retrying', 'invalid_kind'],
      ['emails', 'kind=__proto__', 'invalid_kind'], ['scans', 'kind=constructor', 'invalid_kind'],
      ['scans', 'limit=0', 'invalid_limit'], ['scans', 'limit=201', 'invalid_limit'], ['scans', 'limit=-1', 'invalid_limit'], ['scans', 'limit=1e2', 'invalid_limit'],
      ['scans', 'limit=', 'invalid_limit'], ['scans', 'limit=5&limit=6', 'invalid_limit'], ['scans', 'limit=5;DROP', 'invalid_limit'],
      ['scans', 'tenant=abc', 'unknown_parameter'], ['scans', 'kind=failed&order=at', 'unknown_parameter'],
      ['nope', '', 'unknown_section'], ['__proto__', '', 'unknown_section'], ['constructor', '', 'unknown_section'],
    ]) assert.deepEqual(listQuery(id, q(s)), { error }, `${id}?${s}`);
  });
});

describe('what staff may see', () => {
  test('error text keeps its gist and loses anything that opens a door', () => {
    for (const [text, want] of [
      ['HTTP 503 from the soil service', 'HTTP 503 from the soil service'],
      ['abandoned', 'abandoned'],
      ['could not send to jane.doe@example.com: mailbox full', 'could not send to [email]: mailbox full'],
      ['401 Authorization: Bearer abc.def-ghi', '401 Authorization: [hidden] [hidden]'],
      ['API key is invalid: re_9XyZ12345abcdef', 'API key is invalid: [hidden]'],
      ['fetch https://api.example.com/v1/send?api_key=SECRET123&to=a@b.co failed', 'fetch https://api.example.com/v1/send?[hidden] failed'],
      ['connect postgres://farm:hunter2@db.internal:5432/farm refused', 'connect postgres://[hidden]@db.internal:5432/farm refused'],
      ['{"token":"abc123","status":500}', '{"token":"[hidden]","status":500}'],
      ['password=hunter2; retry', 'password=[hidden]; retry'],
      ['bad jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlMTIz here', 'bad jwt [hidden] here'],
      ['run 3f2b8c1e-9a4d-4e6f-8b1a-2c3d4e5f6a7b died', 'run [hidden] died'],
      ['hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', 'hash [hidden]'],
      ['  spread\n over\tlines  ', 'spread over lines'],
      // shapes a reviewer found passing through (2026-12-18)
      // A made-up Slack address, assembled here so secret scanners do not mistake it for a real one.
      [`POST ${SLACK}T00000000/B00000000/${'X'.repeat(24)} failed`, `POST ${SLACK}[hidden] failed`],
      ['aws AKIAIOSFODNN7EXAMPLE denied', 'aws [hidden] denied'],
      ['token abcdefghijklmnopqrstuvwxyzABCDEF rejected', 'token [hidden] rejected'],
      ['slack said xoxb-1234567890-abcdefghij no', 'slack said [hidden] no'],
      ['secret Abcdefghijklmn refused', 'secret [hidden] refused'],
      ['the token was rejected by the key server', 'the token was rejected by the key server'],
      ['HTTP 500 from points', 'HTTP 500 from points'],
    ]) assert.equal(scrub(text), want, text);
  });
  test('nothing recorded stays nothing; long text is cut', () => {
    for (const v of [null, undefined, '', '   ']) assert.equal(scrub(v), null);
    const long = scrub('x '.repeat(400));
    assert.equal(long.length, 240); assert.ok(long.endsWith('…'));
    assert.equal(scrub(503), '503');
  });
  test('an address shows its first letter and where it goes', () => {
    assert.equal(maskEmail('jane.doe@Example.com'), 'j…@example.com');
    assert.equal(maskEmail(' a@b.co '), 'a…@b.co');
    for (const bad of ['', 'no-at-sign', 'two@@example.com', 'x@nodot', '@example.com']) assert.equal(maskEmail(bad), '[hidden]', bad);
    assert.equal(maskEmail(null), null);
  });
  test('a row carries only the fields named for its check', () => {
    const row = tidy('emails', {
      kind: 'set_aside', at: '2026-12-18T09:00:00.123456+00:00', customer: 'Demo Buyer Co', about: 'farm_alert', template: 'farmAlert', to: 'jane.doe@example.com',
      attempts: 5, error: 'rejected: key=re_abcdefgh12345', next_try_at: null,
      payload: { vars: { secret: 'the body' } }, id: '3f2b8c1e-9a4d-4e6f-8b1a-2c3d4e5f6a7b', tenant_id: 'x', pos: 1,
    });
    assert.deepEqual(row, { kind: 'set_aside', at: '2026-12-18T09:00:00.123Z', customer: 'Demo Buyer Co', about: 'farm_alert', to: 'j…@example.com',
      attempts: 5, error: 'rejected: key=[hidden]', next_try_at: null });
  });
  test('what a row does not have is null, never zero or a guess', () => {
    assert.deepEqual(tidy('scans', { kind: 'failed', at: null, customer: 'A', farm: 'F', scan: 'Crop-health scan', error: null, needed: '12', available: undefined }),
      { kind: 'failed', at: null, customer: 'A', farm: 'F', scan: 'Crop-health scan', error: null, needed: null, available: null });
    assert.deepEqual(tidy('forecasts', { kind: 'old', at: 'never', customer: 'A', farm: '', error: '' }), { kind: 'old', at: null, customer: 'A', farm: null, error: null, next_try_at: null });
    assert.deepEqual(tidy('credits', { kind: 'open', at: new Date(NOW), customer: 'A', farm: null, work: 'Field report', held: 0, charged: 'yes' }),
      { kind: 'open', at: new Date(NOW).toISOString(), customer: 'A', farm: null, work: 'Field report', held: 0, charged: false });
  });
  test('a subscriber is named by its feature and its event; land parts are the three we know', () => {
    const e = tidy('events', { kind: 'failing', subscriber: 'action-cards:alert.created.v1', waiting: 3, failures: 2, error: 'boom', at: ago(MIN), next_try_at: ago(-MIN) });
    assert.deepEqual([e.feature, e.event, e.waiting, e.failures, e.error], ['action-cards', 'alert.created.v1', 3, 2, 'boom']);
    assert.deepEqual(tidy('events', { kind: 'behind', subscriber: 'odd' }), { kind: 'behind', at: null, feature: 'odd', event: null, waiting: 0, failures: 0, error: null, next_try_at: null });
    assert.deepEqual(tidy('land', { kind: 'failed', customer: 'A', farm: 'F', field: null, parts: ['soil', 'x', 'terrain'] }).parts, ['soil', 'terrain']);
    assert.deepEqual(tidy('land', { kind: 'stuck', customer: 'A', farm: 'F', parts: 'soil' }).parts, []);
  });
  test('a report row says whether nothing has picked the schedule up', () => {
    assert.equal(tidy('reports', { kind: 'late', unclaimed: true }).unclaimed, true);
    for (const v of [false, null, undefined, 'true']) assert.equal(tidy('reports', { kind: 'late', unclaimed: v }).unclaimed, false);
  });
  test('a check or a kind that does not exist gives no row', () => {
    assert.equal(tidy('nope', { kind: 'failed' }), null); assert.equal(tidy('__proto__', { kind: 'failed' }), null);
    assert.equal(tidy('scans', { kind: 'open' }), null); assert.equal(tidy('scans', null), null);
  });
});
