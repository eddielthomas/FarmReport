// Canal and grade watch: the rules that decide, with made-up records only.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  LABEL, CAVEAT, GROUND_SIGMA, LIMITS, cleanPath, pathFromTwin, cleanSection, cleanStructure, cleanSurvey, cleanBalance, cleanPlan,
  checkedGround, groundEvidence, surveyEvidence, balanceView, deliveryEvidence, sectionVerdict, rankSections, summary, day,
} from '../../api/v1/farm/features/canal-watch/rules.mjs';
import { pageView, recordsView } from '../../api/v1/farm/features/canal-watch/view.mjs';

const NOW = Date.parse('2026-12-29T12:00:00Z');
const LINE = { type: 'LineString', coordinates: [[-93.5, 42.0], [-93.49, 42.0], [-93.48, 42.001]] };
const D1 = 'a'.repeat(64); const D2 = 'b'.repeat(64);
const est = (value, uncertainty = 1, over = {}) => ({ value, uncertainty, maturity: 'QUALIFIED', origin: 'observed', source_digest: D1, local_day: '2026-12-01', ...over });
const place = (name, row) => ({ zone_id: `z-${name}`, zone_name: name, length_ft: 500, ground: checkedGround(row) });
const pt = (label, on, elevation_ft, accuracy_ft = 0.05, over = {}) => ({ point_label: label, measured: 'bed', source: 'survey', datum: 'NAVD 88', surveyed_on: on, elevation_ft, accuracy_ft, ...over });
const bal = (from_day, to_day, inflow_af, outflow_af, taken_out_af = 0, over = {}) => ({ from_day, to_day, inflow_af, outflow_af, taken_out_af, in_accuracy_pct: 5, out_accuracy_pct: 5, taken_out_accuracy_pct: 5, ...over });
const NONE = { ground: { state: 'none', observation: 'x' }, survey: { state: 'none', observation: 'x' }, delivery: { state: 'none', observation: 'x' } };

// Words a customer must never be shown here (RF2 board row 10; task: "never 'the grade has changed', never 'seepage here'").
const FORBIDDEN = /seep|leak|grade (has )?changed|changed grade|unsafe|safety|failing|failure|lost water|water loss|wasted/i;
const allText = (v) => JSON.stringify(v);

