// =============================================================================
// features/report-growth: "Season growth curve: whether the crop is tracking a normal season."
// -----------------------------------------------------------------------------
//   report kind 'growth', about one farm, capability report.growth
//   GET /farm/farms/:farmId/report-growth   the same comparison as of now, for the crop tab
//
// For every zone: this season's newest trusted greenness reading against the same zone's
// own earlier seasons on the same date, the band between the lowest and highest of them,
// and whether this season sits above, within or below it. curve.mjs decides (pure). This
// file only reads what is stored: greenness readings, and crop history when the customer
// has the land profile. Nothing is fetched and nothing else is written.
// =============================================================================

import { withTenantConn, access, ok, notFound, farmOf, zonesOf, cropHealthByZone, landOf } from '../../kit.mjs';
import { compose, MAX_YEARS, CHART_BACK, NOW_DAYS, AROUND_DAYS, GAP_DAYS } from './curve.mjs';

const CAP = 'report.growth';
const DAY = 86_400_000;
// Everything growth() can look at: ten years back from the oldest day the chart reads.
const BACK_DAYS = MAX_YEARS * 366 + CHART_BACK + NOW_DAYS + AROUND_DAYS + GAP_DAYS;

// → { farm, zones, crop, land, noCropHealth? } as the customer may see them, or null when the farm is not theirs.
async function gather(req, farmId, end) {
  const tenantId = req.tenant.id;
  // As the customer: staff making this for someone must not put in what they did not buy.
  const [crop, land] = await Promise.all(['crop-health', 'land-profile'].map(async (id) => (await access({ tenant: req.tenant }, id, { farmId, reading: true })) === 'ok'));
  const from = new Date(Date.parse(end) - BACK_DAYS * DAY).toISOString();
  return withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return null;
    if (!crop) return { farm, zones: [], crop: [], land: null, noCropHealth: true };
    return {
      farm, zones: await zonesOf(c, farmId, tenantId),
      crop: await cropHealthByZone(c, { tenantId, farmId, from, to: end }),
      land: land ? await landOf(c, farmId, tenantId) : null,
    };
  });
}

// → { title, summary, body }, { empty: true } when no zone was ever read (nothing is
// charged), or null when the farm is not this customer's. periodEnd is "now".
async function build(req, { farmId, periodEnd }) {
  const g = await gather(req, farmId, periodEnd);
  return g && compose(g, { end: periodEnd });
}

// The crop tab's panel: the same, as of now. Not stored.
async function show(req, res, { farmId }) {
  const end = new Date().toISOString();
  const g = await gather(req, farmId, end);
  if (!g) return notFound(res);
  const out = compose(g, { end });
  // Empty: say why when it is not simply "no readings yet", so the panel points the right way.
  const missing = g.noCropHealth ? ['Crop health is not available on your account, so there are no greenness readings to compare.'] : [];
  ok(res, out.empty ? { asOf: end, zones: [], missing, sources: [] } : out.body);
}

export default {
  name: 'report-growth',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/report-growth', capability: CAP, reading: true, needs: 'view', handler: show },
  ],
  reports: { growth: { capability: CAP, scope: 'farm', build } },
};
