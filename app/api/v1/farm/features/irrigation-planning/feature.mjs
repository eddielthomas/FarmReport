// =============================================================================
// irrigation-planning: how much water each zone's crop is likely to use this week.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/irrigation-planning                  the week for every zone
//   PUT /farm/farms/:farmId/irrigation-planning/zones/:zoneId    { crop, stage }, or both null to clear
//
// An estimate from the stored forecast, never a measurement. The rules are in rules.mjs
// (FAO-56 Hargreaves), the crop figures in crops.mjs (FAO-56 Table 12) and the routes in
// handlers.mjs. Nothing is fetched and no estimate is stored: each look works it out
// again from the forecast the weather module keeps. No fresh forecast means no numbers.
// Notes: docs/features/irrigation-planning.md
// =============================================================================

import * as kit from '../../kit.mjs';
import { NAME, handlers } from './handlers.mjs';

const { show, choose } = handlers(kit);

export default {
  name: NAME,
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/irrigation-planning', capability: NAME, reading: true, needs: 'view', handler: show },
    { method: 'PUT', path: '/farm/farms/:farmId/irrigation-planning/zones/:zoneId', capability: NAME, needs: 'setup', handler: choose },
  ],
};
