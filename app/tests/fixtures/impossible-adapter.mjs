// A scan adapter for tests (SCAN_ADAPTERS): stands in for scan.optical and, for each zone,
// sends one impossible NDVI (2.84) on the first day asked for and one real one (0.31) on
// the last. Shows that the store step and the history backfill refuse the first and do
// not count it as read, whichever adapter sent it (docs/core/reader-fix.md).
const row = (zone, date, value) => ({
  type: 'reading', zone_id: zone, date, acquired_at: `${date}T19:00:00Z`, scene_id: `IMP${date}`, clear_fraction: 0.95,
  provider: 'Copernicus', collection: 'sentinel-2-l2a',
  values: [{ measurement: 'ndvi', value, unit: 'index', detail: { pixels: 118 } }],
});

export default {
  id: 'scan.optical',
  firstRunDays: 120,
  overlapDays: 10,
  async read(job, onRow) {
    for (const z of job.zones) {
      await onRow(row(z.id, job.start, 2.84));
      await onRow(row(z.id, job.end, 0.31));
    }
  },
};
