// Pivot 07 (simulated example): the RF2 kit's made-up fixture.csv (AGEO board, 2026-12-23),
// zone "East", August 2026. NEVER a real farm. Used only to develop and test early-stress, and
// labelled as simulated wherever it appears.
//
// From the file: heat contrast = lst_c - peer_c (K), the kit's own way (load-rf2-demo.mjs
// pivotEstimates); greenness = ndvi. The file gives NO uncertainty for the heat contrast, so
// the real rule never counts these figures as checked. Tests that follow the episode logic
// through add a made-up uncertainty (ASSUMED_UNCERTAINTY_K), and say so.

export const LABEL = 'Pivot 07 (simulated example)';
export const ASSUMED_UNCERTAINTY_K = 0.5;   // made up for the test: the file has none

// day, lst_c, peer_c, ndvi (fixture.csv, zone East)
const ROWS = [
  ['2026-08-10', 29, 31, 0.65],
  ['2026-08-14', 30, 31, 0.52],
  ['2026-08-18', 31, 31, 0.54],
  ['2026-08-22', 32, 31, 0.51],
  ['2026-08-26', 33, 31, 0.53],
  ['2026-08-30', 34, 31, 0.56],
];

// As farm.science_estimate rows would hold them (the demo loader stores them QUALIFIED, with no uncertainty).
export const heatRows = (uncertainty = null) => ROWS.map(([day, lst, peer]) => ({ day, value: lst - peer, uncertainty, maturity: 'QUALIFIED', origin: 'simulated' }));
// As crop health would give them (checked readings).
export const greenness = () => ROWS.map(([day, , , ndvi]) => ({ date: `${day}T17:00:00.000Z`, value: ndvi, status: 'ok' }));
