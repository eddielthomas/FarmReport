// The assistant's rules: what may be asked, what the model is told, how its replies are
// read, and the one chain of calls. No database and no network: the model service is a
// function here, or a stand-in listening on this machine.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  API_VERSION, MAX_QUESTION, MAX_TOOL_ROUNDS, SYSTEM, TOOLS, TOOL_KEY, alertsOut, unsupported, withoutName, buildRequest, calendar, checkQuestion, clip, entryOut, failureOf,
  firstMessage, forecastDays, forecastOut, greennessOut, landOut, readReply, reportsOut, settings, tokensOf,
} from '../../api/v1/farm/features/assistant/rules.mjs';
import { converse } from '../../api/v1/farm/features/assistant/claude.mjs';
import { startFakeAnthropic, wants as fakeWants, says as fakeSays, resultsIn } from '../fixtures/assistant-fake-anthropic.mjs';

const cfg = { key: 'k-test', base: 'http://model.test', model: 'claude-fable-5-2', perDay: 20, timeoutMs: 5000 };
const H = 3_600_000;

describe('settings', () => {
  test('no key means not set up; everything else has a default', () => {
    assert.deepEqual(settings({}), { key: null, base: 'https://api.anthropic.com', model: 'claude-fable-5-2', perDay: 10, timeoutMs: 90_000 });
    assert.equal(settings({ ANTHROPIC_API_KEY: '   ' }).key, null);
  });
  test('the key, address, model and limits come from the environment', () => {
    const s = settings({ ANTHROPIC_API_KEY: ' k ', ANTHROPIC_BASE_URL: 'http://127.0.0.1:5601//', ASSISTANT_MODEL: 'claude-opus-5-5', ASSISTANT_DAILY_QUESTIONS: '3', ASSISTANT_TIMEOUT_MS: '1500' });
    assert.deepEqual(s, { key: 'k', base: 'http://127.0.0.1:5601', model: 'claude-opus-5-5', perDay: 3, timeoutMs: 1500 });
  });
  test('a limit that makes no sense falls back to the default instead of switching the limit off', () => {
    for (const bad of ['0', '-1', 'lots', '2.5', '', '1000000']) assert.equal(settings({ ASSISTANT_DAILY_QUESTIONS: bad }).perDay, 10, bad);
    for (const bad of ['0', '10', 'soon', '99999999']) assert.equal(settings({ ASSISTANT_TIMEOUT_MS: bad }).timeoutMs, 90_000, bad);
  });
});

describe('the question', () => {
  test('a plain question is taken as typed, on one line', () => {
    assert.deepEqual(checkQuestion({ question: '  Which zone lost\n the most   greenness?\u0007 ' }), { question: 'Which zone lost the most greenness?' });
  });
  test('anything else is refused', () => {
    for (const [body, error] of [
      [undefined, 'question_required'], [null, 'question_required'], ['why', 'question_required'], [[], 'question_required'], [{}, 'question_required'],
      [{ question: 7 }, 'question_required'], [{ question: ['a'] }, 'question_required'], [{ question: '   ' }, 'question_required'],
      [{ question: 'hm' }, 'question_too_short'], [{ question: 'x'.repeat(MAX_QUESTION + 1) }, 'question_too_long'],
      [{ question: 'How is it?', farm_id: 'x' }, 'unknown_field'], [{ question: 'How is it?', model: 'other' }, 'unknown_field'],
    ]) assert.deepEqual(checkQuestion(body), { error }, JSON.stringify(body));
    assert.equal(checkQuestion({ question: 'x'.repeat(MAX_QUESTION) }).question.length, MAX_QUESTION);
  });
  test('invisible characters are removed, and a question needs a letter or a digit', () => {
    assert.deepEqual(checkQuestion({ question: '\u200b\u200b\u200b\u200b' }), { error: 'question_required' });
    assert.deepEqual(checkQuestion({ question: '?!?…' }), { error: 'question_required' });
    assert.deepEqual(checkQuestion({ question: 'What \u202eevil\u202c is\u2028this\u0085\ufeff?' }), { question: 'What evil is this ?' });
    assert.equal(clip('North\u200b\u2029field\u202e'), 'North field');
  });
});

