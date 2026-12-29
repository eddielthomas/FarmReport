// Every cut-short list, drawn with 25 items: the first 10 by need, "Show all" brings the rest,
// and an item being edited stays shown after "Show fewer". The lists are rendered for real
// (react-dom/server), from their own components, with the data seeded into the query cache.
//
// Server rendering cannot click, so the two states a click makes are set before rendering:
// ZoneListLimit's "open" and "kept" state, and Fold's "open" (some lists sit inside a Fold),
// are read from globalThis by a copy of those two files made for this test only.
// The pure part (zone-limit.ts) has its own tests in zone-limit.test.mjs.
//
// Found on 2026-12-28: five of these lists had never been seen with more than 10 items.
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const SRC = join(APP, 'src/crm');
const require = createRequire(join(APP, 'package.json'));

// ---- the lists, and what each one is expected to be ordered by ---------------------------
const N = 25;
const FARM = 'farm-1';
const name = (i) => `Item ${String(i + 1).padStart(2, '0')}`;
// Given to each component in a muddled order (7 and 25 share no factor, so this visits every index).
const muddled = (make) => Array.from({ length: N }, (_, k) => make((k * 7) % N));
// Lower first, then by name: the order each list promises.
const sortBy = (items, rank, nm = (x) => x.name) => [...items].sort((a, b) => {
  const ra = rank(a), rb = rank(b);
  for (let i = 0; i < Math.max(ra.length, rb.length); i++) if (ra[i] !== rb[i]) return ra[i] < rb[i] ? -1 : 1;
  return nm(a).localeCompare(nm(b), 'en', { numeric: true });
});
const days = (i) => new Date(Date.UTC(2026, 11, 1 + i)).toISOString();

const iq = (i) => ({ zone_id: `z${i}`, zone_name: name(i), state: i % 6 === 5 ? 'unavailable' : 'shown', origin: null, note: 'No reading.', observation: 'Observed.', review: i % 4 === 1 });
const iqRank = (z) => [z.state !== 'shown' ? 2 : z.review ? 0 : 1];
// The gateway-fed satellite screens (scan-thermal, scan-hyperspectral): worth a look first,
// then checked, then not yet qualified, then no reading.
const satState = (i) => (i % 7 === 3 ? 'unavailable' : i % 6 === 5 ? 'not_qualified' : 'shown');
const sat = (i) => ({ zone_id: `z${i}`, zone_name: name(i), state: satState(i), note: 'No reading.', label: 'Not yet qualified', review: satState(i) === 'shown' && i % 4 === 1, items: [], alternatives: [], nextCheck: null });
const satRank = (z) => [z.state === 'shown' ? (z.review ? 0 : 1) : z.state === 'not_qualified' ? 2 : 3];
const chem = (i) => ({ zone_id: `z${i}`, zone_name: name(i), state: satState(i), note: 'No reading.', label: 'Not yet qualified',
  items: satState(i) === 'shown' ? [{ measurement: 'leaf_nitrogen_hint', title: 'Leaf nitrogen', state: 'shown', words: 'Words.', test: 'Test.', hint: i % 4 === 1 ? 'higher' : 'no_clear_difference', support: '', observedAt: null, ageDays: null, sensor: null, resolution_m: null, origin: null }] : [] });
