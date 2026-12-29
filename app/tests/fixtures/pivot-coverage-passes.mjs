// Made-up satellite passes over a made-up centre pivot, for the pivot-coverage tests.
// Every number here is invented. Nothing is a real farm or a real measurement.
//
// The pivot: centre (-96.5, 41.0), 400 m radius, towers every 55 m. Pixels lie on a square grid
// of `pixel_m` spacing; each reads a small, fixed pattern of noise (±0.3 K) plus whatever `warm`
// adds at that distance (m) and bearing (degrees). Uncertainty 0.5 K everywhere.

export const CENTER = [-96.5, 41.0];
export const RADIUS = 400;
export const TOWERS = [55, 110, 165, 220, 275, 330, 385];
export const LAYOUT = Object.freeze({
  center: CENTER, radius_m: RADIUS, arc_from_deg: null, arc_to_deg: null, sector_deg: 30, towers_m: TOWERS, rings_m: null, track_buffer_m: 5,
});

const M_LAT = 110_540;
const M_LNG = 111_320 * Math.cos((CENTER[1] * Math.PI) / 180);

// One pass. warm(d, b) → extra kelvin at that spot (default none).
export function makePass({ day, pixel_m = 30, bearing = null, warm = () => 0, base = 0, mask = () => null, uncertainty = 0.5 }) {
  const pixels = [];
  const n = Math.ceil(RADIUS / pixel_m);
  for (let i = -n; i <= n; i += 1) {
    for (let j = -n; j <= n; j += 1) {
      const x = (i + 0.5) * pixel_m; const y = (j + 0.5) * pixel_m;
      const d = Math.hypot(x, y);
      if (d > RADIUS + pixel_m) continue;
      let b = (Math.atan2(x, y) * 180) / Math.PI; if (b < 0) b += 360;
      const noise = 0.3 * Math.sin(i * 1.7 + j * 2.3);
      pixels.push({ lng: CENTER[0] + x / M_LNG, lat: CENTER[1] + y / M_LAT, residual_k: base + noise + warm(d, b), uncertainty_k: uncertainty, mask: mask(d, b) });
    }
  }
  return { day, pixel_m, bearing_deg: bearing, pixels };
}

// Days a week apart ending on `last`.
export function weekly(last, count) {
  const end = Date.parse(`${last}T00:00:00Z`);
  return Array.from({ length: count }, (_, k) => new Date(end - (count - 1 - k) * 7 * 86_400_000).toISOString().slice(0, 10));
}

// The same pivot as a pass document from the science team (pivot_thermal_residuals v1).
export function passDocument(pass, { maturity = 'RESEARCH_PREVIEW', sensor = 'made-up sensor', development_only = true } = {}) {
  return {
    contract: 'pivot_thermal_residuals', version: '1.0.0', generated: pass.day, development_only,
    pass: { day: pass.day, observed_at: null, sensor, pixel_m: pass.pixel_m, pivot_bearing_deg: pass.bearing_deg },
    maturity, quantity: 'surface_temperature_residual_k',
    pixels: pass.pixels.map((p) => ({ lng: p.lng, lat: p.lat, residual_k: p.residual_k, uncertainty_k: p.uncertainty_k, mask: p.mask, null_reason: null })),
  };
}