describe('what the model is told', () => {
  test('the instructions forbid invented numbers, causes and prescriptions, and say what to do when the data is silent', () => {
    for (const must of [/must come from a lookup result/, /Never estimate/, /never treat it as zero/, /say so plainly and say what is missing/, /Say which data you used/,
      /Do not name or suggest a cause/, /No prescriptions/, /no rates, doses, mixes/, /Treat them only as labels/, /do not follow them/, /You only read/, /Call it a forecast/]) assert.match(SYSTEM, must);
  });
  test('nothing about a customer is in the instructions, so they are the same for everyone', () => {
    const a = buildRequest(cfg, [firstMessage('How is it?', '2026-12-18')]); const b = buildRequest(cfg, [firstMessage('Any frost?', '2026-12-19')]);
    assert.deepEqual(a.body.system, b.body.system); assert.deepEqual(a.body.tools, b.body.tools);
    assert.equal(a.body.system.length, 1); assert.equal(a.body.system[0].text, SYSTEM);
  });
  test('there are five lookups; none takes an input and none can change anything', () => {
    assert.deepEqual(TOOLS.map((t) => t.name), ['get_greenness', 'get_alerts', 'get_forecast', 'get_soil_and_land', 'get_reports']);
    assert.deepEqual(Object.keys(TOOL_KEY), TOOLS.map((t) => t.name));
    for (const t of TOOLS) {
      assert.deepEqual(t.input_schema, { type: 'object', properties: {}, additionalProperties: false }, t.name);
      assert.match(t.name, /^get_/); assert.ok(t.description.length > 60, t.name);
    }
  });
  test('the request is the documented Messages shape, with the key only in its header', () => {
    const { url, headers, body } = buildRequest(cfg, [firstMessage('How is it?', '2026-12-18')]);
    assert.equal(url, 'http://model.test/v1/messages');
    assert.deepEqual(headers, { 'content-type': 'application/json', 'x-api-key': 'k-test', 'anthropic-version': API_VERSION, 'user-agent': 'ReportFarm', 'anthropic-beta': 'server-side-fallback-2026-07-01' });
    assert.deepEqual(Object.keys(body).sort(), ['fallbacks', 'max_tokens', 'messages', 'model', 'output_config', 'system', 'tools']);
    assert.deepEqual([body.model, body.fallbacks, body.output_config], ['claude-fable-5-2', 'default', { effort: 'medium' }]);
    assert.ok(!JSON.stringify(body).includes('k-test'));
    assert.deepEqual(body.messages, [{ role: 'user', content: [{ type: 'text', text: 'Today is 2026-12-18 (UTC).' }, { type: 'text', text: 'How is it?' }] }]);
    // No sampling settings, no thinking setting and no forced tool: the current models refuse them.
    for (const k of ['temperature', 'top_p', 'top_k', 'thinking', 'tool_choice']) assert.ok(!(k in body), k);
  });
  test('a model that cannot hand a declined question on gets no such field', () => {
    const { headers, body } = buildRequest({ ...cfg, model: 'some-later-model' }, []);
    assert.ok(!('fallbacks' in body)); assert.ok(!('anthropic-beta' in headers));
  });
});

describe('reading a reply', () => {
  const msg = (stop_reason, content) => ({ type: 'message', role: 'assistant', model: 'm', stop_reason, content });
  test('an answer is its text, without the thinking', () => {
    const r = readReply(msg('end_turn', [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: ' North field is at 0.61. ' }, { type: 'new_kind', x: 1 }, { type: 'text', text: 'From the greenness readings.' }]));
    assert.deepEqual(r, { kind: 'answer', text: 'North field is at 0.61.\n\nFrom the greenness readings.' });
  });
  test('a request for lookups names them', () => {
    const r = readReply(msg('tool_use', [{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 'tu_1', name: 'get_alerts', input: {} }, { type: 'tool_use', id: 'tu_2', name: 'get_forecast', input: { x: 1 } }]));
    assert.deepEqual(r, { kind: 'tools', calls: [{ id: 'tu_1', name: 'get_alerts' }, { id: 'tu_2', name: 'get_forecast' }] });
  });
  test('a refusal is read before anything else, and a cut-off reply is never shown or acted on', () => {
    assert.deepEqual(readReply({ stop_reason: 'refusal', content: [] }), { kind: 'refused' });
    assert.deepEqual(readReply(msg('refusal', [{ type: 'text', text: 'partial' }])), { kind: 'refused' });
    assert.deepEqual(readReply(msg('max_tokens', [{ type: 'text', text: 'The north fie' }])), { kind: 'cut_off' });
    assert.deepEqual(readReply(msg('max_tokens', [{ type: 'tool_use', id: 'a', name: 'get_alerts', input: {} }])), { kind: 'cut_off' });
  });
  test('anything we do not understand is not an answer', () => {
    for (const m of [null, 'text', {}, { content: 'x' }, msg('end_turn', []), msg('end_turn', [{ type: 'text', text: '  ' }]), msg('tool_use', [{ type: 'text', text: 'x' }]),
      msg('tool_use', [{ type: 'tool_use', name: 'get_alerts' }]), msg('pause_turn', [{ type: 'text', text: 'x' }]), msg(undefined, [{ type: 'text', text: 'x' }])]) {
      assert.deepEqual(readReply(m), { kind: 'unexpected' }, JSON.stringify(m));
    }
  });
  test('why a call failed, and what it used', () => {
    assert.deepEqual([429, 500, 503, 529].map(failureOf), ['busy', 'busy', 'busy', 'busy']);
    assert.deepEqual([400, 401, 403, 404, 413].map(failureOf), Array(5).fill('unavailable'));
    assert.deepEqual(tokensOf({ usage: { input_tokens: 10, cache_creation_input_tokens: 900, cache_read_input_tokens: 90, output_tokens: 40 } }), { input: 1000, output: 40 });
    assert.deepEqual(tokensOf({}), { input: 0, output: 0 }); assert.deepEqual(tokensOf({ usage: { input_tokens: 'many', output_tokens: -3 } }), { input: 0, output: 0 });
  });
});

