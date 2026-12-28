// =============================================================================
// studio-draw.ts — small rules for the property map's Row and Measure tools.
// -----------------------------------------------------------------------------
// Row draws a line of objects (crop rows, fences, ditches). With no object chosen it uses
// the line type already most used on this farm, else Crop Row, else the first line type in
// the library. With no line type at all the tool is off, and says why.
// Measure adds up the length of the points tapped so far.
// Pure, tested in tests/unit/studio-draw.test.mjs.
// =============================================================================

type LineKind = { kind: string; defaultGeomType: string };
type PlacedTwin = { kind: string; geom: { type: string } };

export const ROW_PREFERRED_KIND = 'row';
export const ROW_NONE_REASON = 'No object in the library can be drawn as a row.';

/** The object the Row tool draws. `null` when nothing in the library can be a row. */
export function rowObject<T extends LineKind>(pending: T | null | undefined, catalog: readonly T[], twins: readonly PlacedTwin[] = []): T | null {
  const lines = catalog.filter((c) => c.defaultGeomType === 'polyline');
  if (!lines.length) return null;
  if (pending && pending.defaultGeomType === 'polyline') return pending;
  const counts = new Map<string, number>();
  for (const t of twins) if (t.geom.type === 'polyline') counts.set(t.kind, (counts.get(t.kind) ?? 0) + 1);
  let best: T | null = null; let bestN = 0;
  for (const c of lines) { const n = counts.get(c.kind) ?? 0; if (n > bestN) { best = c; bestN = n; } }
  return best ?? lines.find((c) => c.kind === ROW_PREFERRED_KIND) ?? lines[0];
}

const EARTH_M = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Length in metres along [lng, lat] points (great-circle between each pair). */
export function pathLengthM(points: readonly [number, number][]): number {
  let m = 0;
  for (let i = 1; i < points.length; i++) {
    const [lng1, lat1] = points[i - 1]; const [lng2, lat2] = points[i];
    const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
    m += 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  return m;
}

/** "420 m" under a kilometre, "1.25 km" above. */
export function lengthWords(m: number): string {
  if (!Number.isFinite(m) || m <= 0) return '0 m';
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
}
