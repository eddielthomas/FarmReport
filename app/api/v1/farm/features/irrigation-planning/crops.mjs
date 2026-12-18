// Crop coefficients for irrigation planning. Pure data and one lookup: no database, no
// network, no clock.
//
// Every figure is from Table 12 of FAO Irrigation and Drainage Paper 56 (Allen, Pereira,
// Raes and Smith, 1998), "Single (time-averaged) crop coefficients, Kc ... for non
// stressed, well-managed crops in subhumid climates (RHmin about 45%, u2 about 2 m/s)":
// https://www.fao.org/4/x0490e/x0490e0b.htm
//
// Each stage figure is [low, high]. They are equal when the table gives one figure and
// differ when it gives a range (the footnote says why, repeated beside the crop). Where
// the table leaves a crop's initial figure blank, its group's figure is used, as the
// paper says to. Only this file changes if the table is swapped for another source.
//
// Left out on purpose: orchards, vines, citrus and pasture. The table has several rows
// for each (ground cover, frost, canopy, grazing) and we do not know which applies.

export const SOURCE = 'FAO Irrigation and Drainage Paper 56, Table 12';

const one = (x) => [x, x];
// name: what people read. ini, mid, end: Kc ini, Kc mid, Kc end.
export const CROPS = Object.freeze({
  // i. Cereals (group Kc ini 0.3)
  'corn-grain':   { name: 'Corn for grain', ini: one(0.3), mid: one(1.2), end: [0.35, 0.6] },         // end: 0.60 harvested at high grain moisture, 0.35 after drying in the field
  'corn-sweet':   { name: 'Sweet corn', ini: one(0.3), mid: one(1.15), end: one(1.05) },              // harvested fresh
  'wheat-winter': { name: 'Winter wheat', ini: [0.4, 0.7], mid: one(1.15), end: [0.25, 0.4] },        // ini: 0.4 with frozen soils, 0.7 without; end: the higher figure is for hand harvest
  'wheat-spring': { name: 'Spring wheat', ini: one(0.3), mid: one(1.15), end: [0.25, 0.4] },
  barley:         { name: 'Barley', ini: one(0.3), mid: one(1.15), end: one(0.25) },
  oats:           { name: 'Oats', ini: one(0.3), mid: one(1.15), end: one(0.25) },
  'sorghum-grain': { name: 'Grain sorghum', ini: one(0.3), mid: [1.0, 1.1], end: one(0.55) },
  rice:           { name: 'Rice', ini: one(1.05), mid: one(1.2), end: [0.6, 0.9] },
  // e. Legumes (group Kc ini 0.4)
  soybeans:       { name: 'Soybeans', ini: one(0.4), mid: one(1.15), end: one(0.5) },
  'beans-dry':    { name: 'Dry beans', ini: one(0.4), mid: one(1.15), end: one(0.35) },
  'beans-green':  { name: 'Green beans', ini: one(0.5), mid: one(1.05), end: one(0.9) },
  peanuts:        { name: 'Peanuts', ini: one(0.4), mid: one(1.15), end: one(0.6) },
  // g. Fibre crops (group Kc ini 0.35) and h. Oil crops (group Kc ini 0.35)
  cotton:         { name: 'Cotton', ini: one(0.35), mid: [1.15, 1.2], end: [0.5, 0.7] },
  sunflower:      { name: 'Sunflower', ini: one(0.35), mid: [1.0, 1.15], end: one(0.35) },            // mid: the lower figure is for thin, rainfed stands
  canola:         { name: 'Canola', ini: one(0.35), mid: [1.0, 1.15], end: one(0.35) },
  // d. Roots and tubers (group Kc ini 0.5)
  potatoes:       { name: 'Potatoes', ini: one(0.5), mid: one(1.15), end: one(0.75) },                // end: about 0.40 for long-season potatoes with vine kill (not used)
  'sugar-beets':  { name: 'Sugar beets', ini: one(0.35), mid: one(1.2), end: [0.7, 1.0] },           // end: 0.70 with no irrigation in the last month; footnote 5: "higher, up to 1.0, when irrigation or significant rain occurs during the last month"
  // j. Forages
  'alfalfa-hay':  { name: 'Alfalfa hay', ini: one(0.4), mid: one(0.95), end: one(0.9) },              // the "averaged cutting effects" row
  // a. Small vegetables (group Kc ini 0.7)
  lettuce:        { name: 'Lettuce', ini: one(0.7), mid: one(1.0), end: one(0.95) },
  cabbage:        { name: 'Cabbage', ini: one(0.7), mid: one(1.05), end: one(0.95) },
  broccoli:       { name: 'Broccoli', ini: one(0.7), mid: one(1.05), end: one(0.95) },
  carrots:        { name: 'Carrots', ini: one(0.7), mid: one(1.05), end: one(0.95) },
  'onions-dry':   { name: 'Onions (dry)', ini: one(0.7), mid: one(1.05), end: one(0.75) },
  // b. Solanum family (group Kc ini 0.6)
  tomatoes:       { name: 'Tomatoes', ini: one(0.6), mid: one(1.15), end: [0.7, 0.9] },
  'peppers-bell': { name: 'Bell peppers', ini: one(0.6), mid: one(1.05), end: one(0.9) },
  // c. Cucumber family
  watermelon:     { name: 'Watermelon', ini: one(0.4), mid: one(1.0), end: one(0.75) },
  cantaloupe:     { name: 'Cantaloupe', ini: one(0.5), mid: one(0.85), end: one(0.6) },
  pumpkin:        { name: 'Pumpkin and winter squash', ini: one(0.5), mid: one(1.0), end: one(0.8) },
});

