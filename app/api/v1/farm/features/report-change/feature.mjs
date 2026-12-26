// =============================================================================
// features/report-change: "Vegetation change: what changed since last week."
// -----------------------------------------------------------------------------
// One report kind, 'change', about one farm. For every zone: the latest trusted
// greenness reading against the ones about a week and about a month before it, the
// biggest change first, each marked as shown by two clear passes or by one. Zones with
// no clear pass in the period are named.
//
// compare.mjs decides and arranges (pure). This file only reads the stored readings.
// Nothing is fetched and nothing else is written. The report is stored whole and never
// recalculated. It reports change, never cause.
// =============================================================================

import { withTenantConn, access, farmOf, zonesOf, cropHealthByZone } from '../../kit.mjs';
import { compose } from './compare.mjs';

const DAY = 86_400_000;
const CHART_DAYS = 120;   // how much of the season the charts show, as in the field report

// → { title, summary, body }, { empty: true } when no zone was ever read (nothing is
// charged), or null when the farm is not this customer's.
async function build(req, { farmId, periodStart, periodEnd }) {
  const tenantId = req.tenant.id;
  // As the customer: staff making this for someone must not put in what they did not buy.
  const has = (await access({ tenant: req.tenant }, 'crop-health', { farmId, reading: true })) === 'ok';
  const from = new Date(Math.min(Date.parse(periodStart), Date.parse(periodEnd) - CHART_DAYS * DAY)).toISOString();

  const g = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return null;
    if (!has) return { farm, zones: [], crop: [] };
    return { farm, zones: await zonesOf(c, farmId, tenantId), crop: await cropHealthByZone(c, { tenantId, farmId, from, to: periodEnd }) };
  });
  return g && compose(g, { start: periodStart, end: periodEnd, from });
}

export default {
  name: 'report-change',
  reports: { change: { capability: 'report.change', scope: 'farm', build } },
};