describe('what may be typed in', () => {
  test('a line is GeoJSON LineString (or a Feature holding one), in range, at most 200 km', () => {
    assert.deepEqual(cleanPath(LINE).value.coordinates.length, 3);
    assert.ok(cleanPath({ type: 'Feature', geometry: LINE, properties: {} }).value);
    assert.equal(cleanPath({ type: 'LineString', coordinates: [[-93.5, 42, 300], [-93.4, 42]] }).value.coordinates[0].length, 2, 'height dropped');
    for (const bad of [null, {}, { type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[1, 2]] },
      { type: 'LineString', coordinates: [[1, 2], [1, 2]] }, { type: 'LineString', coordinates: [[181, 0], [0, 0]] },
      { type: 'LineString', coordinates: [[0, 91], [0, 0]] }, { type: 'LineString', coordinates: [['1', 2], [3, 4]] }]) {
      assert.equal(cleanPath(bad).error, 'invalid_path', JSON.stringify(bad));
    }
    assert.equal(cleanPath({ type: 'LineString', coordinates: [[-100, 40], [-97, 40]] }).error, 'path_too_long');
    const many = Array.from({ length: LIMITS.pathPoints + 1 }, (_, i) => [-93 + i * 1e-6, 42]);
    assert.equal(cleanPath({ type: 'LineString', coordinates: many }).error, 'invalid_path');
  });
  test('a Studio line copies; anything else drawn in the Studio is not a line', () => {
    assert.ok(pathFromTwin({ type: 'polyline', points: LINE.coordinates }).value);
    assert.equal(pathFromTwin({ type: 'polygon', ring: LINE.coordinates }).error, 'not_a_line');
    assert.equal(pathFromTwin(null).error, 'not_a_line');
  });
  test('a section needs a name and a kind; a line or a Studio line, not both; a change needs something to change', () => {
    assert.deepEqual(cleanSection({ name: '  Lateral   4 ', kind: 'lateral' }).value, { name: 'Lateral 4', kind: 'lateral', lining: 'unknown', note: null });
    assert.equal(cleanSection({ name: '', kind: 'canal' }).error, 'invalid_name');
    assert.equal(cleanSection({ name: 'x'.repeat(81), kind: 'canal' }).error, 'invalid_name');
    assert.equal(cleanSection({ name: 'A\u0000', kind: 'canal' }).error, 'invalid_name');
    assert.equal(cleanSection({ name: 'A', kind: 'river' }).error, 'invalid_kind');
    assert.equal(cleanSection({ name: 'A', kind: 'canal', lining: 'gold' }).error, 'invalid_lining');
    assert.equal(cleanSection({ name: 'A', kind: 'canal', path: LINE, from_twin: 'row-1' }).error, 'path_or_twin');
    assert.equal(cleanSection({ name: 'A', kind: 'canal', from_twin: 'Not An Id!' }).error, 'invalid_twin');
    assert.equal(cleanSection({ name: 'A', kind: 'canal', path: null }).error, 'invalid_path', 'a new section is given a line or none');
    assert.deepEqual(cleanSection({ path: null }, { partial: true }).value, { path: null });
    assert.equal(cleanSection({}, { partial: true }).error, 'nothing_to_change');
    assert.equal(cleanSection([], {}).error, 'invalid_body');
  });
  test('a structure, an elevation, a balance and a plan are checked for type, range and length', () => {
    assert.ok(cleanStructure({ name: 'Check 2', kind: 'check', station_ft: 1250 }).value);
    assert.equal(cleanStructure({ name: 'Check 2', kind: 'dam' }).error, 'invalid_kind');
    assert.equal(cleanStructure({ name: 'Check 2', kind: 'check', station_ft: -1 }).error, 'invalid_station');
    assert.equal(cleanStructure({ name: 'Check 2', kind: 'check', section_id: 'nope' }).error, 'invalid_section');

    const survey = { point_label: 'Sta 12+50', measured: 'bed', source: 'survey', elevation_ft: 4321.25, accuracy_ft: 0.05, datum: 'NAVD 88', surveyed_on: '2026-10-02' };
    assert.equal(cleanSurvey(survey, NOW).value.accuracy_ft, 0.05);
    assert.equal(cleanSurvey({ ...survey, accuracy_ft: undefined }, NOW).value.accuracy_ft, null, 'no stated accuracy stays missing');
    assert.equal(cleanSurvey({ ...survey, accuracy_ft: 0 }, NOW).error, 'invalid_accuracy', 'zero accuracy is not an accuracy');
    assert.equal(cleanSurvey({ ...survey, elevation_ft: '4321' }, NOW).error, 'invalid_elevation');
    assert.equal(cleanSurvey({ ...survey, surveyed_on: '2027-02-01' }, NOW).error, 'invalid_date', 'not in the future');
    assert.equal(cleanSurvey({ ...survey, surveyed_on: '2026-02-30' }, NOW).error, 'invalid_date');
    assert.equal(cleanSurvey({ ...survey, measured: 'sky' }, NOW).error, 'invalid_measured');
    assert.equal(cleanSurvey({ ...survey, source: 'guess' }, NOW).error, 'invalid_source');
    assert.equal(cleanSurvey({ ...survey, datum: '' }, NOW).error, 'invalid_datum');

    const b = { from_day: '2026-06-01', to_day: '2026-06-30', inflow_af: 120, outflow_af: 90, taken_out_af: null, in_accuracy_pct: 5, out_accuracy_pct: 5 };
    assert.equal(cleanBalance(b, NOW).value.taken_out_af, null, 'not recorded stays null, never zero');
    assert.equal(cleanBalance({ ...b, taken_out_af: 0 }, NOW).value.taken_out_af, 0, 'a real zero stays zero');
    assert.equal(cleanBalance({ ...b, to_day: '2026-05-01' }, NOW).error, 'invalid_period');
    assert.equal(cleanBalance({ ...b, to_day: '2027-06-02', from_day: '2026-01-01' }, NOW).error, 'invalid_period');
    assert.equal(cleanBalance({ ...b, inflow_af: -1 }, NOW).error, 'invalid_inflow');
    assert.equal(cleanBalance({ ...b, out_accuracy_pct: 0 }, NOW).error, 'invalid_accuracy');
    assert.equal(cleanBalance({ ...b, in_structure_id: 'x' }, NOW).error, 'invalid_structure');

    assert.deepEqual(cleanPlan({}, NOW).value, { due_day: null });
    assert.equal(cleanPlan({ due_day: '2026-12-31' }, NOW).value.due_day, '2026-12-31');
    assert.equal(cleanPlan({ due_day: '2026-01-01' }, NOW).error, 'invalid_due_day');
    assert.equal(day('2026-13-01').error, true);
  });
});

