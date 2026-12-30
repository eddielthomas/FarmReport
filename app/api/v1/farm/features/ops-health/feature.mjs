// =============================================================================
// ops-health/feature.mjs: is the machinery working? For Report.Farm staff.
// -----------------------------------------------------------------------------
//   GET /farm/ops-health                    every check: its numbers, what is wrong, the first few rows
//   GET /farm/ops-health/:section           the list behind a number   ?kind=&limit=
//
// It only reads. Nothing here writes, retries or repairs: that is done where the work is.
//
// Staff see every customer, so these queries run on the platform's own connection (q),
// as platform/admin.mjs does, and not inside one customer's withTenantConn. That is why
// both routes need 'operator' and neither takes a customer or a farm from the caller.
//
// What counts as wrong, and what is removed from a row before it is sent, is decided in
// rules.mjs. No secret, token, message body or internal id leaves this file.
// =============================================================================

import { q, ok, badReq, notFound, send } from '../../kit.mjs';
import { LIMITS, SECTIONS, SECTION_IDS, listQuery, overall, section } from './rules.mjs';

const PREVIEW = 5;   // rows shown under each check on the page

// One query per check: every row that could matter, each with the `kind` that says why.
// The numbers on the page are counts of those kinds and a list is the same rows, so a
// number and the list behind it cannot disagree. $1 is the check's limit (rules.mjs).
//
// Forecasts and land lookups count only for farms that should be getting them now: an
// active farm of an active customer who may use the feature. A forecast that went old
// because its feature was switched off is not a fault.
const READ = {
  // Runs of the last week, and any still marked running however old.
  scans: {
    sql: `SELECT s.started_at AS at, s.status, s.error, s.result_summary->'needed' AS needed, s.result_summary->'available' AS available,
                 t.display_name AS customer, f.name AS farm, COALESCE(c.name, s.source) AS scan,
                 CASE WHEN s.status IN ('failed', 'skipped') THEN s.status
                      WHEN s.status = 'running' AND s.started_at < now() - $1::int * interval '1 hour' THEN 'stuck' END AS kind
            FROM farm.scan s
            JOIN iam.tenant t ON t.id = s.tenant_id
            JOIN farm.farm_profile f ON f.id = s.farm_id AND f.tenant_id = s.tenant_id
            LEFT JOIN platform.capability c ON c.id = s.source
           WHERE s.started_at > now() - interval '7 days' OR s.status = 'running'`,
    order: 'k.at DESC, k.customer, k.farm',
    extra: `, (SELECT COALESCE(json_object_agg(o.status, json_build_object('day', o.day, 'week', o.week)), '{}'::json)
                 FROM (SELECT r.status, count(*) FILTER (WHERE r.at > now() - interval '1 day')::int AS day, count(*)::int AS week
                         FROM r WHERE r.at > now() - interval '7 days' GROUP BY r.status) o) AS outcomes`,
  },
  // old: nothing usable (never fetched, or older than the limit). failed: the last refresh
  // failed but the forecast before it is still in use. A refresh under way is neither, and
  // neither is a place the source does not cover (supported = false), even when looking it
  // up again failed: that farm is owed no forecast (weather.mjs leaves supported alone then).
  forecasts: {
    sql: `SELECT w.fetched_at AS at, w.error, w.next_try_at, t.display_name AS customer, f.name AS farm,
                 CASE WHEN w.supported AND (w.fetched_at <= now() - $1::int * interval '1 hour'
                           OR (w.fetched_at IS NULL AND (w.error IS NOT NULL OR w.next_try_at < now()))) THEN 'old'
                      WHEN w.supported AND w.error IS NOT NULL THEN 'failed' END AS kind
            FROM farm.weather_forecast w
            JOIN farm.farm_profile f ON f.id = w.farm_id AND f.tenant_id = w.tenant_id AND f.status = 'active'
            JOIN iam.tenant t ON t.id = w.tenant_id AND t.status IN ('active', 'trial')
           WHERE (w.error IS NOT NULL OR w.fetched_at IS NULL OR w.fetched_at <= now() - $1::int * interval '1 hour')
             AND platform.access('weather-alerts', w.tenant_id, w.farm_id, false, false) = 'ok'`,
    order: 'k.at ASC NULLS FIRST, k.customer, k.farm',
  },
  // failed: a part (soil, crop history, slope) has no answer at all. stuck: a lookup began
  // and never finished. A part that failed but kept its earlier answer leaves no trace.
  land: {
    sql: `SELECT p.working_since AS at, p.next_try_at, t.display_name AS customer, f.name AS farm, z.name AS field,
                 ARRAY(SELECT v.part FROM (VALUES (1, 'soil', p.soil), (2, 'crops', p.crops), (3, 'terrain', p.terrain)) v(n, part, got)
                        WHERE v.got->>'failed' = 'true' ORDER BY v.n) AS parts,
                 CASE WHEN p.working_since < now() - $1::int * interval '1 minute' THEN 'stuck'
                      WHEN 'true' IN (p.soil->>'failed', p.crops->>'failed', p.terrain->>'failed') THEN 'failed' END AS kind
            FROM farm.land_profile p
            JOIN farm.farm_profile f ON f.id = p.farm_id AND f.tenant_id = p.tenant_id AND f.status = 'active'
            JOIN iam.tenant t ON t.id = p.tenant_id AND t.status IN ('active', 'trial')
            LEFT JOIN farm.zone z ON z.id = p.outline_id AND z.tenant_id = p.tenant_id
           WHERE (z.id IS NOT NULL OR (p.outline_id = p.farm_id AND NOT EXISTS (SELECT 1 FROM farm.zone o WHERE o.farm_id = p.farm_id)))
             AND (p.working_since IS NOT NULL OR 'true' IN (p.soil->>'failed', p.crops->>'failed', p.terrain->>'failed'))
             AND platform.access('land-profile', p.tenant_id, p.farm_id, false, false) = 'ok'`,
    order: 'k.next_try_at ASC, k.customer, k.farm, k.field',
  },
  // waiting: not tried yet, or being sent. retrying: failed at least once and will be tried
  // again. set_aside: given up on, within the limit of days. The message itself is never read.
  emails: {
    sql: `SELECT o.created_at AS at, o.kind AS about, o.recipient_email AS "to", o.attempts, o.last_error AS error,
                 CASE WHEN o.status IN ('queued', 'sending') THEN o.next_attempt_at END AS next_try_at, t.display_name AS customer,
                 CASE WHEN o.status IN ('dead_letter', 'failed') THEN CASE WHEN o.updated_at > now() - $1::int * interval '1 day' THEN 'set_aside' END
                      WHEN o.status = 'queued' AND o.attempts > 0 THEN 'retrying'
                      WHEN o.status IN ('queued', 'sending') THEN 'waiting' END AS kind
            FROM email.outbox o JOIN iam.tenant t ON t.id = o.tenant_id
           WHERE o.status IN ('queued', 'sending')
              OR (o.status IN ('dead_letter', 'failed') AND o.updated_at > now() - $1::int * interval '1 day')`,
    order: 'k.at ASC, k.customer',
    extra: `, (SELECT min(k.at) FROM k WHERE k.kind IN ('waiting', 'retrying')) AS oldest_waiting_at`,
  },
  // A subscriber is "<feature>:<event type>". waiting: events of its type it has not handled.
  events: {
    sql: `SELECT c.subscriber, c.failures, c.last_error AS error, CASE WHEN c.failures > 0 THEN c.next_try_at END AS next_try_at, w.waiting, w.oldest_at AS at,
                 CASE WHEN c.failures > 0 THEN 'failing' WHEN w.oldest_at < now() - $1::int * interval '1 minute' THEN 'behind' END AS kind
            FROM platform.event_cursor c
            LEFT JOIN LATERAL (SELECT count(*)::int AS waiting, min(e.created_at) AS oldest_at FROM platform.event e
                                WHERE e.type = substr(c.subscriber, strpos(c.subscriber, ':') + 1) AND e.id > c.last_id) w ON true`,
    order: 'k.waiting DESC, k.subscriber',
    extra: ', (SELECT count(*)::int FROM r) AS subscribers',
  },
  // late, checked first: the schedule was due more than the limit ago and nothing has picked
  // it up. The scheduler moves next_run_at forward the moment it takes a schedule, so a
  // time in the past means it is not taking them (report-schedule.mjs), whatever the last
  // run said. Also late: no reason recorded and no report for longer than the schedule's
  // own day, week or month (its builds are failing and being retried quietly).
  // skipped: the last run was not made, for a reason someone can act on. empty: there was
  // nothing to report.
  reports: {
    sql: `SELECT s.last_run_at AS at, s.created_at AS since, s.report_type AS report, s.cadence, s.last_skip_reason AS reason, s.next_run_at AS next_try_at,
                 t.display_name AS customer, f.name AS farm, unclaimed,
                 CASE WHEN unclaimed THEN 'late'
                      WHEN s.last_skip_reason = 'nothing_to_report' THEN 'empty'
                      WHEN s.last_skip_reason IS NOT NULL THEN 'skipped'
                      WHEN COALESCE(s.last_run_at, s.created_at) < now() - $1::int * interval '1 hour'
                           - CASE s.cadence WHEN 'weekly' THEN interval '7 days' WHEN 'monthly' THEN interval '1 month' ELSE interval '1 day' END THEN 'late' END AS kind
            FROM farm.report_schedule s
            JOIN iam.tenant t ON t.id = s.tenant_id AND t.status IN ('active', 'trial')
            LEFT JOIN farm.farm_profile f ON f.id = s.farm_id AND f.tenant_id = s.tenant_id
            CROSS JOIN LATERAL (SELECT s.next_run_at < now() - $1::int * interval '1 hour' AS unclaimed) u
           WHERE s.active`,
    order: 'k.at ASC NULLS FIRST, k.customer, k.farm',
  },
  // Credits set aside for work that has not finished. overdue: past the hours after which
  // the platform should have given them back.
  credits: {
    sql: `SELECT h.created_at AS at, h.held, h.charged, t.display_name AS customer, f.name AS farm, c.name AS work,
                 CASE WHEN h.created_at < now() - $1::int * interval '1 hour' THEN 'overdue' ELSE 'open' END AS kind
            FROM billing.credit_hold h
            JOIN iam.tenant t ON t.id = h.tenant_id
            JOIN platform.capability c ON c.id = h.capability_id
            LEFT JOIN farm.farm_profile f ON f.id = h.farm_id AND f.tenant_id = h.tenant_id
           WHERE h.status = 'held'`,
    order: 'k.at ASC, k.customer',
    extra: `, (SELECT COALESCE(sum(k.held), 0)::int FROM k WHERE k.kind = 'overdue' AND k.charged) AS credits_overdue`,
  },
};