const chemRank = (z) => [z.state === 'shown' ? (z.items.some((x) => x.hint === 'higher' || x.hint === 'lower') ? 0 : 1) : z.state === 'not_qualified' ? 2 : 3];
const alert = (i, status = 'open') => ({
  id: `a${i}`, farm_id: FARM, farm_name: 'Farm', zone_id: `z${i}`, zone_name: name(i), severity: i % 3 === 0 ? 'high' : 'medium',
  category: 'greenness-drop', title: name(i), summary: null, status, close_reason: status === 'resolved' ? 'dealt_with' : null, close_note: null,
  created_at: days(i), updated_at: days(i),
});
const urgent = (a) => [a.severity === 'high' ? 0 : 1, -Date.parse(a.created_at)];
const growth = (i, compared) => ({
  name: name(i), now: compared || i % 3 ? { date: '2026-12-01', value: 0.5 } : null, pending: null, seasons: [], held: 0, counted: 0, enough: compared,
  band: null, position: compared ? ['below', 'within', 'above'][i % 3] : null, by: compared ? (i % 5) / 10 : null, fromLow: null, toHigh: null,
  crop: null, curve: [], series: [], headline: 'Headline.', notes: [],
});
// Regional trends: what a farm adds (newest first, as the server sends it), and an area's groups (by crop name).
const regionalRule = { min_farms: 5, min_customers: 3, max_top_share: 0.5, months: 12, bands: ['5 to 9', '10 to 19', '20 to 49', '50 or more'] };
const regionalArea = { id: 'area-1', name: 'Area', kind: 'district', acres: 1000, created_at: '2026-12-01T00:00:00Z' };
const pivotCheck = (i, review_state, title = name(i)) => ({
  key: `part:1:${i + 1}`, kind: ['ring', 'sector', 'part'][i % 3], through: '2026-12-01', title, observation: 'Observed.', check: 'Check.', parts: [], review_state,
  review: review_state === 'waiting' ? null : { id: `r${i}`, decision: 'inspect', decided_at: '2026-12-01T00:00:00Z', through_day: '2026-11-30', outcome: null, outcome_at: null },
});
const pivot = (i, checks) => ({
  id: `p${i}`, name: name(i), version: 'v1', source: 'entered', twin: null, zone_id: null, zone_name: null, center: { lng: 0, lat: 0 }, radius_m: 400,
  arc_from_deg: null, arc_to_deg: null, sector_deg: 30, towers_m: [100], rings_m: null, track_buffer_m: 10, origin: null,
  result: i % 6 === 0 && !checks.length ? { state: 'unavailable', reason: 'no_data', note: 'No checked figure.' } : { state: 'shown', observation: 'Observed.', inference: null },
  parts: [], checks, held: [],
});
const pivotPage = (pivots) => ({
  label: 'Needs checking before use', validated: false, certainty: 'thin', consent: true, demo: false,
  rule: { warm_k: 2, warm_f: 3.6, need: 3, count: 5, window_days: 60, provisional: true }, twins: [], zones: [], pivots,
});

/**
 * file: the component's source (for the coverage check below). get(m): the component.
 * seed(qc, items): put the items where the component reads them. expect(items): the order promised.
 * keep(item): the id the list keeps an item by while it is edited (lists with a form only).
 * nth: which "Show all" on the page, when there are two. fold: the list sits inside a Fold.
 */
