// =============================================================================
// twins-store.ts — Digital Twin Studio store (ported from the Farm Report AI
// concept prototype, re-homed into the Report.Farm app).
// -----------------------------------------------------------------------------
// A twin is a farm asset digitized as a manageable object: a structure, a piece
// of equipment, a crop bed, a livestock group or a water asset. Each twin holds
// geometry, readings the person typed in (nothing is live), a maintenance
// timeline, docs, and calendar/routines/yields/treatments.
//
// Twins are kept on the server for the whole account (features/twin-store): everyone
// in it sees them, owners and managers change them. When two people change one twin at
// once, the second is not saved over the first: the page shows both and the person
// chooses (studio-sync-core.ts `versioned`). Twins an earlier version kept in this
// browser are uploaded once and then cleared (studio-upload.ts). Field geometry +
// observations come from the farm.* API.
// =============================================================================

import { useCallback, useSyncExternalStore } from 'react';
import { createSyncedList, type SyncView } from './studio-sync';
import { wireId } from './studio-upload';

export type TwinCategory =
  | 'structure' | 'equipment' | 'crop' | 'field' | 'livestock' | 'water' | 'infra';

export type TwinGeom =
  | { type: 'point'; lng: number; lat: number; rotation: number; scale: number }
  | { type: 'rect'; center: [number, number]; widthM: number; heightM: number; rotation: number }
  | { type: 'circle'; center: [number, number]; radiusM: number }
  | { type: 'polyline'; points: [number, number][] }
  // An operator-drawn, accurate parcel/field boundary (ring of [lng,lat]).
  | { type: 'polygon'; ring: [number, number][] };

export type MaintenanceEntry = { id: string; date: string; type: string; notes: string };
export type TwinDoc = { id: string; name: string; url?: string; note?: string };

export type CalendarEvent = {
  id: string;
  date: string;
  time?: string;
  title: string;
  kind: 'task' | 'scan' | 'treatment' | 'harvest' | 'maintenance' | 'note';
  notes?: string;
  done?: boolean;
};

export type Routine = {
  id: string;
  name: string;
  cadence: 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'seasonal';
  dayOfWeek?: number;
  timeOfDay?: string;
  action: string;
  active: boolean;
  lastRun?: string;
};

export type YieldRecord = {
  id: string;
  season: string;
  crop?: string;
  quantity: number;
  unit: string;
  quality?: string;
  harvestDate?: string;
  notes?: string;
};

export type Treatment = {
  id: string;
  date: string;
  category: 'fertilizer' | 'pesticide' | 'herbicide' | 'fungicide' | 'irrigation' | 'other';
  product: string;
  rate?: string;
  area?: string;
  applicator?: string;
  reentryHours?: number;
  notes?: string;
};

/** `from: 'build'` marks a reading a satellite build added; a rebuild replaces only those. */
export type Reading = { label: string; value: string; unit?: string; from?: 'build' };

export type Twin = {
  id: string;
  name: string;
  category: TwinCategory;
  kind: string;
  icon: string;
  color: string;
  parcelId: string | null;
  geom: TwinGeom;
  specs: { sizeLabel?: string; installDate?: string; costUsd?: number; vendor?: string; notes?: string; builtAt?: number };
  status: { online: boolean; readings: Reading[] };
  maintenance: MaintenanceEntry[];
  docs: TwinDoc[];
  linkedTwinIds: string[];
  events?: CalendarEvent[];
  routines?: Routine[];
  yields?: YieldRecord[];
  treatments?: Treatment[];
  createdAt: number;
  updatedAt: number;
};

export type CatalogItem = {
  kind: string;
  category: TwinCategory;
  name: string;
  icon: string;
  color: string;
  defaultGeomType: TwinGeom['type'];
  defaultSize?: { widthM?: number; heightM?: number; radiusM?: number };
};