describe('ground movement along a section', () => {
  test('only qualified figures with an uncertainty count; the three-sigma mark includes its edge', () => {
    assert.equal(checkedGround(undefined).state, 'none');
    assert.equal(checkedGround(est(null)).reason, 'no_data');
    assert.equal(checkedGround(est(6, 1, { maturity: 'RESEARCH_PREVIEW' })).reason, 'not_qualified');
    assert.equal(checkedGround(est(6, null)).reason, 'not_qualified');
    assert.equal(checkedGround(est(3, 1)).beyond, true);
    assert.equal(checkedGround(est(-2.99, 1)).beyond, false);
    assert.equal(checkedGround(est(0.3, 0.1)).beyond, true, 'no floating-point dust at the edge');
    assert.equal(GROUND_SIGMA, 3);
  });
  test('one figure beyond the mark is never enough on its own, however quiet the place beside it', () => {
    const g = groundEvidence([place('North', est(10)), place('South', est(0.5))], { hasPath: true });
    assert.equal(g.state, 'one_place');
    assert.match(g.observation, /One figure alone is never used/);
    assert.equal(groundEvidence([place('North', est(10))], { hasPath: true }).state, 'one_place');
  });
  test('two places beyond the mark count, whatever their sign or export', () => {
    const g = groundEvidence([place('North', est(4)), place('South', est(-5, 1, { source_digest: D2 }))], { hasPath: true });
    assert.equal(g.state, 'counted');
    assert.match(g.observation, /two places/);
    assert.match(g.observation, /North \+0\.16 in/);
    assert.match(g.observation, /line of sight, not straight up or down/);
    assert.equal(g.newest, '2026-12-01');
  });
  test('a difference between two places is not used: each must pass the mark on its own', () => {
    // 2.5 and -2.5, sigma 1: 5 apart, but neither at three times its own uncertainty.
    assert.equal(groundEvidence([place('North', est(2.5)), place('South', est(-2.5))], { hasPath: true }).state, 'within');
  });
  test('no line, no figure, or not in the plan: nothing is counted and the words say why', () => {
    assert.equal(groundEvidence([], { hasPath: false }).state, 'no_path');
    assert.equal(groundEvidence([], { hasPath: true }).state, 'none');
    assert.equal(groundEvidence([place('North', undefined)], { hasPath: true }).state, 'none');
    assert.equal(groundEvidence([place('North', est(9)), place('South', est(9))], { hasPath: true, access: 'not_in_plan' }).state, 'not_in_plan');
  });
});

describe('survey elevations', () => {
  test('the two newest records of a point differing beyond their accuracies added together count', () => {
    const s = surveyEvidence([pt('Sta 1', '2024-03-03', 100.00), pt('sta  1', '2026-10-02', 100.20)]);
    assert.equal(s.state, 'counted', 'same point, whatever the case or spacing of its name');
    assert.match(s.observation, /0\.20 ft apart, more than the 0\.10 ft/);
    assert.equal(s.newest, '2026-10-02');
  });
  test('exactly at the allowance is not beyond it; older history is not compared', () => {
    assert.equal(surveyEvidence([pt('A', '2024-03-03', 100.0), pt('A', '2026-10-02', 100.1)]).state, 'within');
    const old = surveyEvidence([pt('A', '2010-01-01', 90), pt('A', '2024-03-03', 100.0), pt('A', '2026-10-02', 100.02)]);
    assert.equal(old.state, 'within', 'the 2010 record is history');
  });
  test('no stated accuracy, a different datum or a different thing measured: not compared', () => {
    assert.equal(surveyEvidence([pt('A', '2024-03-03', 100, null), pt('A', '2026-10-02', 105)]).state, 'not_compared');
    assert.equal(surveyEvidence([pt('A', '2024-03-03', 100), pt('A', '2026-10-02', 105, 0.05, { datum: 'Local BM 7' })]).state, 'not_compared');
    assert.equal(surveyEvidence([pt('A', '2024-03-03', 100), pt('A', '2026-10-02', 105, 0.05, { measured: 'bank' })]).state, 'not_compared');
    assert.equal(surveyEvidence([]).state, 'none');
  });
  test('a survey against the design drawing of the same point is compared too', () => {
    const s = surveyEvidence([pt('A', '1998-05-01', 100, 0.1, { source: 'design' }), pt('A', '2026-10-02', 100.5)]);
    assert.equal(s.state, 'counted');
    assert.match(s.observation, /design or as-built drawing/);
    assert.equal(s.newest_survey, '2026-10-02', 'a drawing is not a survey');
  });
});

