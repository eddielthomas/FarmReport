// =============================================================================
// stewardship: evidence of green cover between one cash crop and the next.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/stewardship?season=2026    each zone's dates, its clear passes and what they show
//   PUT /farm/farms/:farmId/stewardship/:zoneId        { season, cash_off, next_in }
//   report 'verification'                              the same evidence for one season, stored whole
//
// Built only on stored greenness readings (decision D1): nothing is fetched and no
// image is opened. What a reading may be taken to show is decided in rules.mjs.
// Tillage and every other practice are left out: these readings cannot show them.
// =============================================================================

import { ok, badReq, notFound, readBody, withTenantConn, recordAudit, access, actor, farmOf, zonesOf, cropHealthByZone } from '../../kit.mjs';
import * as rules from './rules.mjs';
import { compose } from './report.mjs';

// Readings are read to three weeks past the last window, so its final pass can be confirmed.
const TAIL_DAYS = 21;
const today = () => rules.dayOf(Date.now());
const yearOf = (day) => Number(day.slice(0, 4));

// Every zone of one farm for one season: its dates (the customer's, or the defaults),
// the days looked at, and what the passes on those days show. `from` and `until` are
// days; nothing after `until` is looked at. (Exported for its tests.)
export async function evidence(c, { tenantId, farmId, season, from = null, until }) {
  const zones = await zonesOf(c, farmId, tenantId);
  if (!zones.length) return [];
  const { rows: saved } = await c.query(
    `SELECT zone_id, cash_off::text AS cash_off, next_in::text AS next_in FROM farm.stewardship_window
      WHERE farm_id = $1 AND tenant_id = $2 AND season = $3`, [farmId, tenantId, season]);
  const given = new Map(saved.map((w) => [w.zone_id, { cash_off: w.cash_off, next_in: w.next_in, is_default: false }]));
  const windows = new Map(zones.map((z) => [z.id, given.get(z.id) ?? rules.defaultWindow(season)]));
  const all = [...windows.values()];
  const first = all.map((w) => w.cash_off).sort()[0]; const last = all.map((w) => w.next_in).sort().at(-1);
  const crop = await cropHealthByZone(c, { tenantId, farmId, from: `${first}T00:00:00Z`, to: `${rules.addDays(last, TAIL_DAYS)}T00:00:00Z` });
  const readings = new Map(crop.map((z) => [z.zone_id, z.readings]));
  return zones.map((z) => {
    const win = windows.get(z.id);
    const looked = rules.lookRange(win, { from, until });
    // The fall when the cash crop comes off is expected, so it is not held back as a
    // surprise: the passes after it are checked against each other, not against the
    // standing crop. A sharp drop later on still waits for a second pass to agree.
    // The check always starts the day after the cash crop came off, whatever days are
    // looked at, so a report and the panel judge the same pass the same way.
    const after = rules.addDays(win.cash_off, 1);
    const since = looked ? rules.checkPasses(rules.onePerDay((readings.get(z.id) ?? [])
      .filter((x) => Number.isFinite(x.value) && rules.dayOf(x.date) >= after).map(({ status, ...x }) => x))) : [];
    const r = looked ? rules.judge(since, looked) : null;
    return {
      zone_id: z.id, name: z.name, acres: Number(z.acres.toFixed(1)), ...win, phase: rules.phase(win, until), looked,
      // No days to look at: the counts are unknown, not zero.
      verdict: r?.verdict ?? null, clear: r?.clear ?? null, green: r?.green ?? null, gap: r?.gap ?? null, says: rules.say(r), passes: r?.passes ?? [],
    };
  });
}

