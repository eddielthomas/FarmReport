// =============================================================================
// report-command: the morning view of the whole account, what needs action first.
// -----------------------------------------------------------------------------
//   GET /farm/command        the view as of now, each line with its farm's id (start page)
//   report kind 'command'    "Operations command center", stored whole, made to be
//                            scheduled each morning (cadence 'daily' in report schedules)
//
// The reading is in gather.mjs, every decision in rules.mjs (pure). Nothing is stored
// except the report. It does not use any other feature's levels: it is built from the
// platform's own alerts, readings, forecasts, zones and scan runs.
// Notes: docs/features/report-command.md
// =============================================================================

import { ok } from '../../kit.mjs';
import { gather } from './gather.mjs';
import { compose } from './rules.mjs';

async function show(req, res) {
  const now = Date.now();
  const body = compose(await gather({ tenant: req.tenant }, now), { now, ids: true });
  ok(res, body ?? { empty: true });
}

// Always about the moment it is made: we do not keep how farms, fields and plans stood
// on an earlier day. A period that ended more than a day ago is refused (nothing made,
// nothing charged) instead of being answered with today's facts under a past date.
const PAST_SLACK_MS = 86_400_000;
async function build(req, { periodEnd, trigger }) {
  const end = Date.parse(periodEnd);
  const now = Date.now();
  if (Number.isFinite(end) && end < now - PAST_SLACK_MS) return { empty: true };
  const body = compose(await gather({ tenant: req.tenant }, now, { scheduled: trigger === 'scheduled' }), { now, ids: false });
  if (!body) return { empty: true };
  return { title: 'Operations command center', summary: body.highlights.join(' '), body };
}

export default {
  name: 'report-command',
  routes: [
    { method: 'GET', path: '/farm/command', capability: 'report.command', reading: true, needs: 'view', handler: show },
  ],
  reports: { command: { capability: 'report.command', scope: 'account', build } },
};