// Farm-native object library — what an operator can twin. Colors are per-object
// identity accents. Grouped to cover the common surface of farm management:
// buildings, machinery, crops/beds, land zones, livestock, water, and access.
export const CATALOG: CatalogItem[] = [
  // ---- Structures --------------------------------------------------------
  { kind: 'barn', category: 'structure', name: 'Barn', icon: '🏚️', color: '#8B5A3C', defaultGeomType: 'rect', defaultSize: { widthM: 30, heightM: 15 } },
  { kind: 'silo', category: 'structure', name: 'Grain Silo', icon: '🏗️', color: '#A8A29E', defaultGeomType: 'circle', defaultSize: { radiusM: 6 } },
  { kind: 'grainbin', category: 'structure', name: 'Grain Bin', icon: '🫙', color: '#B7B0A5', defaultGeomType: 'circle', defaultSize: { radiusM: 5 } },
  { kind: 'shed', category: 'structure', name: 'Machine Shed', icon: '🛖', color: '#B08968', defaultGeomType: 'rect', defaultSize: { widthM: 18, heightM: 10 } },
  { kind: 'workshop', category: 'structure', name: 'Workshop', icon: '🔧', color: '#9A8478', defaultGeomType: 'rect', defaultSize: { widthM: 12, heightM: 9 } },
  { kind: 'greenhouse', category: 'structure', name: 'Greenhouse', icon: '🌿', color: '#7BB661', defaultGeomType: 'rect', defaultSize: { widthM: 20, heightM: 8 } },
  { kind: 'packhouse', category: 'structure', name: 'Pack House', icon: '📦', color: '#C89B3C', defaultGeomType: 'rect', defaultSize: { widthM: 24, heightM: 16 } },
  { kind: 'coldstore', category: 'structure', name: 'Cold Storage', icon: '❄️', color: '#5AB0D6', defaultGeomType: 'rect', defaultSize: { widthM: 16, heightM: 12 } },
  { kind: 'inputstore', category: 'structure', name: 'Input Store', icon: '🧪', color: '#B06AB3', defaultGeomType: 'rect', defaultSize: { widthM: 10, heightM: 8 } },
  { kind: 'fueldepot', category: 'structure', name: 'Fuel Depot', icon: '⛽', color: '#C4632F', defaultGeomType: 'rect', defaultSize: { widthM: 8, heightM: 6 } },
  { kind: 'farmhouse', category: 'structure', name: 'Farmhouse', icon: '🏡', color: '#C77D5E', defaultGeomType: 'rect', defaultSize: { widthM: 14, heightM: 12 } },
  { kind: 'office', category: 'structure', name: 'Farm Office', icon: '🏢', color: '#7E8CA3', defaultGeomType: 'rect', defaultSize: { widthM: 10, heightM: 8 } },
  { kind: 'scalehouse', category: 'structure', name: 'Scale House', icon: '⚖️', color: '#8A8F98', defaultGeomType: 'rect', defaultSize: { widthM: 6, heightM: 4 } },
  { kind: 'solararray', category: 'structure', name: 'Solar Array', icon: '🔆', color: '#EAB308', defaultGeomType: 'rect', defaultSize: { widthM: 20, heightM: 12 } },

  // ---- Equipment ---------------------------------------------------------
  { kind: 'tractor', category: 'equipment', name: 'Tractor', icon: '🚜', color: '#4C9F70', defaultGeomType: 'point' },
  { kind: 'combine', category: 'equipment', name: 'Combine', icon: '🌾', color: '#C6972F', defaultGeomType: 'point' },
  { kind: 'planter', category: 'equipment', name: 'Planter', icon: '🌱', color: '#5FA052', defaultGeomType: 'point' },
  { kind: 'sprayer', category: 'equipment', name: 'Sprayer', icon: '💦', color: '#4DA3C7', defaultGeomType: 'point' },
  { kind: 'baler', category: 'equipment', name: 'Baler', icon: '🧺', color: '#B79A5B', defaultGeomType: 'point' },
  { kind: 'pivot', category: 'equipment', name: 'Center Pivot', icon: '💧', color: '#5B8DEF', defaultGeomType: 'circle', defaultSize: { radiusM: 200 } },
  { kind: 'pump', category: 'equipment', name: 'Irrigation Pump', icon: '⚙️', color: '#5F7A99', defaultGeomType: 'point' },
  { kind: 'drone', category: 'equipment', name: 'Scout Drone', icon: '🛸', color: '#8B5CF6', defaultGeomType: 'point' },
  { kind: 'sensor', category: 'equipment', name: 'Soil Sensor', icon: '📡', color: '#F59E0B', defaultGeomType: 'point' },
  { kind: 'weather', category: 'equipment', name: 'Weather Station', icon: '🌦️', color: '#0EA5E9', defaultGeomType: 'point' },
  { kind: 'camera', category: 'equipment', name: 'Field Camera', icon: '📷', color: '#6366F1', defaultGeomType: 'point' },
  { kind: 'gateway', category: 'equipment', name: 'IoT Gateway', icon: '🛰️', color: '#14B8A6', defaultGeomType: 'point' },
  { kind: 'generator', category: 'equipment', name: 'Generator', icon: '🔌', color: '#A16207', defaultGeomType: 'point' },

  // ---- Crops & Beds ------------------------------------------------------
  { kind: 'row', category: 'crop', name: 'Crop Row', icon: '🌽', color: '#E8A24B', defaultGeomType: 'polyline' },
  { kind: 'orchard', category: 'crop', name: 'Orchard Block', icon: '🌳', color: '#6B8E23', defaultGeomType: 'rect', defaultSize: { widthM: 60, heightM: 40 } },
  { kind: 'vineyard', category: 'crop', name: 'Vineyard Block', icon: '🍇', color: '#7C3AED', defaultGeomType: 'rect', defaultSize: { widthM: 50, heightM: 40 } },
  { kind: 'berry', category: 'crop', name: 'Berry Field', icon: '🫐', color: '#4338CA', defaultGeomType: 'rect', defaultSize: { widthM: 40, heightM: 30 } },
  { kind: 'plot', category: 'crop', name: 'Trial Plot', icon: '🧬', color: '#C6A15B', defaultGeomType: 'rect', defaultSize: { widthM: 20, heightM: 20 } },
  { kind: 'cover', category: 'crop', name: 'Cover Crop', icon: '🍀', color: '#4B8B3B', defaultGeomType: 'rect', defaultSize: { widthM: 40, heightM: 40 } },
  { kind: 'raisedbed', category: 'crop', name: 'Raised Bed', icon: '🪴', color: '#8D6E63', defaultGeomType: 'rect', defaultSize: { widthM: 12, heightM: 3 } },
  { kind: 'nursery', category: 'crop', name: 'Nursery', icon: '🎋', color: '#6D9F71', defaultGeomType: 'rect', defaultSize: { widthM: 24, heightM: 16 } },

  // ---- Fields & Zones (drawn parcels) ------------------------------------
  { kind: 'field', category: 'field', name: 'Crop Field', icon: '🟩', color: '#65A30D', defaultGeomType: 'polygon' },
  { kind: 'pasture', category: 'field', name: 'Pasture', icon: '🌿', color: '#7CB342', defaultGeomType: 'polygon' },
  { kind: 'hayfield', category: 'field', name: 'Hay Field', icon: '🟨', color: '#CA8A04', defaultGeomType: 'polygon' },
  { kind: 'paddock', category: 'field', name: 'Grazing Paddock', icon: '🔲', color: '#84A17A', defaultGeomType: 'polygon' },
  { kind: 'mgmtzone', category: 'field', name: 'Management Zone', icon: '🗺️', color: '#F59E0B', defaultGeomType: 'polygon' },
  { kind: 'buffer', category: 'field', name: 'Buffer Strip', icon: '🌾', color: '#94A34B', defaultGeomType: 'polygon' },
  { kind: 'fallow', category: 'field', name: 'Fallow Ground', icon: '🟫', color: '#A87C4F', defaultGeomType: 'polygon' },
  { kind: 'terrace', category: 'field', name: 'Terrace', icon: '📶', color: '#8B7355', defaultGeomType: 'polygon' },

  // ---- Livestock ---------------------------------------------------------
  { kind: 'herd', category: 'livestock', name: 'Cattle Herd', icon: '🐄', color: '#8B6F47', defaultGeomType: 'circle', defaultSize: { radiusM: 30 } },
  { kind: 'dairy', category: 'livestock', name: 'Dairy Herd', icon: '🥛', color: '#B0A99F', defaultGeomType: 'circle', defaultSize: { radiusM: 25 } },
  { kind: 'sheep', category: 'livestock', name: 'Sheep Flock', icon: '🐑', color: '#C9C2B8', defaultGeomType: 'circle', defaultSize: { radiusM: 25 } },
  { kind: 'goats', category: 'livestock', name: 'Goat Herd', icon: '🐐', color: '#A98B6F', defaultGeomType: 'circle', defaultSize: { radiusM: 20 } },
  { kind: 'poultry', category: 'livestock', name: 'Poultry House', icon: '🐔', color: '#D9A441', defaultGeomType: 'rect', defaultSize: { widthM: 90, heightM: 15 } },
  { kind: 'pigbarn', category: 'livestock', name: 'Pig Barn', icon: '🐖', color: '#C58A9B', defaultGeomType: 'rect', defaultSize: { widthM: 40, heightM: 18 } },
  { kind: 'apiary', category: 'livestock', name: 'Apiary', icon: '🐝', color: '#D4A017', defaultGeomType: 'point' },
  { kind: 'trough', category: 'livestock', name: 'Water Trough', icon: '🪣', color: '#4C87A6', defaultGeomType: 'point' },

  // ---- Water -------------------------------------------------------------
  { kind: 'pond', category: 'water', name: 'Pond', icon: '🪷', color: '#3B82C4', defaultGeomType: 'circle', defaultSize: { radiusM: 25 } },
  { kind: 'reservoir', category: 'water', name: 'Reservoir', icon: '🌊', color: '#2563EB', defaultGeomType: 'polygon' },
  { kind: 'wetland', category: 'water', name: 'Wetland', icon: '🦆', color: '#0F766E', defaultGeomType: 'polygon' },
  { kind: 'well', category: 'water', name: 'Well', icon: '⛲', color: '#0891B2', defaultGeomType: 'point' },
  { kind: 'tank', category: 'water', name: 'Water Tank', icon: '🛢️', color: '#0D9488', defaultGeomType: 'circle', defaultSize: { radiusM: 4 } },
  { kind: 'canal', category: 'water', name: 'Canal / Ditch', icon: '🏞️', color: '#0EA5A0', defaultGeomType: 'polyline' },
  { kind: 'tiledrain', category: 'water', name: 'Tile Drain', icon: '➰', color: '#64748B', defaultGeomType: 'polyline' },
  { kind: 'raingauge', category: 'water', name: 'Rain Gauge', icon: '🌧️', color: '#38BDF8', defaultGeomType: 'point' },

  // ---- Access & Utility --------------------------------------------------
  { kind: 'boundary', category: 'infra', name: 'Property Boundary', icon: '📐', color: '#6E97FF', defaultGeomType: 'polygon' },
  { kind: 'road', category: 'infra', name: 'Access Road', icon: '🛣️', color: '#9CA3AF', defaultGeomType: 'polyline' },
  { kind: 'fence', category: 'infra', name: 'Fence Line', icon: '🔗', color: '#78716C', defaultGeomType: 'polyline' },
  { kind: 'powerline', category: 'infra', name: 'Power Line', icon: '⚡', color: '#EAB308', defaultGeomType: 'polyline' },
  { kind: 'gate', category: 'infra', name: 'Farm Gate', icon: '🚪', color: '#A16207', defaultGeomType: 'point' },
  { kind: 'entrance', category: 'infra', name: 'Field Entrance', icon: '📍', color: '#EF6C42', defaultGeomType: 'point' },
  { kind: 'bridge', category: 'infra', name: 'Bridge / Crossing', icon: '🌉', color: '#8B9DC3', defaultGeomType: 'point' },
  { kind: 'parking', category: 'infra', name: 'Yard / Parking', icon: '🅿️', color: '#71717A', defaultGeomType: 'rect', defaultSize: { widthM: 20, heightM: 14 } },
];