describe('water balances', () => {
  test('water not accounted for beyond every stated accuracy added up', () => {
    // 100 in, 70 out, 10 taken out: 20 not accounted for; band 5 + 3.5 + 0.5 = 9.
    const v = balanceView(bal('2026-06-01', '2026-06-30', 100, 70, 10));
    assert.deepEqual([v.state, v.unexplained_af, v.band_af, v.share_of_inflow], ['loss_beyond', 20, 9, 0.2]);
    assert.equal(balanceView(bal('2026-06-01', '2026-06-30', 100, 92, 0)).state, 'within');
    assert.equal(balanceView(bal('2026-06-01', '2026-06-30', 100, 120, 0)).state, 'gain_beyond');
  });
  test('missing is never zero: no water-taken-out figure, or a missing accuracy, cannot be judged', () => {
    const a = balanceView(bal('2026-06-01', '2026-06-30', 100, 50, null));
    assert.deepEqual([a.state, a.why, a.unexplained_af, a.band_af], ['not_judged', 'taken_out_not_recorded', null, null]);
    assert.equal(balanceView(bal('2026-06-01', '2026-06-30', 100, 50, 0, { in_accuracy_pct: null })).why, 'accuracy_not_recorded');
    assert.equal(balanceView(bal('2026-06-01', '2026-06-30', 100, 50, 10, { taken_out_accuracy_pct: null })).why, 'accuracy_not_recorded');
    assert.equal(balanceView(bal('2026-06-01', '2026-06-30', 100, 50, 0, { taken_out_accuracy_pct: null })).state, 'loss_beyond', 'nothing taken out needs no accuracy');
  });
  test('one period is never enough; two separate periods count; overlapping periods are one', () => {
    const one = deliveryEvidence([bal('2026-06-01', '2026-06-30', 100, 70)]);
    assert.equal(one.state, 'one_period');
    assert.match(one.observation, /A second, separate period is needed/);
    const two = deliveryEvidence([bal('2026-06-01', '2026-06-30', 100, 70), bal('2026-07-01', '2026-07-31', 100, 72)]);
    assert.equal(two.state, 'counted');
    assert.match(two.observation, /two separate periods/);
    assert.equal(two.newest, '2026-07-31');
    const overlap = deliveryEvidence([bal('2026-06-01', '2026-06-30', 100, 70), bal('2026-06-15', '2026-07-15', 100, 70)]);
    assert.equal(overlap.state, 'one_period');
    assert.equal(deliveryEvidence([bal('2026-06-01', '2026-06-30', 100, 95)]).state, 'no_loss');
    assert.match(deliveryEvidence([bal('2026-06-01', '2026-06-30', 100, 130)]).observation, /check the measuring points/);
    assert.equal(deliveryEvidence([bal('2026-06-01', '2026-06-30', 100, 50, null)]).state, 'not_judged');
    assert.equal(deliveryEvidence([]).state, 'none');
  });
});