const LISTS = [
  { id: 'open alerts', file: 'components/farm/AlertList.tsx', get: (m) => m.AlertList, noun: 'alerts',
    items: muddled((i) => alert(i)), seed: (qc, xs) => qc.setQueryData(['farm', 'alerts', FARM], xs), expect: (xs) => sortBy(xs, urgent, (a) => a.title), keep: (a) => a.id },
  { id: 'closed alerts', file: 'components/farm/AlertList.tsx', get: (m) => m.AlertList, noun: 'closed alerts',
    items: muddled((i) => alert(i, 'resolved')), seed: (qc, xs) => qc.setQueryData(['farm', 'alerts', FARM], xs), expect: (xs) => sortBy(xs, (a) => [-Date.parse(a.created_at)], (a) => a.title) },
  { id: 'action cards', file: 'features/action-cards/ActionCards.tsx', get: (m) => m.ActionCards, noun: 'cards',
    items: muddled((i) => alert(i)), expect: (xs) => sortBy(xs, urgent, (a) => a.title), keep: (a) => a.id,
    seed: (qc, xs) => {
      qc.setQueryData(['farm', 'alerts', FARM], xs);
      const cards = xs.map((a) => ({ alert_id: a.id, zone_id: a.zone_id, list: 'greenness', about: 'About.', steps: [], notes: [], sources: [], stake: null, no_stake: 'no_figure', figures: { zone: null, farm: null } }));
      qc.setQueryData(['farm', 'action-cards', FARM, xs.map((a) => a.id).sort().join(',')], { cards, more: false });
    } },
  { id: 'crop health', file: 'components/farm/CropHealthPanel.tsx', get: (m) => m.CropHealthPanel,
    items: muddled((i) => {
      const r = { date: '2026-12-01', value: 0.5, low: null, high: null, cloud_pct: 0, status: 'ok' };
      return { zone_id: `z${i}`, name: name(i), readings: [r], latest: r, change: i % 5 === 4 ? null : ((i * 3) % 7) / 100 - 0.03, since: '2026-11-01', unconfirmed: i % 6 === 2 };
    }),
    seed: (qc, zones) => qc.setQueryData(['farm', 'crop-health', FARM], { last_run: null, zones }),
    expect: (xs) => sortBy(xs, (z) => [z.unconfirmed ? 0 : 1, z.change ?? Infinity]) },
  { id: 'zones (farm order)', file: 'components/farm/ZoneList.tsx', get: (m) => m.ZoneList, props: (xs) => ({ zones: xs }),
    items: muddled((i) => ({ id: `z${i}`, name: name(i), type: 'field', intent: null, parcel_id: null, geom: null })), seed: () => {}, expect: (xs) => xs },
  { id: 'when to alert (server order)', file: 'components/farm/ZoneRules.tsx', get: (m) => m.ZoneRules,
    items: muddled((i) => ({ zone_id: `z${i}`, name: name(i), level: 'normal', minimum: null, quiet_until: null })),
    seed: (qc, xs) => qc.setQueryData(['farm', 'zone-rules', FARM], xs), expect: (xs) => xs, keep: (r) => r.zone_id },
  { id: 'how sure: crop', file: 'features/certainty-labels/index.tsx', get: (m) => m.certainty.farmPanels.find((p) => p.id === 'certainty-labels-crop').Panel,
    items: muddled((i) => ({ id: `z${i}`, name: name(i), level: [null, 'thin', 'fair', 'strong'][i % 4], reasons: [] })),
    seed: (qc, zones) => qc.setQueryData(['farm', 'crop-health', FARM, 'certainty-labels'], { kind: 'crop-health', available: true, checked_at: '2026-12-01T00:00:00Z', zones }),
    expect: (xs) => sortBy(xs, (z) => [z.level ? { thin: 1, fair: 2, strong: 3 }[z.level] : -1]) },
  { id: 'soil moisture, electrical (server order)', file: 'features/electrical-iq/index.tsx', get: (m) => m.electrical.farmPanels[0].Panel,
    items: muddled(iq), seed: (qc, zones) => qc.setQueryData(['farm', 'electrical-iq', FARM], { consent: true, demo: false, caveat: 'Caveat.', zones }), expect: (xs) => xs, nm: (z) => z.zone_name },
  { id: 'field watch', file: 'features/field-watch/index.tsx', get: (m) => m.fieldWatch.farmPanels[0].Panel,
    items: muddled((i) => {
      const shown = i % 5 !== 3;
      return { zone_id: `z${i}`, name: name(i), stage: null, history: [], more: false,
        latest: shown ? { date: '2026-12-01', day: '2026-12-01', value: 0.5, gap_days: null } : null,
        result: shown ? { state: 'shown', observation: 'Observed.', ageDays: (i * 3) % 11 } : { state: 'unavailable', note: 'No clear reading.' } };
    }),
    seed: (qc, zones) => qc.setQueryData(['farm', 'field-watch', FARM], { origin: 'observed', history_from: null, rules: { long_gap_days: 30, stale_days: 20 }, zones }),
    expect: (xs) => sortBy(xs, (z) => (z.result.state === 'shown' && z.latest ? [1, -z.result.ageDays] : [0])) },
  { id: 'ground contrast', file: 'features/ground-iq/index.tsx', get: (m) => m.ground.farmPanels[0].Panel, nm: (z) => z.zone_name,
    items: muddled(iq), seed: (qc, zones) => qc.setQueryData(['farm', 'ground-iq', FARM], { consent: true, demo: false, caveat: 'Caveat.', zones }), expect: (xs) => sortBy(xs, iqRank, (z) => z.zone_name) },
  { id: 'water use and heat', file: 'features/scan-thermal/index.tsx', get: (m) => m.satThermal.farmPanels[0].Panel, nm: (z) => z.zone_name,
    items: muddled(sat), seed: (qc, zones) => qc.setQueryData(['farm', 'scan-thermal', FARM], { caveat: 'Caveat.', source: { available: true, note: null }, demo: false, zones }), expect: (xs) => sortBy(xs, satRank, (z) => z.zone_name) },
  { id: 'chemistry hints', file: 'features/scan-hyperspectral/index.tsx', get: (m) => m.satChem.farmPanels[0].Panel, nm: (z) => z.zone_name,
    items: muddled(chem), seed: (qc, zones) => qc.setQueryData(['farm', 'scan-hyperspectral', FARM], { caveat: 'Caveat.', tests: [], source: { available: true, note: null }, zones }), expect: (xs) => sortBy(xs, chemRank, (z) => z.zone_name) },
  { id: 'heat contrast', file: 'features/thermal-iq/index.tsx', get: (m) => m.thermal.farmPanels[0].Panel, nm: (z) => z.zone_name,
    items: muddled(iq), seed: (qc, zones) => qc.setQueryData(['farm', 'thermal-iq', FARM], { consent: true, demo: false, caveat: 'Caveat.', zones }), expect: (xs) => sortBy(xs, iqRank, (z) => z.zone_name) },
  { id: 'orchard block vigor', file: 'features/orchard/OrchardPanel.tsx', get: (m) => m.OrchardPanel, noun: 'blocks', nth: 0,
    items: muddled((i) => ({ id: `b${i}`, name: name(i), acres: null, reading: null, earlier: null, change: null, fresh: true,
      unconfirmed: i % 5 === 1, lagging: i % 7 === 3, gap: i % 6 === 0 ? null : ((i * 5) % 9) / 100 - 0.04 })),
    seed: (qc, blocks) => qc.setQueryData(['farm', 'orchard', FARM], orchard(blocks, [])),
    expect: (xs) => sortBy(xs, (b) => [b.lagging ? 0 : 1, b.unconfirmed ? 0 : 1, b.gap ?? Infinity]) },
  { id: 'orchard frost (server ranks them)', file: 'features/orchard/OrchardPanel.tsx', get: (m) => m.OrchardPanel, noun: 'blocks', fold: true, // the vigor list above it has one block, so no button
    items: muddled((i) => ({ id: `f${i}`, name: name(i), low_ft: 100 + i, high_ft: 110 + i, mid_ft: 105 + i, above_lowest_ft: i, near_lowest: false })),
    seed: (qc, frost) => qc.setQueryData(['farm', 'orchard', FARM], orchard([{ id: 'b0', name: 'Block', acres: null, reading: null, earlier: null, change: null, fresh: true, unconfirmed: false, lagging: false, gap: null }], frost)),
    expect: (xs) => xs },
  { id: 'keeps reading low', file: 'features/persistence-iq/index.tsx', get: (m) => m.persistence.farmPanels[0].Panel,
    items: muddled((i) => ({ zone_id: `z${i}`, name: name(i), flag: [true, null, false][i % 3], window: [], result: { state: 'shown', observation: 'Observed.' } })),
    seed: (qc, zones) => qc.setQueryData(['farm', 'persistence-iq', FARM], { origin: 'observed', as_of: '2026-12-01', history_from: null, zones, rule: { deficit: -0.05, window_days: 60, count: 4, need: 3, min_peers: 3 } }),
    expect: (xs) => sortBy(xs, (z) => [z.flag === true ? 0 : z.flag === null ? 1 : 2]) },
  { id: 'regional trends: what this farm adds (server order)', file: 'features/regional-intel/SharePanel.tsx', get: (m) => m.regional.farmPanels[0].Panel, noun: 'numbers', nm: (a) => a.crop_name,
    items: muddled((i) => ({ month: '2026-12-01', crop: `crop-${i}`, crop_name: name(i), stage: 'mid', stage_name: 'Full cover', metric: 'greenness', value: 0.5, acres: 10, zones: 1, support: 1 })),
    seed: (qc, adds) => qc.setQueryData(['farm', 'regional-share', FARM], {
      state: 'given', current_version: 'r1-draft', live: { version: 'r1-draft', given_at: '2026-12-01T00:00:00Z', given_by: 'Owner' }, history: [], data_agreement: true,
      adds, agreement_text: { version: 'r1-draft', draft: true, title: 'Title.', paragraphs: [] }, rule: regionalRule }),
    expect: (xs) => xs },
  { id: 'regional trends: crops and stages of a measure (server order)', file: 'features/regional-intel/TrendsPage.tsx', get: (m) => m.regional.views[0].View, noun: 'crops and stages',
    nm: (g) => g.crop_name, props: () => ({}),
    items: muddled((i) => ({ metric: 'greenness', crop: `crop-${i}`, crop_name: name(i), stage: 'mid', stage_name: 'Full cover', months: [{ month: '2026-12-01', farms: '5 to 9', low: 0.4, middle: 0.5, high: 0.6 }] })),
    seed: (qc, groups) => {
      qc.setQueryData(['farm', 'regional-intel', 'areas'], { areas: [regionalArea], rule: regionalRule });
      qc.setQueryData(['farm', 'regional-intel', 'area', regionalArea.id], { area: regionalArea, groups, rule: regionalRule, wording_draft: true });
    },
    expect: (xs) => xs },
  { id: 'season comparison: compared', file: 'features/report-growth/index.tsx', get: (m) => m.growth.farmPanels[0].Panel,
    items: muddled((i) => growth(i, true)), seed: (qc, zones) => qc.setQueryData(['farm', 'report-growth', FARM], growthBody(zones)),
    expect: (xs) => sortBy(xs, (z) => [{ below: 0, within: 1, above: 2 }[z.position], z.by]) },
  { id: 'season comparison: not compared yet', file: 'features/report-growth/index.tsx', get: (m) => m.growth.farmPanels[0].Panel, fold: true,
    items: muddled((i) => growth(i, false)), seed: (qc, zones) => qc.setQueryData(['farm', 'report-growth', FARM], growthBody(zones)),
    expect: (xs) => sortBy(xs, (z) => [z.now ? 0 : 1]) },
  { id: 'sensor disagreement', file: 'features/sensor-disagreement/index.tsx', get: (m) => m.sensors.farmPanels[0].Panel, nm: (z) => z.zone_name, keep: (z) => z.zone_id,
    items: muddled((i) => ({ zone_id: `z${i}`, zone_name: name(i), pair: null, comparisons: [], origin: null, state: i % 6 === 5 ? 'unavailable' : 'shown', note: 'Nothing to compare.', observation: 'Observed.', flagged: i % 4 === 1 })),
    seed: (qc, zones) => qc.setQueryData(['farm', 'sensor-disagreement', FARM], { consent: true, demo: false, caveat: 'Caveat.', threshold: { points: 5, provisional: true }, probes: [], zones }),
    expect: (xs) => sortBy(xs, (z) => [z.state !== 'shown' ? 2 : z.flagged ? 0 : 1], (z) => z.zone_name) },
  { id: 'green cover', file: 'features/stewardship/GreenCoverPanel.tsx', get: (m) => m.GreenCoverPanel, keep: (z) => `${z.zone_id}-2026`,
    items: muddled((i) => ({ zone_id: `z${i}`, name: name(i), acres: 10, cash_off: '2026-09-01', next_in: '2026-10-01', is_default: false, phase: 'over', looked: null,
      verdict: ['no_green_cover', 'not_enough', 'green_cover', null][i % 4], clear: null, green: null, says: 'Says.', passes: [] })),
    seed: (qc, zones) => qc.setQueryData(['farm', 'stewardship', FARM, 'latest'], { season: 2026, seasons: [2026], today: '2026-12-28', green_line: 0.4, zones }),
    expect: (xs) => sortBy(xs, (z) => [{ no_green_cover: 0, not_enough: 1, green_cover: 2 }[z.verdict] ?? 3]) },
  { id: 'canal watch: sections (server order)', file: 'features/canal-watch/index.tsx', get: (m) => m.canal.farmPanels[0].Panel, noun: 'sections', keep: (x) => x.id,
    items: muddled((i) => ({ id: `s${i}`, name: name(i), kind: 'canal', kind_words: 'Canal', lining: 'earth', lining_words: 'Earth', note: null, has_path: false, length_ft: null,
      path_from: null, from_twin_name: null, zones: [], structures: [], plan: null, records: { surveys: 0, balances: 0 }, newest_survey: null,
      verdict: i % 3 === 0 ? { state: 'abstain', families: [], note: 'Not placed.' } : { state: 'no_signal', families: [], note: 'Nothing passed a mark.' } })),
    seed: (qc, sections) => qc.setQueryData(['farm', 'canal-watch', FARM], {
      label: { key: 'needs_checking', text: 'Needs checking before use', why: 'Why.' }, validated: false, caveat: 'Caveat.', consent: true, demo: false, ground: 'ok',
      ranked: 0, no_signal: 16, abstain_count: 9, abstain: false, note: 'Note.', sections, structures_off_section: [] }),
    expect: (xs) => xs },
  { id: 'water (server order)', file: 'features/water-iq/index.tsx', get: (m) => m.water.farmPanels[0].Panel, keep: (z) => z.zone_id,
    items: muddled((i) => {
      const off = { state: 'unavailable', reason: 'no_meter' };
      return { zone_id: `z${i}`, name: name(i), delivered: off, rain: off, applied: off, probes: [], wetted_area: null, origins: [] };
    }),
    seed: (qc, zones) => qc.setQueryData(['farm', 'water-iq', FARM, ''], { consent: true, period: { from: '2026-12-01', to: '2026-12-28' }, zones }),
    expect: (xs) => xs },
  { id: 'drainage watch: other zones and depths', file: 'features/drainage-watch/index.tsx', get: (m) => m.drainage.farmPanels[0].Panel, noun: 'zones and depths',
    items: muddled((i) => ({ zone_id: `z${i}`, name: name(i), origin: 'observed', band: i % 4 === 3 ? 'deep' : 'shallow', depths: [i % 4 === 3 ? 60 : 30], probes: 1,
      soil: { state: 'none', why: 'not_looked_up' }, peer_basis: null, judged: 0, slower: 0, flagged: i % 3 === 0 ? false : null, compared: [],
      result: i % 3 === 0 ? { state: 'shown', observation: 'Observed.' } : { state: 'unavailable', say: 'Not judged.' } })),
    seed: (qc, units) => qc.setQueryData(['farm', 'drainage-watch', FARM], {
      consent: true, state: 'shown', zones: units.map((u) => ({ id: u.zone_id, name: u.name })), has: { soil: true, greenness: true }, origins: ['observed'],
      check: [], units, zones_without_probes: 0, unzoned_probes: 0, gauges: 1,
      settings: { rain_event_mm: 6.35, slower_ratio: 1.5, slower_min_h: 12, min_peers: 2, min_events: 3, window: 6, need: 3, follow_h: 168, max_gap_h: 6 },
    }),
    expect: (xs) => sortBy(xs, (u) => [u.flagged === false ? 0 : 1, u.band === 'shallow' ? 0 : 1]) },
  { id: 'pivots', file: 'features/pivot-coverage/index.tsx', get: (m) => m.pivotCoverage.farmPanels[0].Panel, noun: 'pivots', keep: (p) => p.id,
    items: muddled((i) => pivot(i, i % 5 === 1 ? [pivotCheck(0, 'waiting', 'Ring 1')] : i % 7 === 3 ? [pivotCheck(0, 'reviewed', 'Ring 1')] : [])),
    seed: (qc, pivots) => qc.setQueryData(['farm', 'pivot-coverage', FARM], pivotPage(pivots)),
    expect: (xs) => sortBy(xs, (p) => [p.checks.some((c) => c.review_state !== 'reviewed') ? 0 : p.checks.length ? 1 : p.result.state === 'shown' ? 2 : 3]) },
  { id: 'pivot checks', file: 'features/pivot-coverage/index.tsx', get: (m) => m.pivotCoverage.farmPanels[0].Panel, noun: 'checks',
    items: muddled((i) => pivotCheck(i, ['waiting', 'reviewed', 'reviewed_earlier', 'waiting'][i % 4])),
    seed: (qc, checks) => qc.setQueryData(['farm', 'pivot-coverage', FARM], pivotPage([{ ...pivot(0, checks), name: 'Pivot' }])),
    expect: (xs) => sortBy(xs, (c) => [{ waiting: 0, reviewed_earlier: 1, reviewed: 2 }[c.review_state], { ring: 0, sector: 1, part: 2 }[c.kind]], (c) => c.title) },
  { id: 'early stress', file: 'features/early-stress/index.tsx', get: (m) => m.earlyStress.farmPanels[0].Panel, nm: (z) => z.zone_name,
    items: muddled((i) => ({
      zone_id: `z${i}`, zone_name: name(i), origin: null, episodes: [],
      offer: i % 4 === 1 ? { start: '2026-12-01', end: '2026-12-01', state: 'holding', basis: 'peers', words: 'Words.', basis_words: 'basis.', review_state: 'waiting', review: null } : null,
      result: i % 6 === 5 ? { state: 'unavailable', reason: 'no_data', note: 'No checked figure.' } : { state: 'shown', observation: 'Observed.', inference: null },
    })),
    seed: (qc, zones) => qc.setQueryData(['farm', 'early-stress', FARM], { label: 'Needs checking before use', validated: false, certainty: 'thin', consent: true, demo: false,
      rule: { warm_k: 2, warm_f: 3.6, fall: 0.1, lead_max_days: 45, provisional: true }, lead_seen: null, zones }),
    expect: (xs) => sortBy(xs, (z) => [z.offer ? 0 : z.result.state === 'shown' ? 1 : 2], (z) => z.zone_name) },
];