export const CATEGORY_LABEL: Record<TwinCategory, string> = {
  structure: 'Structures',
  equipment: 'Equipment',
  crop: 'Crops & Beds',
  field: 'Fields & Zones',
  livestock: 'Livestock',
  water: 'Water',
  infra: 'Access & Utility',
};

// A sensible default AOI (central Iowa) so a freshly-placed twin has geometry.
const DEFAULT_CENTER: [number, number] = [-93.63, 42.03];

export function makeTwinFromCatalog(item: CatalogItem, parcelId: string | null = null): Twin {
  const now = Date.now();
  const jitter = () => (Math.random() - 0.5) * 0.004;
  const center: [number, number] = [DEFAULT_CENTER[0] + jitter(), DEFAULT_CENTER[1] + jitter()];
  let geom: TwinGeom;
  switch (item.defaultGeomType) {
    case 'circle': geom = { type: 'circle', center, radiusM: item.defaultSize?.radiusM ?? 20 }; break;
    case 'rect':   geom = { type: 'rect', center, widthM: item.defaultSize?.widthM ?? 20, heightM: item.defaultSize?.heightM ?? 20, rotation: 0 }; break;
    case 'polyline': geom = { type: 'polyline', points: [center, [center[0] + 0.001, center[1] + 0.0006]] }; break;
    case 'polygon': { const d = 0.0009; geom = { type: 'polygon', ring: [[center[0] - d, center[1] - d], [center[0] + d, center[1] - d], [center[0] + d, center[1] + d], [center[0] - d, center[1] + d], [center[0] - d, center[1] - d]] }; break; }
    default: geom = { type: 'point', lng: center[0], lat: center[1], rotation: 0, scale: 1 };
  }
  return {
    id: `t_${now}_${Math.random().toString(36).slice(2, 8)}`,
    name: item.name,
    category: item.category,
    kind: item.kind,
    icon: item.icon,
    color: item.color,
    parcelId,
    geom,
    specs: {},
    status: { online: false, readings: [] },   // only what someone enters
    maintenance: [],
    docs: [],
    linkedTwinIds: [],
    events: [],
    routines: [],
    yields: [],
    treatments: [],
    createdAt: now,
    updatedAt: now,
  };
}

