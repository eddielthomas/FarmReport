// =============================================================================
// attention: which farms, suppliers and sourcing regions need a look first.
// -----------------------------------------------------------------------------
//   GET /farm/attention             every farm of the account with its level and reasons
//   GET /farm/attention/suppliers   farms at each level, by supplier
//   GET /farm/attention/regions     farms at each level, by sourcing region
//   report kind 'attention'         "Fields requiring attention", for the whole account
//
// The rule is in rules.mjs (pure), the reading in gather.mjs, the report in report.mjs.
// Nothing is stored: the levels come fresh from the alerts and readings each time.
// The empty risk and yield tables (207_farm_rollup.sql) are left alone: a level is not
// a score, and we cannot work out yield or money.
// Notes: docs/features/attention.md
// =============================================================================

import { ok } from '../../kit.mjs';
import { gather, groupsOf } from './gather.mjs';
import { LIMITS, tally, gaps, rollUp } from './rules.mjs';
import { compose, summaryOf } from './report.mjs';

// The start page asks all three at once. They share one reading instead of three.
const underway = new Map();
function levels(req) {
  // Someone limited to one supplier reads only that supplier's farms: never share theirs.
  const key = `${req.tenant.id}:${req.tenant.supplier_id ?? ''}`;
  if (!underway.has(key)) underway.set(key, gather({ tenant: req.tenant }).finally(() => underway.delete(key)));
  return underway.get(key);
}

const notes = (g) => gaps(g.farms, { capped: g.capped, limit: g.limit, inactive: g.inactive });

// How many farms of a group are not active, and so not counted in it.
const idle = (g, key) => (id) => g.inactiveBy.filter((x) => (x[key] ?? null) === id).reduce((n, x) => n + x.n, 0);

async function list(req, res) {
  const g = await levels(req);
  ok(res, {
    as_of: g.asOf,
    counts: tally(g.farms),
    farms: g.farms.map((f) => ({
      id: f.id, name: f.name, supplier_id: f.supplierId, supplier: f.supplier, region_id: f.regionId, region: f.region,
      level: f.level, reasons: f.reasons, drop: f.drop, fields: f.fields.length,
    })),
    missing: notes(g),
    limits: { watch_drop: LIMITS.watchDrop, big_drop: LIMITS.bigDrop, back_days: LIMITS.backDays, stale_days: LIMITS.staleDays },
  });
}

// The account's own list, and any group a farm names that the list was too long to hold.
function known(listed, farms, pick) {
  const all = new Map(listed.map((x) => [x.id, x]));
  for (const f of farms) { const x = pick(f); if (x.id && !all.has(x.id)) all.set(x.id, x); }
  return [...all.values()];
}

async function suppliers(req, res) {
  const [g, { suppliers: listed }] = await Promise.all([levels(req), groupsOf(req)]);
  const all = known(listed, g.farms, (f) => ({ id: f.supplierId, name: f.supplier, region_id: f.regionId, region: f.region }));
  const off = idle(g, 'supplier_id');
  const rows = rollUp(g.farms, all, (f) => f.supplierId).map((s) => ({ ...s, region_id: s.region_id ?? null, region: s.region ?? null, inactive: off(s.id) }));
  ok(res, { as_of: g.asOf, suppliers: rows, missing: notes(g) });
}

async function regions(req, res) {
  const [g, { suppliers: listed, regions: named }] = await Promise.all([levels(req), groupsOf(req)]);
  const all = known(named, g.farms, (f) => ({ id: f.regionId, name: f.region }));
  const within = (id) => listed.filter((s) => (s.region_id ?? null) === id).length;
  const off = idle(g, 'region_id');
  ok(res, {
    as_of: g.asOf,
    regions: rollUp(g.farms, all.map((r) => ({ id: r.id, name: r.name })), (f) => f.regionId).map((r) => ({ ...r, suppliers: within(r.id), inactive: off(r.id) })),
    missing: notes(g),
  });
}

// The report is always about the moment it is made. We do not keep how farms, fields,
// statuses and plans stood on an earlier day, so a period that ended more than a day ago
// is refused (422, nothing made, nothing charged) rather than answered with today's
// farms under a past date. The reports page and schedules always end the period now; a
// day of slack allows for a browser's clock. Where the period starts changes nothing: a
// fall is always measured over the five weeks before a field's newest reading.
const PAST_SLACK_MS = 86_400_000;
async function build(req, { periodEnd }) {
  const end = Date.parse(periodEnd);
  if (Number.isFinite(end) && end < Date.now() - PAST_SLACK_MS) return { empty: true };
  const g = await gather({ tenant: req.tenant });
  const body = compose(g);
  return body ? { title: 'Fields requiring attention', summary: summaryOf(body), body } : { empty: true };
}

const route = (path, handler) => ({ method: 'GET', path, capability: 'buyer-portfolio', reading: true, needs: 'view', handler });

export default {
  name: 'attention',
  routes: [
    route('/farm/attention', list),
    route('/farm/attention/suppliers', suppliers),
    route('/farm/attention/regions', regions),
  ],
  reports: { attention: { capability: 'report.attention', scope: 'account', build } },
};
