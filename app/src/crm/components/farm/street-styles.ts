// Street maps: one place for the OpenFreeMap style addresses (docs/core/map-tile-terms.md).
//
// OpenFreeMap allows commercial use with no key and no request limit; the credit
// "OpenFreeMap © OpenMapTiles Data from OpenStreetMap" comes from its own tile description, so
// MapLibre's attribution control shows it whenever a street layer is on screen.
// CARTO (now key-only) and the OpenStreetMap tile server's a/b/c names are no longer used.
//
// Two ways to use it:
//   * a whole street map: pass STREET_STYLES.<name> to MapLibre as the style (customer portal,
//     field maps);
//   * streets under the satellite imagery in a style of our own (the dashboard 2D map and globe):
//     addStreetLayers() copies a street style's layers in, hidden until setStreetLayersVisible().
//
// Cesium (the HD 3D view) draws raster tiles only and cannot use these vector styles.

export const OPENFREEMAP_HOST = 'https://tiles.openfreemap.org';

/** Label glyphs for our own map styles (satellite maps with labels of ours). OpenFreeMap serves
 *  single fonts only ("Noto Sans Regular", "Noto Sans Bold", "Noto Sans Italic"); a list of two
 *  fonts, or MapLibre's default "Open Sans Regular,Arial Unicode MS Regular", answers 404 and
 *  the labels do not draw. So every symbol layer of ours names LABEL_FONT. The MapLibre demo
 *  server (demotiles.maplibre.org) and fonts.openmaptiles.org are not used (map-tile-terms.md). */
export const MAP_GLYPHS = `${OPENFREEMAP_HOST}/fonts/{fontstack}/{range}.pbf`;
export const LABEL_FONT = ['Noto Sans Regular'];

export const STREET_STYLES = {
  /** Light grey streets (the old CARTO "light_all" look). */
  positron: `${OPENFREEMAP_HOST}/styles/positron`,
  /** Dark streets (the old CARTO "dark_all" / Dark Matter look). */
  dark: `${OPENFREEMAP_HOST}/styles/dark`,
  /** Full-colour streets (the old CARTO Voyager look). */
  liberty: `${OPENFREEMAP_HOST}/styles/liberty`,
  bright: `${OPENFREEMAP_HOST}/styles/bright`,
} as const;
export type StreetStyleName = keyof typeof STREET_STYLES;

/** Plain-text credit, for places that are not a map's attribution control. */
export { OPENFREEMAP_CREDIT } from './credit-words.ts';

/** Ids of the layers and sources addStreetLayers() copies in start with this. */
export const STREET_PREFIX = 'street-';

// --- pure: no map needed (tests/unit/street-styles.test.mjs) ---

interface StyleLayerLike { id: string; type?: string; source?: string; layout?: Record<string, unknown>; [k: string]: unknown }
interface StyleLike { sources?: Record<string, unknown>; layers?: StyleLayerLike[]; glyphs?: string; sprite?: unknown }

/**
 * A street style's sources and layers, renamed with STREET_PREFIX so they cannot clash with the
 * screen's own, and each layer's own visibility kept (some street layers start hidden).
 */
export function prefixStreetStyle(style: StyleLike): {
  sources: Record<string, unknown>;
  layers: StyleLayerLike[];
  visibility: Record<string, 'visible' | 'none'>;
  glyphs?: string;
  sprite?: unknown;
} {
  const sources: Record<string, unknown> = {};
  for (const [id, s] of Object.entries(style.sources ?? {})) sources[STREET_PREFIX + id] = s;
  const visibility: Record<string, 'visible' | 'none'> = {};
  const layers = (style.layers ?? []).map((l) => {
    const id = STREET_PREFIX + l.id;
    visibility[id] = l.layout?.visibility === 'none' ? 'none' : 'visible';
    const out: StyleLayerLike = { ...l, id, layout: { ...(l.layout ?? {}), visibility: 'none' } };
    if (typeof l.source === 'string') out.source = STREET_PREFIX + l.source;
    return out;
  });
  return { sources, layers, visibility, glyphs: style.glyphs, sprite: style.sprite };
}
// --- end pure ---

// One fetch per style address for the whole page.
const loaded = new Map<string, Promise<StyleLike>>();
function loadStyle(url: string): Promise<StyleLike> {
  let p = loaded.get(url);
  if (!p) {
    p = fetch(url).then((r) => { if (!r.ok) throw new Error(`street style ${r.status}`); return r.json() as Promise<StyleLike>; });
    p.catch(() => loaded.delete(url));
    loaded.set(url, p);
  }
  return p;
}

interface StreetMap {
  getLayer(id: string): unknown;
  getSource(id: string): unknown;
  addSource(id: string, s: unknown): void;
  addLayer(l: unknown, before?: string): void;
  setLayoutProperty(id: string, p: string, v: unknown): void;
  getStyle(): { layers?: Array<{ id: string }> } | undefined;
  setGlyphs?(url: string | null): void;
  setSprite?(s: unknown): void;
}

// What each map was last asked for, so a toggle made while the style is still loading wins.
const wanted = new WeakMap<object, boolean>();
const visibilityOf = new WeakMap<object, Record<string, 'visible' | 'none'>>();

/** Show or hide the street layers addStreetLayers() put on this map. */
export function setStreetLayersVisible(mapIn: unknown, on: boolean): void {
  const map = mapIn as StreetMap;
  wanted.set(map, on);
  const vis = visibilityOf.get(map);
  if (!vis) return; // not loaded yet: addStreetLayers applies the wish when it lands
  for (const [id, v] of Object.entries(vis)) {
    try { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? v : 'none'); } catch { /* style swapping */ }
  }
}

/**
 * Copy a street style's layers into the map's current style, directly under `beforeId` (the
 * satellite layer), hidden unless `visible`. Safe to call again after a setStyle() wiped them:
 * what is already there is kept. Skips quietly if `beforeId` is gone by the time the style
 * arrives (the screen moved to another style).
 */
export async function addStreetLayers(
  mapIn: unknown,
  { beforeId, visible, style = 'positron' }: { beforeId: string; visible?: boolean; style?: StreetStyleName },
): Promise<boolean> {
  const map = mapIn as StreetMap;
  if (visible !== undefined) wanted.set(map, visible);
  let spec: StyleLike;
  try { spec = await loadStyle(STREET_STYLES[style]); } catch (e) { console.warn('[street-styles] style not loaded', e); return false; }
  if (!map.getLayer(beforeId)) return false;
  const p = prefixStreetStyle(spec);
  try {
    if (p.glyphs && map.setGlyphs) map.setGlyphs(p.glyphs);
    if (p.sprite && map.setSprite) map.setSprite(p.sprite);
    for (const [id, s] of Object.entries(p.sources)) if (!map.getSource(id)) map.addSource(id, s);
    for (const l of p.layers) if (!map.getLayer(l.id)) map.addLayer(l, beforeId);
  } catch (e) {
    console.warn('[street-styles] street layers not added', e);
    return false;
  }
  visibilityOf.set(map, p.visibility);
  setStreetLayersVisible(map, wanted.get(map) ?? false);
  return true;
}