// ---- the store: on the server (features/twin-store), shared by the account ------------
// studio-sync.ts does the loading, the one-time upload of browser twins and the saving.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A twin as the server keeps it. */
export type TwinWire = { id: string; farmId: string | null; kind: string; name: string; geometry: TwinGeom; data: Record<string, unknown> };

export function twinToWire(t: Twin): TwinWire | null {
  const id = wireId(t?.id);
  if (!id || !t.geom) return null;
  const { id: _id, name, kind, parcelId, geom, ...rest } = t;
  void _id;
  return {
    id,
    farmId: typeof parcelId === 'string' && UUID_RE.test(parcelId) ? parcelId.toLowerCase() : null,
    kind: typeof kind === 'string' && /^[a-z0-9_-]{1,40}$/.test(kind) ? kind : 'other',
    // A twin needs a name on the server; one cleared to nothing is kept as "Untitled".
    name: (typeof name === 'string' ? name.trim().slice(0, 200) : '') || 'Untitled',
    geometry: geom,
    data: { ...rest, linkedTwinIds: (rest.linkedTwinIds ?? []).map(wireId).filter((x): x is string => !!x) },
  };
}

export function twinFromWire(row: unknown): Twin | null {
  const w = row as Partial<TwinWire> & { createdAt?: string; updatedAt?: string } | null;
  if (!w || typeof w.id !== 'string' || !w.geometry || typeof w.name !== 'string') return null;
  const d = (w.data && typeof w.data === 'object' ? w.data : {}) as Partial<Twin>;
  const ms = (v: unknown, at: unknown) => (typeof v === 'number' ? v : Date.parse(String(at ?? '')) || Date.now());
  return {
    category: 'structure', icon: '📍', color: '#6E97FF', specs: {}, status: { online: false, readings: [] },
    maintenance: [], docs: [], linkedTwinIds: [],
    ...d,
    id: w.id,
    name: w.name,
    kind: String(w.kind ?? 'other'),
    parcelId: w.farmId ?? null,
    geom: w.geometry,
    createdAt: ms(d.createdAt, w.createdAt),
    updatedAt: ms(d.updatedAt, w.updatedAt),
  };
}