// → the section as the page gets it: counts of every kind, and up to `limit` rows of `kinds`.
async function read(id, kinds, limit) {
  const { sql, order, extra = '' } = READ[id];
  const { rows: [got] } = await q(
    `WITH r AS (${sql}), k AS (SELECT * FROM r WHERE kind IS NOT NULL)
     SELECT now() AS asked_at,
            (SELECT COALESCE(json_object_agg(n.kind, n.n), '{}'::json) FROM (SELECT kind, count(*)::int AS n FROM k GROUP BY kind) n) AS counts,
            (SELECT COALESCE(json_agg(x ORDER BY x.pos), '[]'::json)
               FROM (SELECT k.*, row_number() OVER (ORDER BY ${order}) AS pos FROM k WHERE k.kind = ANY($2::text[]) ORDER BY pos LIMIT $3) x) AS rows${extra}`,
    [LIMITS[SECTIONS[id].limit], kinds, limit]);
  return section(id, got, got.asked_at.getTime());   // the database's clock, the one the rows were written by
}

const failed = (id, e) => console.error(`[ops-health] ${id} could not be checked:`, e?.message ?? e);

// GET /farm/ops-health. A check whose query fails is reported as not run; it never
// takes the others down, and the page then cannot say "nothing wrong".
async function summary(_req, res) {
  const sections = [];
  for (const id of SECTION_IDS) {
    try { sections.push(await read(id, SECTIONS[id].kinds, PREVIEW)); } catch (e) { failed(id, e); sections.push({ id, unavailable: true }); }
  }
  ok(res, { checked_at: new Date().toISOString(), limits: LIMITS, ...overall(sections), sections });
}

// GET /farm/ops-health/:section?kind=&limit=
async function list(req, res, { section: id }) {
  const asked = listQuery(id, new URL(req.url, 'http://x').searchParams);
  if (asked.error === 'unknown_section') return notFound(res);
  if (asked.error) return badReq(res, asked.error);
  let s;
  try { s = await read(id, asked.kinds, asked.limit); } catch (e) { failed(id, e); return send(res, 503, { success: false, error: 'check_unavailable' }); }
  ok(res, { ...s, kind: asked.kind, total: asked.kinds.reduce((a, k) => a + s.counts[k], 0), limits: LIMITS, checked_at: new Date().toISOString() });
}

export default {
  name: 'ops-health',
  routes: [
    { method: 'GET', path: '/farm/ops-health', needs: 'operator', handler: summary },
    { method: 'GET', path: '/farm/ops-health/:section(slug)', needs: 'operator', handler: list },
  ],
};
