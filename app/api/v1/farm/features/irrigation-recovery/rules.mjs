// =============================================================================
// irrigation-recovery/rules.mjs: did a repair bring a block's soil response back? (RF2
// combination 7, "Irrigation recovery": "Pre/post repair matched with neighboring unchanged
// controls and placebo dates. Schedule follow-up and show restored response or unresolved
// status. Require work-order timestamps.")
// -----------------------------------------------------------------------------
// The response is response-iq's: at one depth, a watering "responds" when at least 2 of its
// 3 probes rose by 0.003 or more (the kit's majority rule, farm.py `hit`). Only waterings
// response-iq counts in its tallies are used: rain-free, no other watering inside their
// period, and the depth judged (three probes, each with a rise). Features may not import from
// each other's folders, so the rule is repeated here; tests keep the two alike.
//
// For each depth of the repaired block:
//   before  the last 5 such waterings before the fault was found (within 60 days, and after
//           any earlier repair of the block was finished);
//   after   the first 5 after the repair was finished (within 60 days, and before any later
//           repair of the block). Waterings while the work order was open are left out.
//   comparison blocks: up to the 3 nearest other blocks with probes at the same depth and no
//           repair recorded over the same dates, each with at least 2 such waterings in both
//           periods. Their change in share over the same dates is taken off the block's own.
//   placebo dates: the same before/after split made at earlier dates of the block's own
//           history with no repair (up to 180 days back), with the same comparison blocks.
// A depth is:
//   restored        after: responds in at least 2 of 3 waterings; the gain beyond the
//                   comparison blocks is 0.5 or more and larger than at every placebo date
//                   (at least 3 placebo dates);
//   not_restored    after: responds in fewer than 2 of 3 waterings (the response has not come back);
//   too_early       fewer than 3 waterings since the repair and the 60 days not over: a follow-up date;
//   not_enough_data with a reason (few before, few after, no comparison block, few placebo
//                   dates, or the gain is not beyond the comparison blocks or placebo dates);
//   was_responding  it responded in at least 2 of 3 waterings before the fault: nothing to restore.
// Every number is a PROVISIONAL triage setting chosen here (RF2 board), not fitted to any farm.
// Nothing here says why a response came back or did not.
// Pure.
// =============================================================================

import { finding, unavailable } from '../_rf2/shared.mjs';

export const RISE = 0.003;
export const DEEP_FROM_CM = 45;
export const N_PRE = 5;
export const N_POST = 5;
export const MIN_PRE = 3;
export const MIN_POST = 3;
export const MIN_CONTROL = 2;
export const MAX_CONTROLS = 3;
export const MIN_PLACEBOS = 3;
export const MAX_PLACEBOS = 12;
export const RESPONDING = 2 / 3;
export const MIN_GAIN = 0.5;
export const PRE_DAYS = 60;
export const POST_DAYS = 60;
export const PLACEBO_DAYS = 180;
export const FOLLOW_UP_FALLBACK_DAYS = 14;
export const STATES = Object.freeze(['restored', 'not_restored', 'too_early', 'not_enough_data']);

const DAY = 86_400_000;
export const band = (depthCm) => (depthCm >= DEEP_FROM_CM ? 'deep' : 'shallow');
export const inches = (cm) => `${Math.round((cm / 2.54) * 10) / 10} in`;
const round = (v, k = 3) => (v === null || v === undefined ? null : Math.round(v * 10 ** k) / 10 ** k + 0);
const ms = (t) => new Date(t).getTime();
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const rate = (xs) => xs.filter((x) => x.responds).length / xs.length;
const share = (xs) => ({ responded: xs.filter((x) => x.responds).length, of: xs.length });

// As response-iq: rain-free means a gauge covered it and read exactly 0.
const dry = (mm) => mm !== null && mm !== undefined && !(typeof mm === 'string' && mm.trim() === '') && Number.isFinite(Number(mm)) && Number(mm) === 0;

// The kit's majority rule for one depth → true | false | null (not judged).
export function responds(probes) {
  if (probes.length !== 3 || probes.some((p) => p.rise === null || p.rise === undefined)) return null;
  return probes.filter((p) => p.rise >= RISE - 1e-12).length >= 2;
}