const store = createSyncedList<Twin, TwinWire>({
  kind: 'twins', base: '/farm/twins', field: 'twins', noun: 'twin',
  toWire: twinToWire, fromWire: twinFromWire, writes: 'create', versioned: true, saveDelayMs: 600,
});

const serverSnapshot = (): SyncView<Twin> => ({
  phase: 'loading', items: [], loadError: null, loadRefusal: null, saveError: null, unsaved: 0, refused: [], conflicts: [], notice: null,
});

const HISTORY_LIMIT = 50;
let undoStack: Twin[][] = [];
let redoStack: Twin[][] = [];
let hasHistory = false;

/** Where the twins stand: loading, loaded, failed, and whether changes are saved. */
export function useTwinSync() {
  const view = useSyncExternalStore(store.subscribe, store.snapshot, serverSnapshot);
  return { ...view, retry: store.flush, reload: store.reload, resolve: store.resolve, dismissNotice: store.dismissNotice };
}

export function useTwins() {
  const view = useSyncExternalStore(store.subscribe, store.snapshot, serverSnapshot);
  const twins = view.items;
  // Never undo into another customer's or person's list: history starts again when the list is reloaded.
  if (view.phase !== 'ready' && hasHistory) { undoStack = []; redoStack = []; hasHistory = false; }

  const commit = useCallback((next: Twin[] | ((prev: Twin[]) => Twin[])) => {
    const prev = store.snapshot().items;
    const value = typeof next === 'function' ? (next as (p: Twin[]) => Twin[])(prev) : next;
    if (!store.apply(value)) return;
    hasHistory = true;
    undoStack.push(prev);
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
    redoStack = [];
  }, []);

  const addTwin = useCallback((twin: Twin) => commit((p) => [...p, twin]), [commit]);
  const updateTwin = useCallback(
    (id: string, patch: Partial<Twin> | ((t: Twin) => Twin)) =>
      commit((p) => p.map((t) => (t.id === id
        ? (typeof patch === 'function' ? (patch as (t: Twin) => Twin)(t) : { ...t, ...patch, updatedAt: Date.now() })
        : t))),
    [commit],
  );
  const removeTwin = useCallback((id: string) => commit((p) => p.filter((t) => t.id !== id)), [commit]);
  const duplicateTwin = useCallback((id: string) => commit((p) => {
    const src = p.find((t) => t.id === id);
    if (!src) return p;
    return [...p, { ...src, id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, name: `${src.name} copy`, createdAt: Date.now(), updatedAt: Date.now() }];
  }), [commit]);

  const undo = useCallback(() => {
    const prev = undoStack.pop(); if (!prev) return;
    const now = store.snapshot().items;
    if (store.apply(prev)) redoStack.push(now); else undoStack.push(prev);
  }, []);
  const redo = useCallback(() => {
    const next = redoStack.pop(); if (!next) return;
    const now = store.snapshot().items;
    if (store.apply(next)) undoStack.push(now); else redoStack.push(next);
  }, []);

  return { twins, addTwin, updateTwin, removeTwin, duplicateTwin, undo, redo, flush: store.flush, phase: view.phase };
}