// The four growth stages of FAO-56 (chapter 5), in words a grower can match to the field.
export const STAGES = Object.freeze([
  { id: 'initial', name: 'Just planted', about: 'From planting until the crop covers about a tenth of the ground.' },
  { id: 'development', name: 'Growing', about: 'From a tenth of the ground covered until the crop covers it fully.' },
  { id: 'mid', name: 'Full cover', about: 'From full cover until the crop starts to ripen or yellow.' },
  { id: 'late', name: 'Ripening', about: 'From the start of ripening or yellowing until harvest.' },
]);
export const isStage = (id) => STAGES.some((s) => s.id === id);

const middle = ([lo, hi]) => (lo + hi) / 2;
const r2 = (x) => Math.round(x * 100 + 1e-6) / 100;   // halves go up, whatever the float says

// The coefficient used for a crop in a stage, with the span it can take in that stage.
// → { value, low, high } or null when the crop or stage is not one we know.
//
// FAO-56 holds Kc level through the initial and mid-season stages and moves it in a
// straight line through the other two (Equation 66). We are told the stage, not the
// day within it, so for those two we use the middle of the line, which is also the
// stage's average, and give both ends. Where the table itself gives a range, we use its
// middle.
export function kcFor(cropId, stageId) {
  if (typeof cropId !== 'string' || !Object.hasOwn(CROPS, cropId)) return null;
  const c = CROPS[cropId];
  const span = (...parts) => ({ low: Math.min(...parts.map((p) => p[0])), high: Math.max(...parts.map((p) => p[1])) });
  if (stageId === 'initial') return { value: r2(middle(c.ini)), ...span(c.ini) };
  if (stageId === 'development') return { value: r2((middle(c.ini) + middle(c.mid)) / 2), ...span(c.ini, c.mid) };
  if (stageId === 'mid') return { value: r2(middle(c.mid)), ...span(c.mid) };
  if (stageId === 'late') return { value: r2((middle(c.mid) + middle(c.end)) / 2), ...span(c.mid, c.end) };
  return null;
}

// Table 12's initial figures assume the soil surface is wetted about as often as rain
// wets it in a sub-humid climate. Its footnote 1: "For frequent wettings such as with
// high frequency sprinkle irrigation or daily rainfall, these values may increase
// substantially and may approach 1.0 to 1.2." The paper's adjustment (Figures 29 and 30)
// needs the wetting interval, which we do not know, so we do not apply it. Instead the
// page warns when the figure used is well under what frequent wetting can bring.
// → { used, may_reach: [1.0, 1.2] } for the initial stage when the figure is under 1.0,
// otherwise null.
export const FREQUENT_WETTING = Object.freeze([1.0, 1.2]);
export function wettingCaution(cropId, stageId) {
  if (stageId !== 'initial') return null;
  const kc = kcFor(cropId, stageId);
  if (!kc || kc.value >= FREQUENT_WETTING[0]) return null;
  return { used: kc.value, may_reach: [...FREQUENT_WETTING] };
}