async function show(req, res, { farmId }) {
  const day = today(); const year = yearOf(day);
  const asked = new URL(req.url, 'http://x').searchParams.get('season');
  const season = asked === null ? null : /^\d{4}$/.test(asked) ? Number(asked) : NaN;
  if (season !== null && !rules.isSeason(season, year)) return badReq(res, 'invalid_season');
  const tenantId = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;        // not this customer's farm
    const { rows: [o] } = await c.query(
      `SELECT EXTRACT(YEAR FROM min(acquired_at) AT TIME ZONE 'UTC')::int AS first_year,
              EXISTS (SELECT 1 FROM farm.stewardship_window w
                       WHERE w.farm_id = $1 AND w.tenant_id = $2 AND w.season = $3 AND w.cash_off < $4::date) AS begun
         FROM farm.observation WHERE farm_id = $1 AND tenant_id = $2 AND measurement = 'ndvi'
          AND acquired_at >= (SELECT platform.history_from($2))`, [farmId, tenantId, year, day]);
    // Shown first: this year's season once a zone's cash crop is off, else the latest by the default dates.
    const use = season ?? (o.begun ? year : rules.seasonAt(day));
    return { season: use, seasons: rules.seasonChoices(year, o.first_year), today: day, green_line: rules.GREEN,
      zones: await evidence(c, { tenantId, farmId, season: use, until: day }) };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

async function setWindow(req, res, { farmId, zoneId }) {
  const body = await readBody(req).catch(() => null);
  const b = body && typeof body === 'object' && !Array.isArray(body) && !Buffer.isBuffer(body) ? body : {};
  const win = { season: b.season, cash_off: b.cash_off, next_in: b.next_in };
  const why = rules.checkWindow(win, yearOf(today()));
  if (why) return badReq(res, why);
  const row = await withTenantConn(req, async (c) => {
    const { rows } = await c.query(
      `INSERT INTO farm.stewardship_window (zone_id, season, tenant_id, farm_id, cash_off, next_in, updated_by)
       SELECT z.id, $4, z.tenant_id, z.farm_id, $5, $6, $7 FROM farm.zone z WHERE z.id = $1 AND z.farm_id = $2 AND z.tenant_id = $3
       ON CONFLICT (zone_id, season) DO UPDATE SET cash_off = EXCLUDED.cash_off, next_in = EXCLUDED.next_in,
         updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING zone_id, season, cash_off::text AS cash_off, next_in::text AS next_in`,
      [zoneId, farmId, req.tenant.id, win.season, win.cash_off, win.next_in, actor(req)]);
    return rows[0];
  });
  if (!row) return notFound(res);                                   // no such zone on this customer's farm
  recordAudit({ req, action: 'farm.stewardship_window.set', resource: 'farm.stewardship_window', resourceId: zoneId, payload: win });
  ok(res, { ...row, is_default: false });
}

// The report looks only at days inside its own period, so its heading is always true.
// With no season asked for, it is the latest one begun by the end of the period.
async function build(req, { farmId, periodStart, periodEnd, input }) {
  const tenantId = req.tenant.id; const day = today();
  // As the customer: staff making one for someone must not put in what they did not buy.
  if ((await access({ tenant: req.tenant }, 'stewardship', { farmId, reading: true })) !== 'ok') return { empty: true };
  const until = [rules.dayOf(periodEnd), day].sort()[0];
  // input: nothing, or { season }. build() cannot refuse with 400, so input it does not
  // understand makes nothing (and costs nothing) rather than a report for another season.
  const plain = input !== null && typeof input === 'object' && !Array.isArray(input);
  if (input != null && (!plain || Object.keys(input).some((k) => k !== 'season'))) return { empty: true };
  const season = input?.season ?? rules.seasonAt(until);
  if (!rules.isSeason(season, yearOf(day))) return { empty: true };
  const g = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return null;
    const { rows: [t] } = await c.query('SELECT display_name FROM iam.tenant WHERE id = $1', [tenantId]);
    return { farm, account: t?.display_name ?? null, zones: await evidence(c, { tenantId, farmId, season, from: rules.dayOf(periodStart), until }) };
  });
  if (!g) return null;
  const body = compose({ ...g, season });
  return body ? { title: `Green cover evidence: ${g.farm.name}`, summary: body.highlights.join(' '), body } : { empty: true };
}

export default {
  name: 'stewardship',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/stewardship', capability: 'stewardship', reading: true, needs: 'view', handler: show },
    { method: 'PUT', path: '/farm/farms/:farmId/stewardship/:zoneId', capability: 'stewardship', needs: 'setup', handler: setWindow },
  ],
  reports: { verification: { capability: 'report.verification', scope: 'farm', build } },
};
