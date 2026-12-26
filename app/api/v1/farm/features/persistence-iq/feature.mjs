// =============================================================================
// persistence-iq: zones that keep reading lower than their neighbours, pass after pass.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/persistence-iq            every zone, judged as of today
//   GET /farm/farms/:farmId/persistence-iq?as_of=D    the same, using readings up to day D only (replay)
//
// Read only: nothing is stored and nothing is alerted. Worked out from the kit's
// cropHealthByZone every time (checked readings, the plan's history limit). The rule and
// the peer are in rules.mjs; docs/features/persistence-iq.md says how and why.
// Public satellite data already in crop health, so no farm consent is asked.
// Part of RF2: every route answers 404 unless FARM_RF2=1.
// =============================================================================

import { withTenantConn, q, ok, badReq, notFound, farmOf, zonesOf, cropHealthByZone, historyFrom } from '../../kit.mjs';
import { rf2On, finding, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import {
  byDay, deficits, judge, answer, isDay,
  DEFICIT, WINDOW_DAYS, WINDOW_N, NEED, STALE_DAYS, MIN_PEERS, MAX_SERIES,
} from './rules.mjs';

const CAP = 'persistence-iq';
const EARLIEST = '2017-01-01';   // the first day of the imagery crop health reads (history-rules.mjs)
const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Whether this account may see rows of this origin. Observed rows: always. Anything else
// only in a demonstration account (visibleOrigins). The tenant role may not read
// platform.demo_account, so that one question goes through the pool, with the tenant id
// from the signed-in request only (reported to the platform: a GRANT would let it run in
// the tenant connection like everything else).
const mayShow = async (origin, tenantId, c = null) => origin === 'observed'
  || (await visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId)).includes(origin);

const HIDDEN = { note: 'This is a public reference farm. It is shown in demonstration accounts only.' };

async function originOf(c, farmId, tenantId) {
  const { rows } = await c.query('SELECT 1 FROM farm.public_reference WHERE farm_id = $1 AND tenant_id = $2', [farmId, tenantId]);
  return rows.length ? 'public_reference' : 'observed';
}

async function show(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const sp = new URL(req.url, 'http://x').searchParams;
  if ([...sp.keys()].some((k) => k !== 'as_of')) return badReq(res, 'unknown_parameter');
  if (sp.getAll('as_of').length > 1) return badReq(res, 'invalid_as_of');
  let asOf = today();
  if (sp.has('as_of')) {
    const d = sp.get('as_of');
    if (!isDay(d)) return badReq(res, 'invalid_as_of');
    if (d > plusDays(today(), 1)) return badReq(res, 'as_of_in_future');   // the farm's day can be ahead of the server's
    if (d < EARLIEST) return badReq(res, 'as_of_too_old');
    asOf = d;
  }

  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;   // not this customer's farm
    const zones = await zonesOf(c, farmId, tenantId);
    const origin = await originOf(c, farmId, tenantId);
    const shown = await mayShow(origin, tenantId, c);
    const readings = shown ? new Map((await cropHealthByZone(c, { tenantId, farmId, to: asOf ? `${asOf}T23:59:59.999Z` : null })).map((z) => [z.zone_id, z.readings])) : new Map();
    const series = deficits(zones.map((z) => ({ id: z.id, type: z.type, days: byDay(readings.get(z.id) ?? [], asOf) })));
    return {
      origin, as_of: asOf, history_from: await historyFrom(c, tenantId),
      rule: {
        deficit: DEFICIT, window_days: WINDOW_DAYS, count: WINDOW_N, need: NEED, stale_days: STALE_DAYS, min_peers: MIN_PEERS,
        peer: 'median of the farm\'s other zones of the same kind, on the same day',
        provisional: true, source: 'RF2 kit, farm.py panel() (AGEO board, 2026-12-23)',
      },
      zones: zones.map((z) => {
        if (!shown) return { zone_id: z.id, name: z.name, type: z.type, flag: null, result: unavailable('simulated_only', HIDDEN), window: [], series: [] };
        const s = series.get(z.id) ?? [];
        const j = judge(s, asOf);
        return {
          zone_id: z.id, name: z.name, type: z.type, flag: j.flag, judged_on: j.judgedOn,
          result: answer(z.name, j, { finding, unavailable }),
          window: j.window,
          series: s.slice(-MAX_SERIES).map(({ day, deficit, peers }) => ({ day, deficit, peers })),
        };
      }),
    };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

// The routes, also when FARM_RF2 is off (tests call the handler to see it answer 404).
export const routes = [
  { method: 'GET', path: '/farm/farms/:farmId/persistence-iq', capability: CAP, reading: true, needs: 'view', handler: show },
];

// With FARM_RF2 off no route is added at all, so the platform answers 404 before any
// capability check; the handler also answers 404 when the flag is off.
export default { name: CAP, routes: rf2On() ? routes : [] };
