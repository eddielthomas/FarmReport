// A made-up scan, plugged in through SCAN_ADAPTERS. One reading per zone for yesterday.
export default {
  id: 'scan.test',
  firstRunDays: 5,
  overlapDays: 1,
  async read(job, onRow) {
    const at = new Date(Date.now() - 86_400_000).toISOString();
    for (const z of job.zones) {
      await onRow({ type: 'reading', zone_id: z.id, date: at.slice(0, 10), acquired_at: at, scene_id: 'T', clear_fraction: 1,
        values: [{ measurement: 'test_value', value: 42, unit: 'index', detail: {} }] });
    }
  },
};