// Waterings → Map(origin|zone → Map(depth → [{ at, responds, id }] oldest first)), only those
// response-iq counts: an event, rain-free, not overlapped, and the depth judged.
export function series(windows) {
  const out = new Map();
  for (const w of windows) {
    if (w.kind !== 'event' || !w.zone_id || !dry(w.rain_mm) || w.overlapped === true) continue;
    const at = new Map();
    for (const p of w.probes) { if (!at.has(p.depth_cm)) at.set(p.depth_cm, []); at.get(p.depth_cm).push(p); }
    for (const [depth, ps] of at) {
      const r = responds(ps);
      if (r === null) continue;
      const k = `${w.origin}|${w.zone_id}`;
      if (!out.has(k)) out.set(k, new Map());
      const z = out.get(k);
      if (!z.has(depth)) z.set(depth, []);
      z.get(depth).push({ at: ms(w.starts_at), responds: r, id: w.id });
    }
  }
  for (const z of out.values()) for (const list of z.values()) list.sort((a, b) => a.at - b.at);
  return out;
}

const live = (repairs) => repairs.filter((r) => !r.withdrawn_at);
// Is there a repair on this block over [a, b]?
const repairedIn = (repairs, zoneId, a, b) => live(repairs).some((r) => r.zone_id === zoneId && ms(r.found_at) <= b && ms(r.fixed_at) >= a);

// The comparison blocks' mean change over two spans, and which were used.
function comparison(controls, pre, post) {
  const used = [];
  for (const c of controls) {
    const a = c.list.filter((x) => x.at >= pre[0] && x.at <= pre[1]);
    const b = c.list.filter((x) => x.at >= post[0] && x.at <= post[1]);
    if (a.length < MIN_CONTROL || b.length < MIN_CONTROL) continue;
    used.push({ zone_id: c.zone_id, before: share(a), after: share(b), change: rate(b) - rate(a) });
    if (used.length >= MAX_CONTROLS) break;
  }
  return used.length ? { used, change: mean(used.map((u) => u.change)) } : null;
}

// One depth of one repair.
//   ctx: { list: this block's series at this depth, neighbours: [{ zone_id, list }] nearest first,
//          repairs: every repair of the farm, now }
export function assessDepth(repair, depthCm, { list, neighbours, repairs, now }) {
  const found = ms(repair.found_at); const fixed = ms(repair.fixed_at);
  const others = live(repairs).filter((r) => r.id !== repair.id && r.zone_id === repair.zone_id);
  const prevCut = Math.max(-Infinity, ...others.filter((r) => ms(r.fixed_at) < found).map((r) => ms(r.fixed_at)));
  const nextCut = Math.min(Infinity, ...others.filter((r) => ms(r.found_at) > fixed).map((r) => ms(r.found_at)));
  const pre = list.filter((x) => x.at < found && x.at > prevCut && x.at >= found - PRE_DAYS * DAY).slice(-N_PRE);
  const post = list.filter((x) => x.at > fixed && x.at < nextCut && x.at <= fixed + POST_DAYS * DAY).slice(0, N_POST);
  const base = { depth_cm: depthCm, band: band(depthCm), before: share(pre), after: share(post) };
  if (pre.length < MIN_PRE) return { ...base, state: 'not_enough_data', detail: 'few_before' };
  const preRate = rate(pre);
  if (preRate >= RESPONDING - 1e-9) return { ...base, state: 'was_responding', detail: null };
  if (post.length < MIN_POST) {
    const open = now < fixed + POST_DAYS * DAY && now < nextCut;
    if (!open) return { ...base, state: 'not_enough_data', detail: 'few_after' };
    return { ...base, state: 'too_early', detail: null, follow_up: followUp(list, { found, fixed, post, prevCut, now }) };
  }
  const postRate = rate(post);
  // Comparison blocks with no repair over the whole of these dates.
  const span = [pre[0].at, post.at(-1).at];
  const unchanged = neighbours.filter((n) => n.zone_id !== repair.zone_id && !repairedIn(repairs, n.zone_id, span[0], span[1]));
  const cmp = comparison(unchanged, [pre[0].at, found], [fixed, post.at(-1).at]);
  const gain = cmp ? postRate - preRate - cmp.change : null;
  const withCmp = { ...base, comparison: cmp ? { blocks: cmp.used, change: round(cmp.change) } : null, gain: round(gain) };
  if (postRate < RESPONDING - 1e-9) return { ...withCmp, state: 'not_restored', detail: null };
  if (!cmp) return { ...withCmp, state: 'not_enough_data', detail: 'no_comparison_block' };
  // Placebo dates: the same split at earlier dates of this block with no repair.
  const hist = list.filter((x) => x.at > prevCut && x.at < found && x.at >= found - PLACEBO_DAYS * DAY);
  const placebos = [];
  for (let k = MIN_PRE; k <= hist.length - MIN_POST; k++) {
    const a = hist.slice(Math.max(0, k - N_PRE), k); const b = hist.slice(k, k + N_POST);
    if (b.length < MIN_POST || repairedIn(repairs, repair.zone_id, a[0].at, b.at(-1).at)) continue;
    const cs = unchanged.filter((n) => !repairedIn(repairs, n.zone_id, a[0].at, b.at(-1).at));
    const pc = comparison(cs, [a[0].at, a.at(-1).at], [b[0].at, b.at(-1).at]);
    if (!pc) continue;
    placebos.push({ at: new Date(b[0].at).toISOString(), gain: round(rate(b) - rate(a) - pc.change) });
  }
  const kept = placebos.slice(-MAX_PLACEBOS);
  const placebo = { dates: kept.length, largest_gain: kept.length ? Math.max(...kept.map((p) => p.gain)) : null };
  const out = { ...withCmp, placebo };
  if (kept.length < MIN_PLACEBOS) return { ...out, state: 'not_enough_data', detail: 'few_placebo_dates' };
  if (gain >= MIN_GAIN - 1e-9 && gain > placebo.largest_gain + 1e-9) return { ...out, state: 'restored', detail: null };
  return { ...out, state: 'not_enough_data', detail: 'change_not_beyond_comparison' };
}