export function getTwinById(id: string): Twin | null {
  return store.snapshot().items.find((t) => t.id === id) ?? null;
}

/** Add-or-replace a twin from outside the React tree (e.g. the background scan
 *  runner materializing a backend-composed parcel twin). Waits for the list to load,
 *  then saves it; does not touch the undo stack. → whether it was taken. */
export async function upsertTwinExternal(twin: Twin): Promise<boolean> {
  if (!(await store.ready())) return false;
  const list = store.snapshot().items;
  const idx = list.findIndex((t) => t.id === twin.id);
  return store.apply(idx >= 0 ? list.map((t) => (t.id === twin.id ? twin : t)) : [...list, twin]);
}

export function geomCenter(g: TwinGeom): [number, number] {
  if (g.type === 'point') return [g.lng, g.lat];
  if (g.type === 'rect' || g.type === 'circle') return g.center;
  const pts = g.type === 'polygon' ? g.ring : g.points;
  let x = 0, y = 0;
  for (const p of pts) { x += p[0]; y += p[1]; }
  return [x / pts.length, y / pts.length];
}

// Planar shoelace area (equirectangular meters about the ring centroid) → m².
function ringAreaM2(ring: [number, number][]): number {
  if (ring.length < 3) return 0;
  let cy = 0;
  for (const [, y] of ring) cy += y;
  cy /= ring.length;
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.cos((cy * Math.PI) / 180);
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    a += (x1 * mPerDegLng) * (y2 * mPerDegLat) - (x2 * mPerDegLng) * (y1 * mPerDegLat);
  }
  return Math.abs(a) / 2;
}

