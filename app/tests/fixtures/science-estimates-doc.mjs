// A made-up zone_science v1 document for tests. No real farm data: every value is invented.
// A zone as v1 delivers it today: thermal and moisture missing, each with its reason.
export const zone = (label, over = {}) => ({
  zone_id: label, area_ha: 1.5, observation_period: { from: '2026-05-01', to: '2026-09-30' },
  sensor_sources: ['made-up optical'], valid_observations: 12, surface_class: null,
  thermal_contrast_k: null, moisture_indicator: null, drydown_days: null, persistence_score: null,
  spatial_support_m: { native_pixel_m: 10, aggregation: 'mean', equivalent_square_side_m: 120 },
  measurement_uncertainty: { kind: 'TEMPORAL_SPREAD_NOT_SENSOR_ERROR', quantity: 'index', sd: 0.05, iqr: 0.07, n: 12 },
  observability_status: 'SUPPORTED_MEASUREMENT', validation_status: 'DEVELOPMENT_UNVALIDATED',
  alternative_explanations: ['made-up alternative'], recommended_inspection: 'Walk it.', evidence_references: ['made-up-ref'],
  null_reasons: { surface_class: 'NOT_IN_EXPORT', thermal_contrast_k: 'NO_THERMAL', moisture_indicator: 'NO_MOISTURE', drydown_days: 'NO_SERIES', persistence_score: 'NO_GROUP' },
  notes: 'made up',
  ...over,
});
export const doc = (over = {}, zones = [zone('Zone 01'), zone('Zone 02')]) => ({
  contract: 'zone_science', version: '1.0.0', generated: '2026-12-20', development_only: true,
  reason_codes: { NO_THERMAL: 'made-up words' }, zones, ...over,
});