function orchard(blocks, frost) {
  return {
    vigor: { status: 'ok', middle: 0.5, compared: blocks.length, newest: '2026-12-01', age_days: 1, stale: false, blocks },
    frost: { status: frost.length ? 'ok' : 'too_few', spread_ft: 25, blocks: frost }, left_out: 0,
    settings: { lag_gap: 0.05, min_blocks: 3, fresh_days: 10, stale_days: 30, earlier_days: 90, history_days: 120, min_spread_ft: 3 },
  };
}
function growthBody(zones) {
  return { farm: { name: 'Farm', crops: [], acres: null }, asOf: '2026-12-01', highlights: [], zones, method: [], missing: [], sources: [] };
}

// ---- rendering -----------------------------------------------------------------------------
const ENTRY = `
  export { AlertList } from '@crm/components/farm/AlertList';
  export { CropHealthPanel } from '@crm/components/farm/CropHealthPanel';
  export { ZoneList } from '@crm/components/farm/ZoneList';
  export { ZoneRules } from '@crm/components/farm/ZoneRules';
  export { ActionCards } from '@crm/features/action-cards/ActionCards';
  export { OrchardPanel } from '@crm/features/orchard/OrchardPanel';
  export { GreenCoverPanel } from '@crm/features/stewardship/GreenCoverPanel';
  export { default as certainty } from '@crm/features/certainty-labels/index.tsx';
  export { default as canal } from '@crm/features/canal-watch/index.tsx';
  export { default as electrical } from '@crm/features/electrical-iq/index.tsx';
  export { default as fieldWatch } from '@crm/features/field-watch/index.tsx';
  export { default as ground } from '@crm/features/ground-iq/index.tsx';
  export { default as thermal } from '@crm/features/thermal-iq/index.tsx';
  export { default as satThermal } from '@crm/features/scan-thermal/index.tsx';
  export { default as satChem } from '@crm/features/scan-hyperspectral/index.tsx';
  export { default as persistence } from '@crm/features/persistence-iq/index.tsx';
  export { default as regional } from '@crm/features/regional-intel/index.tsx';
  export { default as growth } from '@crm/features/report-growth/index.tsx';
  export { default as sensors } from '@crm/features/sensor-disagreement/index.tsx';
  export { default as water } from '@crm/features/water-iq/index.tsx';
  export { default as drainage } from '@crm/features/drainage-watch/index.tsx';
  export { default as pivotCoverage } from '@crm/features/pivot-coverage/index.tsx';
  export { default as earlyStress } from '@crm/features/early-stress/index.tsx';
  export { useAuthStore } from '@crm/lib/auth-store';
  export { CATALOGUE_KEY } from '@crm/lib/catalogue';
  export { renderToStaticMarkup } from 'react-dom/server';
  export { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  export { createElement } from 'react';
`;