export function geomAreaAcres(g: TwinGeom): number | null {
  if (g.type === 'circle') return (Math.PI * g.radiusM * g.radiusM) / 4046.86;
  if (g.type === 'rect') return (g.widthM * g.heightM) / 4046.86;
  if (g.type === 'polygon') return ringAreaM2(g.ring) / 4046.86;
  return null;
}

// ---- geometry → lng/lat helpers (for the property placement map) ------------

export function metersToLngLat(centerLat: number, dxM: number, dyM: number): [number, number] {
  const dLat = dyM / 111320;
  const dLng = dxM / (111320 * Math.cos((centerLat * Math.PI) / 180));
  return [dLng, dLat];
}

export function circlePolygon(center: [number, number], radiusM: number, segments = 48): [number, number][] {
  const [cx, cy] = center;
  const ring: [number, number][] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const [dLng, dLat] = metersToLngLat(cy, Math.cos(a) * radiusM, Math.sin(a) * radiusM);
    ring.push([cx + dLng, cy + dLat]);
  }
  ring.push(ring[0]);
  return ring;
}

export function rectPolygon(center: [number, number], widthM: number, heightM: number, rotationDeg: number): [number, number][] {
  const [cx, cy] = center;
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const hw = widthM / 2, hh = heightM / 2;
  const local: [number, number][] = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  const ring: [number, number][] = local.map(([x, y]) => {
    const rx = x * cos - y * sin, ry = x * sin + y * cos;
    const [dLng, dLat] = metersToLngLat(cy, rx, ry);
    return [cx + dLng, cy + dLat];
  });
  ring.push(ring[0]);
  return ring;
}

/** Split twins into polygon / line / point FeatureCollections for the map. */
export function twinsToGeoJSON(twins: Twin[]) {
  const polygons: GeoJSON.Feature[] = [];
  const lines: GeoJSON.Feature[] = [];
  const points: GeoJSON.Feature[] = [];
  for (const t of twins) {
    const props = { id: t.id, name: t.name, color: t.color, icon: t.icon, category: t.category, kind: t.kind };
    if (t.geom.type === 'point') {
      points.push({ type: 'Feature', id: t.id, properties: props, geometry: { type: 'Point', coordinates: [t.geom.lng, t.geom.lat] } });
    } else if (t.geom.type === 'circle') {
      polygons.push({ type: 'Feature', id: t.id, properties: props, geometry: { type: 'Polygon', coordinates: [circlePolygon(t.geom.center, t.geom.radiusM)] } });
      points.push({ type: 'Feature', id: `${t.id}__c`, properties: props, geometry: { type: 'Point', coordinates: t.geom.center } });
    } else if (t.geom.type === 'rect') {
      polygons.push({ type: 'Feature', id: t.id, properties: props, geometry: { type: 'Polygon', coordinates: [rectPolygon(t.geom.center, t.geom.widthM, t.geom.heightM, t.geom.rotation)] } });
      points.push({ type: 'Feature', id: `${t.id}__c`, properties: props, geometry: { type: 'Point', coordinates: t.geom.center } });
    } else if (t.geom.type === 'polygon') {
      const ring = t.geom.ring.length && (t.geom.ring[0][0] !== t.geom.ring[t.geom.ring.length - 1][0] || t.geom.ring[0][1] !== t.geom.ring[t.geom.ring.length - 1][1])
        ? [...t.geom.ring, t.geom.ring[0]] : t.geom.ring;
      polygons.push({ type: 'Feature', id: t.id, properties: props, geometry: { type: 'Polygon', coordinates: [ring] } });
      points.push({ type: 'Feature', id: `${t.id}__c`, properties: props, geometry: { type: 'Point', coordinates: geomCenter(t.geom) } });
    } else {
      lines.push({ type: 'Feature', id: t.id, properties: props, geometry: { type: 'LineString', coordinates: t.geom.points } });
      if (t.geom.points.length) points.push({ type: 'Feature', id: `${t.id}__c`, properties: props, geometry: { type: 'Point', coordinates: t.geom.points[0] } });
    }
  }
  return {
    polygons: { type: 'FeatureCollection' as const, features: polygons },
    lines: { type: 'FeatureCollection' as const, features: lines },
    points: { type: 'FeatureCollection' as const, features: points },
  };
}