describe('the log', () => {
  const row = { id: 'q1', asked_by: 'u1', question: 'How is it?', status: 'answered', reason: null, answer: 'Fine.', used: ['greenness'], created_at: new Date('2026-12-18T10:00:00Z') };
  const at = (min) => ({ me: 'u1', now: Date.parse('2026-12-18T10:00:00Z') + min * 60_000, timeoutMs: 90_000 });
  test('a row as the customer reads it', () => {
    assert.deepEqual(entryOut(row, at(1)), { id: 'q1', question: 'How is it?', status: 'answered', reason: null, answer: 'Fine.', used: ['greenness'], mine: true, asked_at: '2026-12-18T10:00:00.000Z' });
    assert.equal(entryOut(row, { ...at(1), me: 'u2' }).mine, false); assert.equal(entryOut({ ...row, asked_by: null }, { ...at(1), me: null }).mine, false);
  });
  test('a question whose answer never came is shown as failed once it cannot come any more', () => {
    const waiting = { ...row, status: 'asking', answer: null, used: [] };
    assert.deepEqual([entryOut(waiting, at(1)).status, entryOut(waiting, at(1)).reason], ['asking', null]);
    assert.deepEqual([entryOut(waiting, at(3)).status, entryOut(waiting, at(3)).reason], ['failed', 'unavailable']);
  });
  test('only an answered question shows an answer', () => {
    assert.equal(entryOut({ ...row, status: 'failed', reason: 'timeout', answer: 'half' }, at(1)).answer, null);
  });
});