// When enough waterings since the repair are expected: from how often this block was watered
// before the fault (the median gap of its counted waterings), from the last one seen. Never
// before today, never past the 60 days.
export function followUp(list, { found, fixed, post, prevCut = -Infinity, now }) {
  const before = list.filter((x) => x.at < found && x.at > prevCut).slice(-11);
  const gaps = before.slice(1).map((x, i) => x.at - before[i].at);
  const need = MIN_POST - post.length;
  const from = post.length ? post.at(-1).at : fixed;
  const due = gaps.length ? from + need * median(gaps) : fixed + FOLLOW_UP_FALLBACK_DAYS * DAY;
  return {
    due: new Date(Math.min(Math.max(due, now), fixed + POST_DAYS * DAY)).toISOString(),
    waterings_needed: need,
    basis: gaps.length ? 'estimated from how often this block was watered before the repair' : `${FOLLOW_UP_FALLBACK_DAYS} days after the repair, as this block's watering pattern is not known`,
  };
}

// --- words -------------------------------------------------------------------------

const ALT_RESTORED = Object.freeze([
  'A change in how long or how often the block was watered.',
  'Probes moved or put back in during the repair.',
]);
const ALT_NOT = Object.freeze([
  'The repair may not have fixed the fault, or another fault remains.',
  'The probes may sit outside the patch the water wets now.',
  'A probe may not be in good contact with the soil since the work.',
]);
export const WHY = Object.freeze({
  few_before: 'Fewer than 3 rain-free waterings were judged at this depth in the 60 days before the problem was found, so there is nothing to compare with.',
  few_after: 'Fewer than 3 rain-free waterings were judged at this depth in the 60 days after the repair.',
  no_comparison_block: 'No nearby block with probes at this depth and no repair had enough waterings over the same dates to compare with.',
  few_placebo_dates: 'This block\'s earlier history is too short to check the change against dates with no repair.',
  change_not_beyond_comparison: 'The response is back, but it changed no more than in the comparison blocks or on earlier dates with no repair, so this cannot be put down to the repair.',
  was_responding: 'The probes were already rising after most waterings before the problem was found, so this view cannot show what the repair changed.',
  no_probes: 'No depth in this block has three probes judged after rain-free waterings, so its response cannot be followed.',
});
const of = (s) => `${s.responded} of ${s.of}`;
export const shortDay = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

