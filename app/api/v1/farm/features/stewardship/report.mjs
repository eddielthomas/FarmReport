// =============================================================================
// stewardship/report.mjs: what goes into a green-cover evidence report. Pure.
// -----------------------------------------------------------------------------
// The result is stored as it is and never recalculated. Outsiders read it through
// shared links: no ids, no people, no notes. It is worded as what satellites saw,
// never as a certificate that a practice was followed.
// =============================================================================

import { GREEN, DEFAULT_OFF, DEFAULT_NEXT, headlines, sayDay } from './rules.mjs';

const round = (v, n) => (v === null || v === undefined ? null : Number(v.toFixed(n)));

export const ABOUT = 'This report lists what satellite readings show on each field between one cash crop and the next. It is evidence for the reader to weigh. It is not a certificate, an inspection or a verification that any practice was followed.';

export const CANNOT_TELL = [
  'Which plant was green. A sown cover crop, weeds, volunteer grain, a winter cash crop such as wheat, and grass all look alike from here.',
  'Whether anything was sown, when it was sown, or how it was ended.',
  `That nothing was growing. A thin, young or late-sown cover crop can stay under the ${GREEN.toFixed(2)} line all season, so "no green cover seen" does not mean nothing was sown.`,
  'How much of a field was covered. Greenness is one average for the whole field.',
  'Anything about tillage, crop residue or any other practice.',
  'What happened on days with cloud, haze or snow. A day with no clear pass is not evidence either way.',
];

const SOURCES = {
  // The notice Copernicus asks for where its data have been adapted, with the years of the passes.
  readings: (years) => `Greenness: Copernicus Sentinel-2 satellite images. Contains modified Copernicus Sentinel data ${years}. It is the NDVI index, averaged over each field on days with a clear view; higher means more green cover. It has not been checked against measurements on this farm.`,
  line: `The green-cover line of ${GREEN.toFixed(2)}: W. Dean Hively's slides "Evaluating and improving cover crop performance and adoption" (NESARE Cover Crop Workshop, 2016), reporting a 2015 study of winter images of Pennsylvania fields (Hively and others, Journal of Soil and Water Conservation), put good cover-crop growth, with more than a quarter of the ground covered, at about that greenness. The figure was taken from the slides and has not been checked against the article. It is a starting point and has not been checked on this farm.`,
  given: 'Dates: when the cash crop came off and when the next one goes in were given by the account holder. They were not checked.',
  defaults: `Default dates, ${sayDay(`2024-${DEFAULT_OFF}`)} to ${sayDay(`2025-${DEFAULT_NEXT}`)}, are used where none were given. They follow the usual end of corn harvest and start of planting in Iowa and Illinois (USDA National Agricultural Statistics Service, Usual Planting and Harvesting Dates, 2010) and may not fit this field.`,
};

// zones: what evidence() in feature.mjs gives. → the stored body, or null when no
// field has a single counted pass (nothing to say, and nobody is charged).
export function compose({ farm, account, season, zones }) {
  const judged = zones.filter((z) => z.looked);
  if (!judged.some((z) => z.clear > 0)) return null;
  const fields = judged.map((z) => ({
    name: z.name, acres: z.acres, cash_off: z.cash_off, next_in: z.next_in, is_default: z.is_default, looked: z.looked,
    verdict: z.verdict, clear: z.clear, green: z.green, gap: z.gap, says: z.says, passes: z.passes,
  }));
  const missing = [
    ...zones.filter((z) => !z.looked).map((z) => `${z.name}: none of the days between its two crops fall inside this report's dates.`),
    ...judged.filter((z) => z.clear === 0).map((z) => `${z.name}: no clear satellite pass that could be counted between its dates.`),
    'Tillage, crop residue and other practices are not looked at. This report covers green cover only.',
  ];
  const years = [...new Set(fields.flatMap((f) => f.passes.map((p) => p.date.slice(0, 4))))].sort();
  const sources = [SOURCES.readings(years.length > 1 ? `${years[0]} to ${years.at(-1)}` : years[0]), SOURCES.line,
    fields.some((f) => !f.is_default) && SOURCES.given, fields.some((f) => f.is_default) && SOURCES.defaults].filter(Boolean);
  return {
    account, farm: { name: farm.name, acres: round(farm.acres, 0) }, season, green_line: GREEN, about: ABOUT,
    highlights: headlines(fields), fields, cannot_tell: CANNOT_TELL, missing, sources,
  };
}