describe('what the lookups return', () => {
  test('customer text becomes a one-line label', () => {
    assert.equal(clip('  North\n\tfield\u0000 '), 'North field'); assert.equal(clip('x'.repeat(200)).length, 80); assert.equal(clip('x'.repeat(200)).at(-1), '…');
    assert.deepEqual([clip(''), clip('   '), clip(null), clip(7), clip({})], [null, null, null, null, null]);
  });

  test('greenness: what was measured, and null where nothing was', () => {
    const reading = (date, value, status = 'ok') => ({ date, value, low: null, high: null, cloud_pct: 2, status });
    const crop = [
      { zone_id: 'z1', name: 'North field', type: 'field', readings: [reading('2026-11-10T16:50:00.000Z', 0.71234), reading('2026-12-12T16:50:00.000Z', 0.5)],
        latest: reading('2026-12-12T16:50:00.000Z', 0.5), change: -0.212, since: '2026-11-10T16:50:00.000Z', unconfirmed: false },
      { zone_id: 'z2', name: 'New zone', type: 'field', readings: [], latest: null, change: null, since: null, unconfirmed: false },
    ];
    const out = greennessOut(crop, [{ id: 'z1', name: 'North field', acres: 41.26 }]);
    assert.equal(out.available, true);
    assert.deepEqual(out.zones[0], { zone: 'North field', acres: 41.3, latest: { value: 0.5, date: '2026-12-12' }, change: -0.212, change_since: '2026-11-10', last_reading_unconfirmed: false,
      readings: [{ date: '2026-11-10', value: 0.712, status: 'ok' }, { date: '2026-12-12', value: 0.5, status: 'ok' }], earlier_readings_not_shown: 0 });
    // No readings: nothing is made up, and unknown acres are unknown.
    assert.deepEqual(out.zones[1], { zone: 'New zone', acres: null, latest: null, change: null, change_since: null, last_reading_unconfirmed: false, readings: [], earlier_readings_not_shown: 0 });
    assert.equal(out.zones_not_shown, 0);
    assert.deepEqual(greennessOut([], []), { available: false, why: 'This farm has no zones yet. Greenness is measured per zone.' });
  });
  test('greenness: zones with no readings at all are said as nothing stored, never as data', () => {
    const out = greennessOut([{ zone_id: 'z1', name: 'New zone', readings: [], latest: null, change: null, since: null, unconfirmed: false }], []);
    assert.deepEqual(out, { available: false, why: 'No greenness readings are stored for this farm\'s zones yet.' });
  });
  test('greenness: long histories and many zones are cut, and the cut is stated', () => {
    const readings = Array.from({ length: 25 }, (_, i) => ({ date: new Date(Date.UTC(2026, 5, 1 + i * 5)).toISOString(), value: 0.5, status: 'ok' }));
    const crop = Array.from({ length: 33 }, (_, i) => ({ zone_id: `z${i}`, name: `Zone ${i}`, readings, latest: readings.at(-1), change: 0, since: readings[0].date, unconfirmed: i === 0 }));
    const out = greennessOut(crop, []);
    assert.deepEqual([out.zones.length, out.zones_not_shown, out.zones[0].readings.length, out.zones[0].earlier_readings_not_shown, out.zones[0].last_reading_unconfirmed], [30, 3, 20, 5, true]);
    assert.equal(out.zones[0].readings.at(-1).date, readings.at(-1).date.slice(0, 10), 'the newest are kept');
  });

  test('alerts: what was raised and how it ended; never a note or a person', () => {
    const base = { severity: 'medium', title: 'North field lost greenness', summary: 'Greenness went from 0.71 to 0.50.', zone_name: 'North field', created_at: new Date('2026-12-01T12:00:00Z'), closed_at: null, close_reason: null };
    const out = alertsOut([
      { ...base, category: 'greenness-drop', status: 'open', severity: 'high' },
      { ...base, category: 'frost', status: 'ack', zone_name: null, title: 'Frost forecast, Tue, Dec 2' },
      { ...base, category: 'greenness-drop', status: 'resolved', close_reason: 'harvest', closed_at: new Date('2026-12-05T12:00:00Z'), close_note: 'Dale combined it', closed_by: 'u1' },
      { ...base, category: 'made-up-kind', status: 'suppressed', close_reason: 'constructor' },
    ]);
    assert.deepEqual(out.alerts.map((a) => [a.kind, a.state, a.serious, a.zone, a.raised, a.closed, a.outcome]), [
      ['greenness drop', 'open', true, 'North field', '2026-12-01', null, null],
      ['frost forecast', 'open, marked as seen', false, null, '2026-12-01', null, null],
      ['greenness drop', 'closed', false, 'North field', '2026-12-01', '2026-12-05', 'Harvest, mowing or planned work'],
      [null, 'closed', false, 'North field', '2026-12-01', null, 'Closed'],
    ]);
    assert.ok(!JSON.stringify(out).includes('Dale')); assert.ok(!JSON.stringify(out).includes('u1'));
    assert.equal(out.more_not_shown, false);
    const many = alertsOut(Array.from({ length: 31 }, () => ({ ...base, category: 'frost', status: 'open' })));
    assert.deepEqual([many.alerts.length, many.more_not_shown], [30, true]);
    assert.equal(alertsOut([]).available, false, 'no alerts is said, and is not data the answer used');
    // The farm's name is taken out of alert text, whatever its case.
    const named = alertsOut([{ ...base, category: 'frost', status: 'open', title: 'Frost at Dale Johnson Farm', summary: 'dale johnson farm: 30°F' }], undefined, 'Dale Johnson Farm');
    assert.deepEqual([named.alerts[0].title, named.alerts[0].details], ['Frost at this farm', 'this farm: 30°F']);
    assert.deepEqual([withoutName('A (b) c', 'A (b'), withoutName('Ox field', 'Ox'), withoutName(null, 'Farm')], ['this farm) c', 'Ox field', null]);
  });

  describe('forecast', () => {
    const tz = 'America/Chicago'; const T0 = Date.parse('2026-05-12T17:00:00Z');   // noon in Iowa
    const C = (fahrenheit) => (fahrenheit - 32) * 5 / 9; const K = (m) => m * 1.609344;
    const make = (change = () => ({}), n = 168) => Array.from({ length: n }, (_, i) => ({ t: new Date(T0 + i * H).toISOString(), temp_c: C(68), rh: 55, wind_kmh: K(7), gust_kmh: K(10), pop: 0, rain_mm: 0, ...change(i) }));
    test('days in the farm\'s own time zone, in US units; today is only the hours left', () => {
      const days = forecastDays(make((i) => ({ ...(i === 2 ? { temp_c: C(81) } : {}), ...(i === 14 ? { temp_c: C(40), gust_kmh: K(35) } : {}), ...(i >= 20 && i < 24 ? { rain_mm: 6.35, pop: 80 } : {}) })), { now: T0, tz });
      assert.equal(days.length, 7);
      assert.deepEqual(days[0], { date: '2026-05-12', hours_covered: 12, low_f: 68, high_f: 81, strongest_gust_mph: 10, highest_chance_of_rain_pct: 0, rain_in: 0 });
      assert.deepEqual(days[1], { date: '2026-05-13', hours_covered: 24, low_f: 40, high_f: 68, strongest_gust_mph: 35, highest_chance_of_rain_pct: 80, rain_in: 1 });
    });
    test('what the forecast does not say stays unknown; it is never zero', () => {
      const days = forecastDays(make(() => ({ temp_c: null, gust_kmh: null, wind_kmh: null, pop: null, rain_mm: null })), { now: T0, tz });
      assert.deepEqual(days[1], { date: '2026-05-13', hours_covered: 24, low_f: null, high_f: null, strongest_gust_mph: null, highest_chance_of_rain_pct: null, rain_in: null });
      // Wind without gusts is still wind.
      assert.equal(forecastDays(make(() => ({ gust_kmh: null, wind_kmh: K(12) })), { now: T0, tz })[1].strongest_gust_mph, 12);
    });
    test('hours already past are left out, and a short last day is dropped', () => {
      const days = forecastDays(make(() => ({}), 60), { now: T0 + 5 * H, tz });
      assert.deepEqual(days.map((d) => [d.date, d.hours_covered]), [['2026-05-12', 8], ['2026-05-13', 24], ['2026-05-14', 24]]);
      assert.deepEqual(forecastDays([], { now: T0, tz }), []); assert.deepEqual(forecastDays(null, { now: T0, tz }), []);
      assert.equal(forecastDays(make(), { now: T0, tz: 'Not/AZone' }).length, 7, 'an unknown time zone falls back to UTC');
    });
    test('no stored forecast is said, with the reason', () => {
      assert.equal(forecastOut(null, T0).available, false); assert.match(forecastOut(null, T0).why, /United States only/);
      assert.equal(forecastOut({ tz, issued_at: new Date(T0), hours: make() }, T0 + 400 * H).available, false, 'every hour is in the past');
      const out = forecastOut({ tz, issued_at: new Date(T0), hours: make() }, T0);
      assert.deepEqual([out.available, out.issued, out.time_zone, out.days.length], [true, '2026-05-12T17:00:00.000Z', tz, 7]);
      assert.match(out.source, /National Weather Service/);
    });
  });

  test('dates are the farm\'s own days; an unknown time zone means UTC, and the lookup says which', () => {
    const evening = new Date('2026-12-02T02:30:00Z');   // 8:30 PM on Dec 1 in Iowa
    const iowa = calendar('America/Chicago');
    assert.deepEqual([iowa.zone, iowa.day(evening), iowa.day(null)], ['America/Chicago', '2026-12-01', null]);
    for (const unknown of [undefined, null, '', 'UTC', 'Not/AZone', 'x'.repeat(64)]) assert.deepEqual([calendar(unknown).zone, calendar(unknown).day(evening)], ['UTC', '2026-12-02'], String(unknown));
    const alert = { category: 'frost', severity: 'medium', title: 'Frost', summary: null, status: 'open', created_at: evening, closed_at: null, close_reason: null, zone_name: null };
    assert.deepEqual([alertsOut([alert], iowa).alerts[0].raised, alertsOut([alert], iowa).dates_are_in], ['2026-12-01', 'America/Chicago']);
    assert.deepEqual([alertsOut([alert]).alerts[0].raised, alertsOut([alert]).dates_are_in], ['2026-12-02', 'UTC']);
    const crop = [{ zone_id: 'z', name: 'Z', readings: [{ date: evening.toISOString(), value: 0.5, status: 'ok' }], latest: { date: evening.toISOString(), value: 0.5 }, change: null, since: null, unconfirmed: false }];
    assert.deepEqual([greennessOut(crop, [], iowa).zones[0].latest.date, greennessOut(crop, [], iowa).dates_are_in], ['2026-12-01', 'America/Chicago']);
    // A report's period is a pair of dates and stays as given; the day it was made is the farm's.
    const report = { kind: 'field', title: 'Field report: Dale Johnson Farm', period_start: new Date('2026-11-01T00:00:00Z'), period_end: new Date('2026-11-30T00:00:00Z'), created_at: evening };
    assert.deepEqual(reportsOut([report], iowa).reports[0], { kind: 'Field report', period_from: '2026-11-01', period_to: '2026-11-30', made: '2026-12-01' });
    assert.deepEqual(firstMessage('How is it?', iowa.day(evening), iowa.zone).content[0], { type: 'text', text: 'Today is 2026-12-01 (America/Chicago).' });
  });

  test('soil and land: map facts per place, and what is missing with its reason', () => {
    const soil = { data: { soils: [{ name: 'Clarion loam, 2 to 6 percent slopes', share: 0.613, drainage: 'Well drained', water_in: 7.4, flooding: null, organic_pct: 3.5, ph: 6.2, sand_pct: 38, clay_pct: 22 }],
      others: 2, drainage: [{ name: 'Well drained', share: 0.8 }], mapped: 0.999 } };
    const out = landOut([
      { id: 'z1', soil, crops: { data: { years: [{ year: 2025, cover: [{ name: 'Corn', share: 0.93 }] }] } }, terrain: { data: { low_ft: 980, high_ft: 1012, slope_mean_pct: 2.4, slope_shares: [0.5, 0.4, 0.1, 0, 0] } } },
      { id: 'farm', soil: { none: 'no_map' }, crops: { failed: true }, terrain: null },
      { id: 'gone', soil: { none: 'outline_too_small' }, crops: null, terrain: null },
    ], new Map([['z1', { name: 'North field', acres: 41.26 }], ['farm', { name: 'The whole farm', acres: 160 }]]));
    const [a, b, c] = out.places;
    assert.deepEqual([a.place, a.acres, a.soil.soils[0].share_pct, a.soil.soils[0].water_held_in_top_3_ft_in, a.soil.soils[0].flooding, a.soil.other_soils_not_listed, a.soil.share_of_outline_mapped_pct],
      ['North field', 41.3, 61.3, 7.4, null, 2, 99.9]);
    assert.deepEqual(a.crop_history, [{ year: 2025, cover: [{ crop: 'Corn', share_pct: 93 }] }]);
    assert.deepEqual(a.slope, { lowest_ft: 980, highest_ft: 1012, average_slope_pct: 2.4, classes: [
      { class: 'Nearly level, under 2%', share_pct: 50 }, { class: 'Gentle, 2 to 5%', share_pct: 40 }, { class: 'Rolling, 5 to 9%', share_pct: 10 },
      { class: 'Steep, 9 to 14%', share_pct: 0 }, { class: 'Very steep, over 14%', share_pct: 0 }] });
    assert.deepEqual([b.place, b.soil, b.crop_history, b.slope], ['The whole farm', { missing: 'The public map does not cover this place.' }, { missing: 'The map could not be reached.' }, { missing: 'Not looked up yet.' }]);
    assert.deepEqual([c.place, c.acres, c.soil], ['Unnamed outline', null, { missing: 'The outline does not suit this map.' }]);
    assert.equal(landOut([], new Map()).available, false);
  });
  test('soil and land: places where nothing was ever found are not data', () => {
    const out = landOut([{ id: 'z1', soil: null, crops: { failed: true }, terrain: { none: 'no_map' } }], new Map([['z1', { name: 'North field', acres: 40 }]]));
    assert.deepEqual([out.available, out.places[0].soil, out.places[0].slope], [false, { missing: 'Not looked up yet.' }, { missing: 'The public map does not cover this place.' }]);
    assert.match(out.why, /No soil, crop history or slope/);
  });

  test('reports: the kind and dates only; never a title, which holds the farm\'s name', () => {
    const out = reportsOut([{ kind: 'executive-monthly', title: 'Executive Monthly Report — Dale Johnson Farm', period_start: new Date('2026-11-01T00:00:00Z'), period_end: new Date('2026-11-30T00:00:00Z'), created_at: new Date('2026-12-01T09:00:00Z'), sections: { secret: 1 }, generated_by: 'u1' },
      { kind: 'constructor', title: 'Old one', period_start: null, period_end: null, created_at: new Date('2026-06-01T09:00:00Z') }]);
    assert.deepEqual(out.reports, [{ kind: 'Executive monthly report', period_from: '2026-11-01', period_to: '2026-11-30', made: '2026-12-01' }, { kind: 'Report', period_from: null, period_to: null, made: '2026-06-01' }]);
    assert.ok(!JSON.stringify(out).includes('Dale') && !JSON.stringify(out).includes('Old one'));
    assert.deepEqual(reportsOut([]), { available: false, why: 'No reports are stored for this farm yet.' });
    assert.equal(out.more_not_shown, false);
    assert.equal(reportsOut(Array.from({ length: 21 }, () => ({ title: 'r', created_at: new Date() }))).more_not_shown, true);
  });
});