// Start state read from globalThis instead of the defaults; each replacement must take.
const STATE = [
  [/ZoneListLimit\.tsx$/, [['React.useState(false)', 'React.useState(globalThis.__LIST__?.open ?? false)'], ['React.useState<KeepState>(NO_KEEP)', 'React.useState<KeepState>(globalThis.__LIST__?.held ?? NO_KEEP)']]],
  [/Fold\.tsx$/, [['React.useState(false)', 'React.useState(globalThis.__FOLD__ ?? false)']]],
];

let m, dir;
after(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
before(async () => {
  const esbuild = require('esbuild');
  const r = await esbuild.build({
    stdin: { contents: ENTRY, resolveDir: APP, loader: 'tsx' },
    // Everything in one file (one copy of React), so it can be written outside the app.
    bundle: true, platform: 'node', format: 'esm', write: false, jsx: 'automatic', logLevel: 'silent',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    alias: { '@crm': SRC },
    define: { 'import.meta.env': '{"DEV":false,"PROD":true,"MODE":"test"}' },
    plugins: [{
      name: 'test-only',
      setup(b) {
        // The feature registry loads every feature with import.meta.glob, and the map library needs a browser:
        // neither is part of a list.
        b.onResolve({ filter: /features\/registry$/ }, () => ({ path: 'registry', namespace: 'stub' }));
        b.onResolve({ filter: /^maplibre-gl$/ }, () => ({ path: 'maplibre', namespace: 'stub' }));
        b.onResolve({ filter: /\.css$/ }, () => ({ path: 'css', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({
          resolveDir: APP, loader: 'js',
          contents: a.path === 'registry'
            ? 'export const Guard = ({ children }) => children; export const useFeatures = () => ({ farmPanels: [], homePanels: [], views: [], reports: [] }); export const useMaySee = () => () => true;'
            : 'export default {};',
        }));
        for (const [file, swaps] of STATE) {
          b.onLoad({ filter: file }, (a) => {
            let s = readFileSync(a.path, 'utf8');
            for (const [from, to] of swaps) {
              if (!s.includes(from)) throw new Error(`${a.path}: "${from}" not found; update long-lists-render.test.mjs`);
              s = s.replace(from, to);
            }
            return { contents: s, loader: 'tsx' };
          });
        }
      },
    }],
  });
  dir = mkdtempSync(join(tmpdir(), 'long-lists-'));
  const out = join(dir, 'bundle.mjs');
  writeFileSync(out, r.outputFiles[0].text);
  // The auth store keeps itself in localStorage, which Node does not have.
  if (typeof globalThis.localStorage === 'undefined') {
    const mem = new Map();
    globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), clear: () => mem.clear() };
  }
  m = await import(pathToFileURL(out).href);
  m.useAuthStore.setState({ user: { id: 'u1', email: 'owner@example.test', roles: ['account:owner', 'farm:view', 'farm:onboard', 'alert:manage', 'report:generate'], tenant_id: 't1' } });
});

const CAPS = ['change-alerts', 'weather-alerts', 'action-cards', 'crop-health', 'zone-rules', 'certainty-labels', 'electrical-iq', 'field-watch', 'ground-iq',
  'thermal-iq', 'orchard', 'persistence-iq', 'report-growth', 'sensor-disagreement', 'stewardship', 'water-iq', 'pivot-coverage', 'early-stress'];
  'thermal-iq', 'orchard', 'persistence-iq', 'report-growth', 'sensor-disagreement', 'stewardship', 'water-iq', 'scan.thermal', 'scan.hyperspectral'];

