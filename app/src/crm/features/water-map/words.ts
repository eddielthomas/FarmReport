// What the water map's server stores (api/v1/farm/features/water-map/rules.mjs), and the
// words for it. Shared by the farm panel and the drainage report.

export type FloodKind = 'high' | 'moderate' | 'minimal' | 'undetermined' | 'water' | 'other';
export interface Flood {
  high: number; moderate: number; minimal: number; undetermined: number; water: number; other: number; mapped: number;
  zones: { zone: string; subtype: string | null; kind: FloodKind; share: number }[];
  effective_from: string | null; effective_to: string | null;
}
export type WetReason = 'drainage' | 'ponding' | 'water_table' | 'runoff' | 'flooding';
export interface Soil {
  mapped: number; wet: number; by_reason: Record<WetReason, number>; others: number; version: string | null;
  units: { name: string; share: number; drainage: string | null; hydgroup: string | null; ponding_pct: number | null; water_table_in: number | null; flooding: string | null; wet: WetReason[] }[];
}
export interface Water {
  lines: { kind: string; name: string | null; inside_ft: number; along_edge_only: boolean }[];
  bodies: { kind: string; name: string | null; inside_acres: number; along_edge_only: boolean }[];
  mapped_to: string | null;
}
export type Part<T> = { data: T; at: string | null; stale?: boolean } | { none: string; at?: string | null } | { failed: true } | null;

export const FLOOD_WORDS: Record<FloodKind, string> = {
  high: 'High risk: 1% or more chance of a flood each year ("100-year")',
  moderate: 'Moderate risk: 0.2% chance each year ("500-year")',
  minimal: 'Minimal flood hazard',
  undetermined: 'Possible flood hazard, not studied',
  water: 'Open water',
  other: 'Another FEMA zone',
};
export const FLOOD_ORDER: FloodKind[] = ['high', 'moderate', 'undetermined', 'water', 'minimal', 'other'];

export const WET_WORDS: Record<WetReason, string> = {
  drainage: 'somewhat poorly drained or wetter',
  ponding: 'water ponds on it',
  water_table: 'water table within about 12 in',
  runoff: 'water soaks in very slowly when wet',
  flooding: 'floods',
};

// A map covers "all" of a field at 99% or more (FULL in rules.mjs). Below that, the share it covers is said.
export const FULL = 0.99;

// A FEMA zone as lenders and insurers name it, with its subtype in plain words.
export function zoneLabel(z: { zone: string; subtype: string | null }) {
  const name = /^OPEN WATER$/i.test(z.zone) ? 'Open water' : `Zone ${z.zone}`;
  const s = (z.subtype ?? '').trim();
  const sub = !s ? '' : /FLOODWAY/i.test(s) ? 'regulatory floodway' : /0\.2/.test(s) ? '0.2% annual chance' : /MINIMAL/i.test(s) ? 'minimal hazard' : s.toLowerCase().slice(0, 60);
  return sub ? `${name} (${sub})` : name;
}

// Why a part has nothing, for the page and the report.
export const NONE_WORDS: Record<string, string> = {
  no_map: 'This map does not cover this field.',
  outline_too_large: 'This outline is too large to look up. Split it into smaller zones.',
  too_much_mapped: 'This map has more here than we can read for one field. Split it into smaller zones.',
};

export const pct = (x: number) => (x > 0 && x < 0.01 ? 'under 1%' : `${Math.round(x * 100)}%`);
export const feet = (n: number) => `${n.toLocaleString('en-US')} ft`;
export const day = (iso: string | null | undefined, year = true) =>
  iso ? new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' }) : null;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const lineLabel = (l: { kind: string; name: string | null }) => (l.name ? `${l.name} (${l.kind})` : cap(l.kind));