describe('one section, and the order', () => {
  const counted = {
    ground: groundEvidence([place('North', est(4)), place('South', est(-5))], { hasPath: true }),
    survey: surveyEvidence([pt('A', '2024-03-03', 100), pt('A', '2026-10-02', 100.5)]),
    delivery: deliveryEvidence([bal('2026-06-01', '2026-06-30', 100, 70), bal('2026-07-01', '2026-07-31', 100, 70)]),
  };
  test('nothing that can be judged: the section is not placed (abstain)', () => {
    const v = sectionVerdict(NONE);
    assert.equal(v.state, 'abstain');
    assert.equal(v.observation, undefined);
    assert.match(v.note, /Not enough to place this section/);
  });
  test('judged but nothing passes a mark: no signal, and not an all-clear', () => {
    const v = sectionVerdict({ ...NONE, survey: surveyEvidence([pt('A', '2024-03-03', 100), pt('A', '2026-10-02', 100.01)]) });
    assert.equal(v.state, 'no_signal');
    assert.match(v.note, /not an all-clear/);
    assert.equal(sectionVerdict({ ...NONE, ground: groundEvidence([place('N', est(9))], { hasPath: true }) }).state, 'no_signal', 'one ground figure alone');
    assert.equal(sectionVerdict({ ...NONE, delivery: deliveryEvidence([bal('2026-06-01', '2026-06-30', 100, 70)]) }).state, 'no_signal', 'one balance period alone');
  });
  test('a ranked section has the full frame: seen, suggested, other explanations, age, support, next check', () => {
    const v = sectionVerdict({ ...counted, structures: [{ kind: 'check' }, { kind: 'turnout' }, { kind: 'turnout' }] });
    assert.equal(v.state, 'ranked');
    assert.deepEqual(v.families, ['ground', 'survey', 'delivery']);
    assert.match(v.inference, /Suggested for an early survey: three kinds of record/);
    assert.match(v.inference, /not a finding/);
    assert.match(v.nextCheck, /^Survey this section/);
    assert.match(v.nextCheck, /1 check, 2 turnouts/);
    assert.match(v.support, /do not make the reason surer/);
    assert.ok(v.alternatives.length >= 10);
    assert.equal(v.provisional, true);
    assert.equal(v.observedAt, '2026-12-01', 'the newest record that counted');
  });
  test('the words never say the grade changed, never name seepage or leaks, never speak of safety', () => {
    const shown = [
      LABEL, CAVEAT, sectionVerdict({ ...counted }), sectionVerdict(NONE),
      sectionVerdict({ ...NONE, delivery: deliveryEvidence([bal('2026-06-01', '2026-06-30', 100, 70)]) }),
      groundEvidence([place('North', est(2.5)), place('South', est(-2.5))], { hasPath: true }),
      deliveryEvidence([bal('2026-06-01', '2026-06-30', 100, 130)]), summary([]),
    ];
    assert.doesNotMatch(allText(shown), FORBIDDEN);
    assert.equal(LABEL.text, 'Needs checking before use');
  });
  test('order: more kinds first, then never surveyed, then surveyed longest ago, then name; then no signal, then not placed', () => {
    const v = (families) => ({ state: 'ranked', families });
    const list = rankSections([
      { id: '1', name: 'Zed', verdict: { state: 'abstain', families: [] } },
      { id: '2', name: 'Bravo', newest_survey: '2020-01-01', verdict: v(['survey']) },
      { id: '3', name: 'Alpha', newest_survey: '2025-01-01', verdict: v(['survey']) },
      { id: '4', name: 'Charlie', newest_survey: null, verdict: v(['delivery']) },
      { id: '5', name: 'Delta', newest_survey: '2026-01-01', verdict: v(['survey', 'delivery']) },
      { id: '6', name: 'Echo', verdict: { state: 'no_signal', families: [] } },
    ]);
    assert.deepEqual(list.map((s) => s.name), ['Delta', 'Charlie', 'Bravo', 'Alpha', 'Echo', 'Zed']);
    assert.deepEqual(list.map((s) => s.rank ?? null), [1, 2, 3, 4, null, null]);
  });
  test('the summary abstains only when nothing is ranked and no section has a checked ground figure', () => {
    assert.equal(summary([{ verdict: { state: 'abstain', ground: { state: 'none' } } }]).abstain, true);
    assert.equal(summary([{ verdict: { state: 'no_signal', ground: { state: 'within' } } }]).abstain, false);
    assert.equal(summary([]).abstain, false);
    assert.match(summary([]).note, /Add your canal and ditch sections/);
  });
});