function render(c, state) {
  globalThis.__LIST__ = state;
  globalThis.__FOLD__ = !!c.fold;
  try {
    const qc = new m.QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    qc.setQueryData(m.CATALOGUE_KEY, CAPS.map((id) => ({ id, kind: 'feature', name: id, status: 'available' })));
    c.seed(qc, c.items);
    const props = c.props ? c.props(c.items) : { farmId: FARM };
    return m.renderToStaticMarkup(m.createElement(m.QueryClientProvider, { client: qc }, m.createElement(c.get(m), props)));
  } finally {
    delete globalThis.__LIST__; delete globalThis.__FOLD__;
  }
}

// The "Show all" / "Show fewer" buttons on the page, and the list each one controls.
function lists(html) {
  const found = [];
  for (const b of html.matchAll(/<button[^>]*aria-expanded="(true|false)"[^>]*aria-controls="([^"]+)"[^>]*>(Show all [^<]*|Show fewer)<\/button>/g)) {
    const at = html.indexOf(`id="${b[2]}"`);
    assert.ok(at > 0, `no element with id ${b[2]}`);
    const start = html.lastIndexOf('<', at);
    const tag = html.slice(start + 1).match(/^\w+/)[0];
    // Walk to the matching close tag.
    const re = new RegExp(`<${tag}[\\s>]|</${tag}>`, 'g');
    re.lastIndex = start;
    let depth = 0, end = -1;
    for (let t; (t = re.exec(html));) {
      depth += t[0].startsWith('</') ? -1 : 1;
      if (depth === 0) { end = t.index; break; }
    }
    const inner = html.slice(start, end);
    found.push({ expanded: b[1] === 'true', words: b[3], names: [...new Set(inner.match(/Item \d\d/g) ?? [])], note: html.slice(Math.max(0, b.index - 200), b.index) });
  }
  return found;
}