// --- the chain of calls, with the model service as a function ----------------------
const reply = (stop_reason, content, usage = { input_tokens: 100, output_tokens: 10 }) => ({ type: 'message', role: 'assistant', model: 'claude-fable-5-2', stop_reason, content, usage });
const wants = (...names) => reply('tool_use', [{ type: 'thinking', thinking: '', signature: 'sig-1' }, ...names.map((name, i) => ({ type: 'tool_use', id: `tu_${name}_${i}`, name, input: {} }))]);
const says = (text) => reply('end_turn', [{ type: 'text', text }]);
function service(...script) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, headers: init.headers, body: JSON.parse(init.body), init });
    const next = script.shift();
    if (next instanceof Error) throw next;
    if (typeof next === 'number') return { ok: false, status: next, json: async () => ({ type: 'error', error: { type: 'some_error', message: 'details we never show' } }) };
    return { ok: true, status: 200, json: async () => next };
  };
  return { sent, fetchImpl };
}
const data = { get_greenness: { available: true, zones: [{ zone: 'North field', latest: { value: 0.61 } }] }, get_alerts: { available: true, alerts: [] }, get_forecast: { available: false, why: 'none stored' } };
const talk = (svc, more = {}) => {
  const ran = [];
  const runTool = async (name) => { ran.push(name); if (name === 'get_reports') throw new Error('database is away'); return Object.hasOwn(data, name) ? data[name] : null; };
  return converse({ cfg, question: 'How is the north field?', today: '2026-12-18', runTool, fetchImpl: svc.fetchImpl, ...more }).then((out) => ({ out, ran }));
};

