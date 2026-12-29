// =============================================================================
// report-stress/rules.mjs: "Heat and crop stress: zones under stress". Pure, no database.
// -----------------------------------------------------------------------------
// From the water-use and heat scan (scan.thermal) only. A zone is listed as under stress
// when a qualified reading (tier T1 or above) is at or past a provisional mark:
//   heat contrast  >= +2 K (3.6 °F)   thermal-iq's review mark, from the RF2 kit
//   water shortfall >= 0.5            our choice, half the water the crop could have used
// Neither mark has been tested. Readings below T1 never decide anything and show no number.
// The report never starts, stops or changes watering and never says how much to water.
// =============================================================================

import { REVIEW_K, ALTERNATIVES } from '../thermal-iq/rules.mjs';
import { NOT_QUALIFIED } from '../_sat/contract.mjs';
import { itemView, MEASUREMENTS } from '../scan-thermal/rules.mjs';

export const STRESS_MARK = 0.5;   // provisional, our choice (see above)
export const WINDOW_DAYS = 30;    // a reading older than this before the period's end is not used
const DAY = 86_400_000;

export const WATERING = 'This report never starts, stops or changes watering, and it does not say how much to water. Any watering decision is yours.';

export const METHOD = [
  'Readings come from satellite thermal images worked out by our science team (AlphaGeo), not by Report.Farm.',
  `Only readings checked by our science team (qualification T1 or above) are counted. Others are listed as "${NOT_QUALIFIED.label}" with no number.`,
  `A zone is listed as under stress when its heat against matched land is at or above +${REVIEW_K} K (${(REVIEW_K * 1.8).toFixed(1)} °F), or its water shortfall is ${Math.round(STRESS_MARK * 100)} out of 100 or more. Both marks are provisional starting points, not tested thresholds.`,
  `Each zone's newest reading from the ${WINDOW_DAYS} days before the end of the period is used.`,
  'Stress here means the crop is warmer or using less water than it could. It does not say why: dry soil, a thinner canopy, disease, wind or the time of the pass can all look like this.',
  WATERING,
];

const classify = (items) => {
  const shown = items.filter((i) => i.state === 'shown');
  if (!shown.length) return 'not_shown';
  const heat = shown.find((i) => i.measurement === 'heat_contrast');
  const short = shown.find((i) => i.measurement === 'water_stress_index');
  if ((heat && heat.value_k >= REVIEW_K) || (short && short.value_index >= STRESS_MARK)) return 'under_stress';
  return 'below_marks';
};

// g: { farm: { name, acres }, zones: [{ id, name, acres }], byZone: Map zone_id → Map measurement → row }
// → { title, summary, body } or { empty: true } when no zone has any reading in the window.
export function compose(g, { start, end, now = Date.now() }) {
  const endMs = Date.parse(end);
  const fresh = (r) => Date.parse(r.acquired_at) > endMs - WINDOW_DAYS * DAY && Date.parse(r.acquired_at) <= endMs;
  const zones = g.zones.map((z) => {
    const rows = [...(g.byZone.get(z.id)?.values() ?? [])].filter(fresh);
    const items = MEASUREMENTS.map((m) => rows.find((r) => r.measurement === m)).filter(Boolean).map((r) => itemView(r, now)).filter(Boolean);
    const status = rows.length ? classify(items) : 'no_reading';
    return {
      name: z.name, acres: z.acres === null || z.acres === undefined ? null : Math.round(z.acres * 10) / 10, status,
      items: items.map(({ origin, ...rest }) => ({ ...rest, origin: origin === 'observed' ? null : origin })),
      alternatives: status === 'under_stress' ? ALTERNATIVES : [],
      nextCheck: status === 'under_stress' ? 'Walk the zone and look at the crop and the soil surface, and compare it with its neighbours.' : null,
    };
  });
  if (!zones.some((z) => z.status !== 'no_reading')) return { empty: true };
  const count = (s) => zones.filter((z) => z.status === s).length;
  const n = { under: count('under_stress'), below: count('below_marks'), hidden: count('not_shown'), none: count('no_reading') };
  const plural = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const highlights = [
    n.under ? `${plural(n.under, 'zone was', 'zones were')} at or past a provisional stress mark: ${zones.filter((z) => z.status === 'under_stress').map((z) => z.name).join(', ')}.` : 'No zone with a checked reading was at or past a provisional stress mark. That is not an all-clear for zones without one.',
    n.below ? `${plural(n.below, 'zone was', 'zones were')} below both marks.` : null,
    n.hidden ? `${plural(n.hidden, 'zone has', 'zones have')} readings that are not yet qualified, so no number is shown for ${n.hidden === 1 ? 'it' : 'them'}.` : null,
    n.none ? `${plural(n.none, 'zone had', 'zones had')} no reading in the ${WINDOW_DAYS} days before the end of the period.` : null,
  ].filter(Boolean);
  const missing = [];
  if (n.none) missing.push(`No reading in the ${WINDOW_DAYS} days before the period's end for: ${zones.filter((z) => z.status === 'no_reading').map((z) => z.name).join(', ')}.`);
  if (n.hidden) missing.push(`Not yet qualified, so not counted: ${zones.filter((z) => z.status === 'not_shown').map((z) => z.name).join(', ')}.`);
  const sensors = [...new Set(zones.flatMap((z) => z.items.map((i) => i.sensor)).filter(Boolean))];
  const sources = [`Water-use and heat scan from AlphaGeo satellite thermal images${sensors.length ? ` (${sensors.join(', ')})` : ''}, worked out by our science team.`];
  return {
    title: `Heat and crop stress: ${g.farm.name}`,
    summary: highlights[0],
    body: {
      farm: { name: g.farm.name, acres: g.farm.acres === null || g.farm.acres === undefined ? null : Math.round(g.farm.acres) },
      period: { start, end }, asOf: end, highlights, zones, method: METHOD, watering: WATERING, missing, sources,
      marks: { heat_k: REVIEW_K, heat_f: REVIEW_K * 1.8, water_shortfall: STRESS_MARK, provisional: true },
    },
  };
}
