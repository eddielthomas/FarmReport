// =============================================================================
// studio-record.ts — what the Twin Studio may say about a twin's record.
// -----------------------------------------------------------------------------
// No made-up scores. "Details" counts the facts someone filled in, nothing more:
// marking a twin in service is a switch, not a detail, so it does not count.
//
// A satellite build may add readings. Only the values we can name in plain words
// are kept, rounded, with the build's date; codes we cannot explain are dropped.
// Readings typed in by hand are never replaced by a build.
//
// Pure: no imports, so the unit tests can load it directly.
// =============================================================================

export interface RecordReading { label: string; value: string; unit?: string; from?: 'build' }

export interface RecordFacts {
  specs: { sizeLabel?: string; installDate?: string; vendor?: string; costUsd?: number; notes?: string };
  maintenance: unknown[];
  docs: unknown[];
  status: { readings: RecordReading[] };
}

/** The details that can be filled in, in the order they are listed. */
export const RECORD_DETAILS = ['Description', 'Vendor', 'Installed', 'Size', 'Maintenance log', 'Documents'] as const;

/** How many of the details are filled in. */
export function recordDetails(t: RecordFacts): { filled: number; total: number } {
  const s = t.specs ?? {};
  const has = [
    !!s.notes?.trim(),
    !!s.vendor?.trim(),
    !!s.installDate?.trim(),
    !!s.sizeLabel?.trim(),
    Array.isArray(t.maintenance) && t.maintenance.length > 0,
    Array.isArray(t.docs) && t.docs.length > 0,
  ];
  return { filled: has.filter(Boolean).length, total: RECORD_DETAILS.length };
}

export function detailsWords(d: { filled: number; total: number }): string {
  return `${d.filled} of ${d.total} details filled in`;
}

// Indicator keys a build may send that we can name. Anything else is left out.
const KNOWN: Record<string, { label: string; digits: number; unit?: string }> = {
  ndvi: { label: 'Crop greenness (NDVI)', digits: 2 },
  ndvi_mean: { label: 'Crop greenness (NDVI)', digits: 2 },
  ndmi: { label: 'Crop moisture (NDMI)', digits: 2 },
  ndwi: { label: 'Surface water (NDWI)', digits: 2 },
  evi: { label: 'Crop greenness (EVI)', digits: 2 },
  soil_moisture: { label: 'Soil moisture', digits: 2 },
  lst_c: { label: 'Ground temperature', digits: 1, unit: '°C' },
  cloud_cover: { label: 'Cloud cover', digits: 0, unit: '%' },
};

/** The build date as the person reads it, e.g. "20 Dec 2026". */
export function buildDateWords(ts: number): string {
  return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Readings from a satellite build: named values only, rounded, dated. At most six. */
export function buildReadings(indicators: unknown, signalCount: number | null, builtAt: number): RecordReading[] {
  const out: RecordReading[] = [];
  const on = buildDateWords(builtAt);
  if (typeof signalCount === 'number' && signalCount > 0) {
    out.push({ label: `Satellite signals found (${on})`, value: String(signalCount), from: 'build' });
  }
  if (indicators && typeof indicators === 'object' && !Array.isArray(indicators)) {
    for (const [k, v] of Object.entries(indicators as Record<string, unknown>)) {
      if (!Object.hasOwn(KNOWN, k.toLowerCase())) continue;
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
      if (!Number.isFinite(n)) continue;
      const known = KNOWN[k.toLowerCase()];
      if (out.some((r) => r.label.startsWith(known.label))) continue;
      out.push({ label: `${known.label} (${on})`, value: n.toFixed(known.digits), ...(known.unit ? { unit: known.unit } : {}), from: 'build' });
      if (out.length >= 6) break;
    }
  }
  return out.slice(0, 6);
}

/** Keeps every reading typed in by hand and replaces only those an earlier build added. */
export function mergeBuildReadings(existing: RecordReading[] | undefined, fromBuild: RecordReading[]): RecordReading[] {
  const mine = (existing ?? []).filter((r) => r && r.from !== 'build');
  return [...mine, ...fromBuild];
}