// One depth's words, in the RF2 frame.
export function depthWords(d, { fixedAt }) {
  const at = inches(d.depth_cm);
  const before = `before it ${of(d.before)}`;
  const support = {
    rule: 'at least 2 of 3 probes rise by 0.003 or more after a rain-free watering', before: d.before, after: d.after,
    comparison: d.comparison ?? null, placebo: d.placebo ?? null, gain: d.gain ?? null,
  };
  const cmpWords = !d.comparison ? ''
    : d.comparison.blocks.length === 1
      ? ` Over the same dates the nearest block with no repair went from ${of(d.comparison.blocks[0].before)} to ${of(d.comparison.blocks[0].after)}.`
      : ` Over the same dates the ${d.comparison.blocks.length} nearest blocks with no repair ${Math.round(d.comparison.change * 100) === 0 ? 'did not change on average' : `changed by ${d.comparison.change > 0 ? '+' : ''}${Math.round(d.comparison.change * 100)} percentage points on average`}.`;
  const common = { observedAt: fixedAt, support, provisional: true, source: 'probe and meter records, and the repair\'s work-order times' };
  if (d.state === 'restored') {
    return finding({
      ...common,
      observation: `At ${at}, the probes rose after ${of(d.after)} rain-free waterings since the repair (${before}).${cmpWords} On ${d.placebo.dates} earlier dates with no repair, the change was never this large.`,
      inference: 'The soil response came back after the repair, by more than in the comparison blocks or on dates with no repair.',
      alternatives: [...ALT_RESTORED],
      nextCheck: 'No follow-up needed beyond your usual checks.',
    });
  }
  if (d.state === 'not_restored') {
    return finding({
      ...common,
      observation: `At ${at}, the probes rose after ${of(d.after)} rain-free waterings since the repair (${before}).${cmpWords}`,
      inference: 'The soil response has not come back in the first waterings after the repair.',
      alternatives: [...ALT_NOT, ...(d.comparison && d.comparison.blocks.every((b) => b.after.responded / b.after.of < RESPONDING) ? ['The comparison blocks are not responding either, so the cause may be shared.'] : [])],
      nextCheck: 'Visit the block: check the repaired part held, the flow at the emitters near the probes, and that the probes are in good contact with the soil.',
    });
  }
  if (d.state === 'too_early') {
    return finding({
      ...common,
      observation: `At ${at}, ${d.after.of === 0 ? 'no rain-free watering has' : d.after.of === 1 ? 'one rain-free watering has' : `${d.after.of} rain-free waterings have`} been judged since the repair${d.after.of ? `, and the probes rose after ${d.after.responded}` : ''} (${before}). At least 3 are needed.`,
      inference: 'Too early to tell.',
      nextCheck: `Look again on or after ${shortDay(d.follow_up.due)}, after about ${d.follow_up.waterings_needed} more rain-free watering${d.follow_up.waterings_needed === 1 ? '' : 's'}.`,
    });
  }
  const why = WHY[d.detail ?? 'was_responding'];
  return finding({
    ...common,
    observation: d.before.of || d.after.of ? `At ${at}, the probes rose after ${of(d.after)} rain-free waterings since the repair (${before}).${cmpWords}` : `At ${at}: ${why}`,
    inference: d.before.of || d.after.of ? why : null,
    nextCheck: d.detail === 'no_comparison_block' ? 'Probes at the same depth in a nearby block would let this be checked.' : null,
  });
}

// One repair → { state, detail, partial, depths, follow_up, headline } | unavailable(...)
//   ctx: { series (from series()), neighbours: [zoneId] nearest first, repairs, now }
export function assess(repair, { series: all, neighbours, repairs, now }) {
  const zone = all.get(`${repair.origin}|${repair.zone_id}`);
  if (!zone || !zone.size) return { state: 'not_enough_data', detail: 'no_probes', partial: false, depths: [], follow_up: null, headline: WHY.no_probes };
  const depths = [...zone.entries()].sort((a, b) => a[0] - b[0]).map(([depthCm, list]) => {
    const near = neighbours.map((z) => ({ zone_id: z, list: all.get(`${repair.origin}|${z}`)?.get(depthCm) ?? [] })).filter((n) => n.list.length);
    const d = assessDepth(repair, depthCm, { list, neighbours: near, repairs, now });
    // The depth's own state (restored, too_early, ...) wins over the frame's 'shown'.
    return { ...depthWords(d, { fixedAt: new Date(repair.fixed_at).toISOString() }), ...d };
  });
  const judged = depths.filter((d) => d.state !== 'was_responding');
  const pick = (s) => judged.filter((d) => d.state === s);
  let state; let detail = null; let partial = false;
  if (!judged.length) { state = 'not_enough_data'; detail = 'was_responding'; }
  else if (pick('not_restored').length) state = 'not_restored';
  else if (pick('too_early').length) state = 'too_early';
  else if (pick('restored').length === judged.length) state = 'restored';
  else if (pick('restored').length) { state = 'restored'; partial = true; }
  else { state = 'not_enough_data'; detail = judged[0].detail; }
  const due = pick('too_early').map((d) => d.follow_up.due).sort().at(-1) ?? null;
  const follow_up = state === 'too_early' ? { due, basis: pick('too_early')[0].follow_up.basis }
    : state === 'not_restored' ? { due: new Date(now).toISOString(), basis: 'the response has not come back, so a visit is the next check' } : null;
  return { state, detail, partial, depths, follow_up, headline: headline(state, { partial, detail, depths }) };
}

