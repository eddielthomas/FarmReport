// Forecast documents for tests (draft schema farm.forecast.v0). Every number here is made
// up for tests and never reaches a real farm.
export const issued = '2026-12-28T06:00:00Z';

// One field's forecast. Pass overrides to bend one part.
export function forecast(zone = 'z1', over = {}) {
  return {
    zone,
    origin: 'observed',
    qualification: { tier: 'T1_L', label: null, contract: null },
    history: { seasons: 6, first_season: 2020 },
    basis: { inputs: ['Sentinel-2 greenness, 2020 to 2026', 'National Weather Service forecast'], method: 'test' },
    greenness: {
      horizon: { from: '2026-12-29', to: '2027-01-28' }, interval: 'p10_p90',
      steps: [{ date: '2027-01-05', p10: 0.21, p50: 0.25, p90: 0.3 }, { date: '2027-01-20', p10: 0.2, p50: 0.26, p90: 0.33 }],
    },
    harvest_window: { crop: 'corn', p10: '2027-09-20', p50: '2027-10-01', p90: '2027-10-12' },
    yield: { crop: 'corn', unit: 'bu/ac', season: 2027, p10: 150, p50: 168, p90: 185, interval: 'p10_p90' },
    ...over,
  };
}

export function doc(forecasts = [forecast()], over = {}) {
  return { schema: 'farm.forecast.v0', version: '0.1.0', issued_at: issued, model: { name: 'test-model', version: '0.0.1' }, forecasts, ...over };
}