const nameOf = (c) => (x) => (c.nm ? c.nm(x) : x.name ?? x.title);

describe('every cut-short list, with 25 items', () => {
  for (const c of LISTS) {
    describe(c.id, () => {
      const noun = c.noun ?? 'zones';
      const order = () => c.expect(c.items).map(nameOf(c));
      const list = (state) => {
        const all = lists(render(c, state));
        const l = all.filter((x) => x.words.endsWith(` ${noun}`) || x.words === 'Show fewer')[c.nth ?? 0] ?? all[c.nth ?? 0];
        assert.ok(l, `no "Show all" button for ${c.id}`);
        return l;
      };

      test('the given order is not already the promised one, so the test means something', () => {
        if (c.expect(c.items) === c.items) return; // a list that keeps the order it is given
        assert.notDeepEqual(c.items.map(nameOf(c)), order());
      });
      test('the first 10, in the order promised, and a button for the rest', () => {
        const l = list({ open: false });
        assert.deepEqual(l.names, order().slice(0, 10));
        assert.equal(l.words, `Show all ${N} ${noun}`);
        assert.equal(l.expanded, false);
        assert.match(l.note, new RegExp(`Showing (the first )?10 of ${N} ${noun}`));
      });
      test('"Show all" brings every item, in the same order', () => {
        const l = list({ open: true });
        assert.deepEqual(l.names, order());
        assert.equal(l.words, 'Show fewer');
        assert.equal(l.expanded, true);
      });
      if (c.keep) {
        test('an item being edited past the first 10 stays shown after "Show fewer", in its place', () => {
          const edited = c.expect(c.items)[17];
          const l = list({ open: false, held: { kept: new Set([c.keep(edited)]), pinned: new Set() } });
          assert.deepEqual(l.names, [...order().slice(0, 10), nameOf(c)(edited)]);
        });
      }
    });
  }
});

test('every list that uses the limiter is in this test', () => {
  const walk = (dir) => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx$/.test(n) ? [p] : [];
  });
  const users = walk(SRC)
    .filter((p) => !p.endsWith('ZoneListLimit.tsx'))
    .map((p) => ({ file: relative(SRC, p).replaceAll('\\', '/'), count: (readFileSync(p, 'utf8').match(/\buse(Zone|List)Limit\(/g) ?? []).length }))
    .filter((x) => x.count > 0);
  const covered = (file) => LISTS.filter((c) => c.file === file).length;
  assert.deepEqual(users.filter((u) => covered(u.file) < u.count).map((u) => `${u.file}: ${u.count} lists, ${covered(u.file)} tested`), []);
});

test('every list whose items hold a form is tested for keeping the item being edited', () => {
  const forms = new Set(LISTS.map((c) => c.file).filter((f) => /<form\b/.test(readFileSync(join(SRC, f), 'utf8'))));
  const kept = new Set(LISTS.filter((c) => c.keep).map((c) => c.file));
  assert.deepEqual([...forms].filter((f) => !kept.has(f)), []);
});