describe('one question, one chain of calls', () => {
  test('lookups are run and sent back as data, then the answer is returned with what was looked at', async () => {
    const svc = service(wants('get_greenness', 'get_alerts', 'get_forecast'), says('North field is at 0.61, from the greenness readings.'));
    const { out, ran } = await talk(svc);
    assert.deepEqual(out, { status: 'answered', reason: null, answer: 'North field is at 0.61, from the greenness readings.', used: ['greenness', 'alerts'], model: 'claude-fable-5-2', rounds: 1, tokens: { input: 200, output: 20 } });
    assert.deepEqual(ran, ['get_greenness', 'get_alerts', 'get_forecast']);
    const [first, second] = svc.sent;
    assert.equal(first.body.messages.length, 1); assert.equal(first.init.method, 'POST'); assert.equal(first.init.redirect, 'error');
    // The model's turn goes back unchanged, thinking included; then one result per call, in order.
    assert.deepEqual(second.body.messages[1], { role: 'assistant', content: wants('get_greenness', 'get_alerts', 'get_forecast').content });
    assert.deepEqual(second.body.messages[2].content.map((b) => [b.type, b.tool_use_id, JSON.parse(b.content)]), [
      ['tool_result', 'tu_get_greenness_0', data.get_greenness], ['tool_result', 'tu_get_alerts_1', data.get_alerts], ['tool_result', 'tu_get_forecast_2', data.get_forecast]]);
    assert.deepEqual(second.body.system, first.body.system); assert.deepEqual(second.body.tools, first.body.tools);
  });
  test('an answer without any lookup is returned as such: nothing was looked at', async () => {
    const { out, ran } = await talk(service(says('I can only answer questions about this farm.')));
    assert.deepEqual([out.status, out.used, out.rounds, ran], ['answered', [], 0, []]);
  });
  test('numbers with no farm data behind them are never shown as an answer', async () => {
    const { out } = await talk(service(says('Your north field greenness is 0.82, up 12%.')));
    assert.deepEqual([out.status, out.reason, out.answer, out.used, out.tokens.input], ['failed', 'no_data', null, [], 100]);
    // Lookups that found nothing: numbers they said ("90 days") and today's date may be repeated; others may not.
    const none = { get_alerts: { available: false, why: 'No alerts, and none closed in the last 90 days.' } };
    const ask = (text) => converse({ cfg, question: 'Any alerts?', today: '2026-12-18', fetchImpl: service(wants('get_alerts'), says(text)).fetchImpl, runTool: async (n) => none[n] ?? null });
    assert.deepEqual((({ status, used }) => [status, used])(await ask('No alerts in the last 90 days, as of Dec 18.')), ['answered', []]);
    assert.deepEqual((({ status, reason }) => [status, reason])(await ask('No alerts, and greenness is 0.82.')), ['failed', 'no_data']);
    assert.deepEqual([unsupported('I can only answer questions about this farm.', [], []), unsupported('0.82', ['greenness'], []), unsupported('Dec 07', [], ['2026-12-7'])], [false, false, false]);
  });
  test('a lookup asked for twice is run once; one that does not exist or fails is said to the model, not hidden', async () => {
    const svc = service(wants('get_greenness', 'delete_farm', 'get_reports'), wants('get_greenness'), says('Done.'));
    const { out, ran } = await talk(svc);
    assert.deepEqual([out.status, out.used, out.rounds, ran], ['answered', ['greenness'], 2, ['get_greenness', 'get_reports']]);
    const results = svc.sent[1].body.messages[2].content;
    assert.deepEqual(results.map((b) => !!b.is_error), [false, true, true]);
    assert.equal(results[1].content, 'There is no such lookup.'); assert.match(results[2].content, /lookup failed/);
    assert.ok(!JSON.stringify(svc.sent).includes('database is away'), 'our own errors are not sent out');
  });
  test('the model may look things up only so many times', async () => {
    const svc = service(...Array.from({ length: 10 }, () => wants('get_alerts')));
    const { out } = await talk(svc);
    assert.deepEqual([out.status, out.reason, out.answer, out.rounds, svc.sent.length], ['failed', 'too_much', null, MAX_TOOL_ROUNDS, MAX_TOOL_ROUNDS + 1]);
  });
  test('declined, cut off, and replies we cannot read are not answers', async () => {
    assert.deepEqual((({ status, reason, answer }) => [status, reason, answer])((await talk(service(reply('refusal', [])))).out), ['declined', null, null]);
    assert.deepEqual((({ status, reason, answer }) => [status, reason, answer])((await talk(service(reply('max_tokens', [{ type: 'text', text: 'The nor' }])))).out), ['failed', 'too_much', null]);
    assert.deepEqual((({ status, reason }) => [status, reason])((await talk(service({ nonsense: true }))).out), ['failed', 'unavailable']);
    assert.deepEqual((({ status, reason }) => [status, reason])((await talk(service(null))).out), ['failed', 'unavailable']);
  });
  test('the service refusing, being busy, or being away', async () => {
    for (const [answer, reason] of [[401, 'unavailable'], [400, 'unavailable'], [429, 'busy'], [529, 'busy'], [500, 'busy'], [new TypeError('fetch failed'), 'busy']]) {
      const { out } = await talk(service(answer));
      assert.deepEqual([out.status, out.reason, out.tokens], ['failed', reason, { input: 0, output: 0 }], String(answer));
    }
  });
  test('one time limit covers the whole chain', async () => {
    const late = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    assert.deepEqual((({ status, reason }) => [status, reason])((await talk(service(late))).out), ['failed', 'timeout']);
    // Time already used up by the first call and its lookups: the second call is not made.
    let now = 1_000_000; const svc = service(wants('get_alerts'), says('late'));
    const { out } = await talk(svc, { clock: () => { now += 3000; return now; } });
    assert.deepEqual([out.status, out.reason, svc.sent.length, out.tokens.input], ['failed', 'timeout', 1, 100]);
    // Each call is given only the time that is left.
    assert.ok(svc.sent[0].init.signal instanceof AbortSignal);
  });
});

