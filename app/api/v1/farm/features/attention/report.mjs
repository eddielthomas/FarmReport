// =============================================================================
// attention/report.mjs: the "Fields requiring attention" report.
// -----------------------------------------------------------------------------
// Every field of the account, the most pressing first, each with its reasons. It is
// stored whole and never recalculated, so it keeps saying how things stood that day.
//
// Outsiders read reports through shared links: no ids, no people, no notes, and no
// supplier names go into it. Pure: the reading is done in gather.mjs.
// =============================================================================

import { METHOD, byUrgency, tally, gaps } from './rules.mjs';
import { withNotice } from '../../copernicus-notice.mjs';

export const FIELDS_LISTED = 500;
const NAMED = 10;
const round = (v) => Number(v.toFixed(2));
const some = (names) => (names.length > NAMED ? `${names.slice(0, NAMED).join(', ')} and ${names.length - NAMED} more` : names.join(', '));

// g: what gather() returns. → the stored body, or null when there is nothing to say.
export function compose(g) {
  const fields = g.farms.flatMap((f) => f.fields.map((x) => ({
    farm: f.name, name: x.name, acres: x.acres, level: x.level, reasons: x.reasons, drop: x.drop, alerts: x.alerts,
    greenness: x.latest ? round(x.latest.value) : null, read_on: x.latest?.date ?? null,
  }))).sort(byUrgency);
  const wide = g.farms.flatMap((f) => f.wide.map((text) => ({ farm: f.name, text })));
  if (!fields.length && !wide.length) return null;

  const missing = gaps(g.farms, { capped: g.capped, limit: g.limit, inactive: g.inactive ?? 0 });
  const bare = g.farms.filter((f) => f.cropOn && !f.fields.length).map((f) => f.name);
  if (bare.length) missing.push(`No fields are drawn on ${some(bare)}, so nothing is measured there.`);
  if (fields.length > FIELDS_LISTED) missing.push(`Only the ${FIELDS_LISTED} most pressing fields are listed. The other ${fields.length - FIELDS_LISTED} are counted but not shown.`);

  const sources = [
    fields.some((f) => f.read_on) && withNotice('Crop health: Copernicus Sentinel-2 satellite images. Greenness is the NDVI index, averaged over each field; higher means more green cover. It has not been checked against measurements on these farms.',
      fields.map((f) => f.read_on)),
    fields.some((f) => f.alerts) && 'Crop alerts: raised by Report.Farm when two clear satellite passes in a row are both lower than the field was in the five weeks before, by more than the rule set for that field, or both fell below the minimum set for that field.',
    g.farms.some((f) => f.warnings) && 'Weather warnings: National Weather Service forecasts. A forecast, not a record of what happened. Days are given in the farm\'s own time zone, or in UTC where it is marked.',
    'Levels: worked out by Report.Farm from the facts above, by the rule printed in this report. A level is not a risk score, a yield forecast or a sum of money. It does not say why greenness fell: a crop ripening, harvest, mowing, dry soil, pests and disease can all look the same from above.',
  ].filter(Boolean);

  return {
    account: g.account, as_of: g.asOf, farms: g.farms.length, counts: tally(fields), wide,
    fields: fields.slice(0, FIELDS_LISTED).map(({ drop, alerts, ...f }) => f),
    method: METHOD, missing, sources,
  };
}

// One line for lists and emails.
export function summaryOf(body) {
  const c = body.counts; const all = Object.values(c).reduce((a, n) => a + n, 0);
  const about = all ? `Of ${all} ${all === 1 ? 'field' : 'fields'}: ${c.needs_attention} needing attention, ${c.watch} to watch, ${c.no_recent_reading} with no recent reading, ${c.steady} steady.` : 'No fields are drawn yet.';
  return body.wide.length ? `${about} ${body.wide.length} ${body.wide.length === 1 ? 'note applies' : 'notes apply'} to a whole farm, such as a weather warning.` : about;
}