describe('the page', () => {
  const section = (id, name, has_path = true) => ({ id, name, kind: 'canal', lining: 'earth', note: null, has_path, length_ft: has_path ? 2640.4 : null, path_from: has_path ? 'pasted' : null, from_twin_name: null });
  const base = {
    sections: [section('s1', 'Main canal'), section('s2', 'Lateral 4', false)],
    structures: [{ id: 't1', section_id: 's1', name: 'Check 2', kind: 'check', station_ft: 1200, note: null }, { id: 't2', section_id: null, name: 'Old gate', kind: 'headgate' }],
    plans: new Map([['s1', { section_id: 's1', due_day: '2027-01-15', planned_at: new Date('2026-12-01T00:00:00Z') }]]),
    crossings: new Map([['s1', [{ zone_id: 'z1', zone_name: 'North', length_ft: 1300.2 }, { zone_id: 'z2', zone_name: 'South', length_ft: 1340.2 }]]]),
    groundAccess: 'ok',
  };
  test('without the agreement: the inventory shows, no record is used, no order is suggested', () => {
    const p = pageView({ ...base, consent: false, ground: new Map([['z1', est(9)], ['z2', est(9)]]) });
    assert.equal(p.consent, false);
    assert.equal(p.ground, 'no_consent');
    assert.equal(p.label.text, 'Needs checking before use');
    assert.equal(p.validated, false);
    for (const s of p.sections) { assert.equal(s.verdict.reason, 'no_consent'); assert.equal(s.records, null); }
    assert.ok(p.sections[0].zones.every((z) => z.ground.state === 'none'), 'no ground figure without the agreement');
    assert.deepEqual(p.structures_off_section.map((s) => s.name), ['Old gate']);
  });
  test('with it: ground figures for the zones a line crosses; a section with no line says so; the plan shows', () => {
    const p = pageView({
      ...base, consent: true, ground: new Map([['z1', est(4)], ['z2', est(-5)]]),
      surveys: new Map([['s1', [pt('A', '2026-12-10', 100)]]]),
    });
    const [main, lateral] = p.sections;
    assert.deepEqual([main.name, main.rank, main.verdict.state, main.length_ft], ['Main canal', 1, 'ranked', 2640]);
    assert.deepEqual(main.zones.map((z) => [z.zone_name, z.ground.beyond]), [['North', true], ['South', true]]);
    assert.deepEqual(main.plan, { due_day: '2027-01-15', planned_on: '2026-12-01', surveyed_since: '2026-12-10' });
    assert.equal(main.structures[0].kind_words, 'Check');
    assert.deepEqual([lateral.verdict.state, lateral.verdict.ground.state], ['abstain', 'no_path']);
    assert.equal(p.ranked, 1);
    assert.equal(p.marks.provisional, true);
  });
  test('ground not in the plan: the figures are not used, the rest still is', () => {
    const p = pageView({ ...base, consent: true, groundAccess: 'not_in_plan', ground: new Map() });
    assert.equal(p.ground, 'not_in_plan');
    assert.equal(p.sections.find((s) => s.id === 's1').verdict.ground.state, 'not_in_plan');
    assert.equal(p.abstain, true);
  });
  test('records: newest first, balances judged, missing kept missing', () => {
    const r = recordsView({
      section: section('s1', 'Main canal'), structures: base.structures, crossings: base.crossings.get('s1'), consent: true,
      surveys: [pt('A', '2024-01-01', 100), pt('A', '2026-01-01', 100.1)],
      balances: [bal('2026-06-01', '2026-06-30', 100, 70, null, { in_structure_id: 't1' }), bal('2026-07-01', '2026-07-31', 100, 70)],
    });
    assert.deepEqual(r.surveys.map((s) => s.surveyed_on), ['2026-01-01', '2024-01-01']);
    assert.deepEqual(r.balances.map((b) => [b.from_day, b.state, b.unexplained_af]), [['2026-07-01', 'loss_beyond', 30], ['2026-06-01', 'not_judged', null]]);
    assert.equal(r.balances[1].in_at, 'Check 2');
    assert.equal(r.balances[1].taken_out_af, null);
    const none = recordsView({ section: section('s1', 'Main canal'), structures: [], crossings: [], consent: false });
    assert.deepEqual([none.surveys, none.balances, none.survey_count], [null, null, null]);
  });
});