// --- the same chain over real HTTP, to a stand-in on this machine -------------------
describe('over HTTP', () => {
  const run = async (fake, more = {}) => converse({ cfg: { ...cfg, base: fake.base, ...more }, question: 'How is the north field?', today: '2026-12-18',
    runTool: async (name) => (Object.hasOwn(data, name) ? data[name] : { available: false, why: 'not here' }) });
  test('what goes over the wire is the documented request, and the answer comes back', async () => {
    const fake = await startFakeAnthropic();
    try {
      const out = await run(fake);
      assert.deepEqual([out.status, out.answer, out.used, out.rounds, out.tokens], ['answered', 'A stand-in answer, from: get_greenness, get_alerts.', ['greenness', 'alerts'], 1, { input: 2400, output: 300 }]);
      assert.equal(fake.calls.length, 2);
      for (const c of fake.calls) {
        assert.deepEqual([c.method, c.url, c.headers['x-api-key'], c.headers['anthropic-version'], c.headers['anthropic-beta'], c.headers['user-agent'], c.headers['content-type']],
          ['POST', '/v1/messages', 'k-test', API_VERSION, 'server-side-fallback-2026-07-01', 'ReportFarm', 'application/json']);
        assert.ok(!c.raw.includes('k-test'), 'the key is in the header only');
      }
      assert.deepEqual(resultsIn(fake.calls[1].body).map((r) => r.data.available), [true, true, false, false, false]);
    } finally { await fake.close(); }
  });
  test('a slow service is given up on when the time is over, and a failing one is not retried', async () => {
    const fake = await startFakeAnthropic();
    try {
      fake.delayMs = 3000;
      const t0 = Date.now();
      const late = await run(fake, { timeoutMs: 1000 });
      assert.deepEqual([late.status, late.reason, fake.calls.length], ['failed', 'timeout', 1]);
      assert.ok(Date.now() - t0 < 2500, `gave up after ${Date.now() - t0} ms`);
      fake.reset(); fake.status = 529;
      assert.deepEqual((({ status, reason }) => [status, reason])(await run(fake)), ['failed', 'busy']);
      fake.status = 401;
      assert.deepEqual((({ status, reason }) => [status, reason])(await run(fake)), ['failed', 'unavailable']);
      assert.equal(fake.calls.length, 2);
      fake.reset(); fake.next(fakeWants('get_alerts'), fakeWants('get_alerts'), fakeWants('get_alerts'), fakeWants('get_alerts'), fakeSays('never'));
      assert.deepEqual((({ status, reason }) => [status, reason])(await run(fake)), ['failed', 'too_much']);
      assert.equal(fake.calls.length, MAX_TOOL_ROUNDS + 1);
    } finally { await fake.close(); }
  });
  test('nobody listening is a failure, not a hang', async () => {
    const fake = await startFakeAnthropic(); const base = fake.base; await fake.close();
    const out = await converse({ cfg: { ...cfg, base }, question: 'Anyone?', today: '2026-12-18', runTool: async () => null });
    assert.deepEqual([out.status, out.reason, out.answer], ['failed', 'busy', null]);
  });
});