export function headline(state, { partial = false, detail = null, depths = [] } = {}) {
  const where = (s) => depths.filter((d) => d.state === s).map((d) => inches(d.depth_cm)).join(' and ');
  if (state === 'restored') return partial ? `Restored at ${where('restored')}; not yet clear at the other depths.` : 'Restored: the soil response came back after the repair.';
  if (state === 'not_restored') return `Not restored at ${where('not_restored')}: the soil response has not come back.`;
  if (state === 'too_early') return 'Too early to tell: not enough rain-free waterings since the repair yet.';
  return `Not enough data to tell. ${WHY[detail] ?? ''}`.trim();
}

export const noConsent = () => unavailable('no_consent');

// --- reading what people send -------------------------------------------------------

export const MAX_WORK_ORDER = 64;
export const MAX_WHAT = 300;
export const MAX_SPAN_DAYS = 365;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (v) => typeof v === 'string' && ID.test(v);

const clean = (v) => v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
function text(v, max, name) {
  if (v === undefined || v === null) return { value: null };
  if (typeof v !== 'string') return { error: `${name}_must_be_text` };
  const t = clean(v);
  if (!t) return { value: null };
  if (t.length > max) return { error: `${name}_too_long` };
  return { value: t };
}
function time(v, name) {
  if (typeof v !== 'string' || !ISO_TIME.test(v)) return { error: `${name}_must_be_a_time_with_its_zone` };
  const t = Date.parse(v);
  if (!Number.isFinite(t)) return { error: `${name}_must_be_a_time_with_its_zone` };
  return { value: t };
}

// A new repair from a request. → { input } | { error }
export function readRepair(body, now) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return { error: 'invalid_body' };
  for (const k of Object.keys(body)) if (!['client_id', 'zone_id', 'found_at', 'fixed_at', 'work_order', 'what', 'visit_id'].includes(k)) return { error: 'unknown_field' };
  if (!isId(body.client_id)) return { error: 'client_id_must_be_an_id' };
  if (!isId(body.zone_id)) return { error: 'zone_id_must_be_an_id' };
  if (body.visit_id !== undefined && body.visit_id !== null && !isId(body.visit_id)) return { error: 'visit_id_must_be_an_id_or_null' };
  const found = time(body.found_at, 'found_at'); if (found.error) return found;
  const fixed = time(body.fixed_at, 'fixed_at'); if (fixed.error) return fixed;
  if (fixed.value > now + 10 * 60_000) return { error: 'fixed_at_is_in_the_future' };
  if (found.value > fixed.value) return { error: 'found_at_after_fixed_at' };
  if (fixed.value - found.value > MAX_SPAN_DAYS * DAY) return { error: 'work_order_longer_than_a_year' };
  if (found.value < now - 10 * 365 * DAY) return { error: 'found_at_too_old' };
  const order = text(body.work_order, MAX_WORK_ORDER, 'work_order'); if (order.error) return order;
  const what = text(body.what, MAX_WHAT, 'what'); if (what.error) return what;
  return {
    input: {
      clientId: body.client_id.toLowerCase(), zoneId: body.zone_id.toLowerCase(), visitId: body.visit_id?.toLowerCase() ?? null,
      foundAt: new Date(found.value).toISOString(), fixedAt: new Date(fixed.value).toISOString(), workOrder: order.value, what: what.value,
    },
  };
}
