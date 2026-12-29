// The satellite basemap: one place for the tile address, its zoom range and its credit, so every
// map shows the same imagery and a later setting can change it here (docs/core/data-credits.md).
//
// EOxCloudless 2016 (Sentinel-2, 10 m), CC BY 4.0. EOX's FAQ allows a commercial app to use the
// free 2016 endpoint "provided traffic is reasonable"; its 2018+ layers are non-commercial on the
// free endpoint, so do not change the layer to a later year without a paid EOX licence.
// No key, no account. The tiles allow cross-origin reads (WebGL textures need that).
//
// Over US farms, at field zoom, a sharper layer sits on top: USGS The National Map's
// USGSImageryOnly (mostly 1 m USDA NAIP), public domain, no key. See "US aerial imagery" below.
import { IMAGERY_ATTRIBUTION, IMAGERY_CREDIT, US_IMAGERY_ATTRIBUTION, US_IMAGERY_CREDIT } from './credit-words.ts';
import { US_LOWER48_BOUNDS, US_LOWER48_RING } from './us-outline.ts';

export const IMAGERY_HOST = 'https://tiles.maps.eox.at';
export const IMAGERY_LAYER = 's2cloudless_3857';
/** XYZ template (WMTS REST: TileMatrix/TileRow/TileCol = z/y/x). */
export const IMAGERY_TILES = `${IMAGERY_HOST}/wmts/1.0.0/${IMAGERY_LAYER}/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg`;
/** 10 m pixels are sharp to about z14; one more level, then MapLibre stretches the z15 tile
 *  instead of asking EOX for upsampled tiles (keeps our traffic "reasonable"). */
export const IMAGERY_MAXZOOM = 15;
export const IMAGERY_TILE_SIZE = 256;

// ---- our own copy of the EOX tiles (features/eox-tiles, docs/core/eox-tile-cache.md) -------------
// Off until the owner switches 'eox-tile-cache' on. Then src/crm/features/eox-tiles asks the
// server once per page and calls setImageryCache(), and every EOX tile below comes from our
// own origin instead of tiles.maps.eox.at: the same 2016 pictures, the same credit, the same
// zoom range. Off, or before the answer arrives, or if anything fails: straight from EOX.
/** Path of our cache's tiles. Its order is z/x/y (EOX's own is z/y/x). */
export const IMAGERY_CACHE_PATH = '/api/v1/farm/tiles/eox/';
const CACHE_TEMPLATE_RE = /^(https?:\/\/[^/?#\s]+)?\/api\/v1\/farm\/tiles\/eox\/\{z\}\/\{x\}\/\{y\}\.jpg$/;
let cacheTemplate: string | null = null;

/** Point every EOX tile at our cache (a template on our own path, ideally absolute), or back at EOX
 *  with null. Anything that is not our cache's path is refused, and EOX is used. */
export function setImageryCache(template: string | null): boolean {
  cacheTemplate = template && CACHE_TEMPLATE_RE.test(template) ? template : null;
  return cacheTemplate !== null;
}

/** The EOX tile template the maps use now: our cache when it is on, else EOX itself. */
export function imageryTiles(): string {
  return cacheTemplate ?? IMAGERY_TILES;
}

/** Whether a tile template is the EOX imagery, from EOX or from our cache. */
export function isImageryTiles(url: string): boolean {
  return url.startsWith(IMAGERY_HOST) || CACHE_TEMPLATE_RE.test(url);
}

/** One tile's address, for engines that draw tiles themselves (the 3D views). */
export function imageryTileUrl(z: number, x: number, y: number): string {
  return imageryTiles().replace('{z}', String(z)).replace('{y}', String(y)).replace('{x}', String(x));
}

/** A MapLibre raster source for the imagery, credit included. `tiles` is read when MapLibre reads
 *  the style, not when this is called, so a style built when a page loads (FarmMap, StudioMap) still
 *  follows the cache switch. */
export function imageryRasterSource(): { type: 'raster'; tiles: string[]; tileSize: number; maxzoom: number; attribution: string } {
  return { type: 'raster', get tiles() { return [imageryTiles()]; }, tileSize: IMAGERY_TILE_SIZE, maxzoom: IMAGERY_MAXZOOM, attribution: IMAGERY_ATTRIBUTION };
}

export { IMAGERY_ATTRIBUTION, IMAGERY_CREDIT, US_IMAGERY_ATTRIBUTION, US_IMAGERY_CREDIT };

// ---- US aerial imagery ---------------------------------------------------------------------------
// basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer (read 2026-12-28): a
// Web Mercator (3857) 256 px tile cache, ArcGIS REST tile/{level}/{row}/{col} = z/y/x. Tiles exist to
// level 16 (1:9,028); level 17 answers 404, so MapLibre stretches z16 past that. CORS:
// Access-Control-Allow-Origin: *. No key, no stated usage limit.
// Past its coverage (checked 2026-12-29 at the Canadian and Mexican borders and at sea): a tile
// wholly covered is an opaque JPEG; a tile the coverage edge crosses is a PNG, clear beyond the
// edge (the edge runs a few hundred metres to a few km past the border); a tile just outside is a
// wholly clear PNG; far outside, 404. Never an opaque blank. So with EOX drawn underneath, a
// USGS layer that spills over the border shows EOX there, not a hole.
// This is a USGS (US government) host, not an Esri tile host: the path says "arcgis" only
// because USGS serves it with ArcGIS Server software.
export const US_IMAGERY_HOST = 'https://basemap.nationalmap.gov';
export const US_IMAGERY_TILES = `${US_IMAGERY_HOST}/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}`;
export const US_IMAGERY_MAXZOOM = 16;
/** Below this the 10 m EOX layer is as good as 1 m; from here on (a few fields across) USGS draws. */
export const US_IMAGERY_MINZOOM = 11;
export const US_IMAGERY_SOURCE_ID = 'imagery-us';
export const US_IMAGERY_LAYER_ID = 'imagery-us';

export type ImageryBounds = readonly [number, number, number, number];

/**
 * Where the US layer is used. The lower 48 is an outline (us-outline.ts, made by
 * scripts/data/us-imagery-outline.py from the Census states): it follows the Canadian and Mexican
 * borders, about half a kilometre outside them (a little more on the Rio Grande), so a farm right
 * at the border gets USGS and a town over it does not; along sea coasts it runs a few km out to
 * stay small. Spilling over is the safe side: USGS tiles are clear past their coverage, and the
 * EOX layer under them shows through (see above). The islands are boxes of open sea round them;
 * St Thomas and St John stop south of the BVI.
 * Alaska is left out on purpose: USGS's Alaska layer is 10 m SPOT imagery under licence
 * restrictions (the service description says so), no sharper than EOX.
 * `bounds` is [west, south, east, north] and also bounds the MapLibre source, so tiles are only
 * asked for over the area the map is in.
 */
export const US_IMAGERY_AREAS: ReadonlyArray<{ name: string; bounds: ImageryBounds; ring?: ReadonlyArray<number> }> = [
  { name: 'Lower 48', bounds: US_LOWER48_BOUNDS, ring: US_LOWER48_RING },
  { name: 'Hawaii', bounds: [-160.60, 18.80, -154.70, 22.40] },
  { name: 'Puerto Rico, Vieques, Culebra', bounds: [-67.95, 17.85, -65.20, 18.55] },
  { name: 'St Thomas, St John (south of the BVI)', bounds: [-65.10, 18.28, -64.66, 18.42] },
  { name: 'St Croix', bounds: [-64.92, 17.65, -64.55, 17.80] },
  { name: 'Guam, Rota, Tinian, Saipan', bounds: [144.60, 13.20, 145.90, 15.30] },
  { name: 'American Samoa', bounds: [-170.90, -14.40, -169.40, -14.15] },
];

/** Whether [lng, lat] is inside a ring given as lng, lat, lng, lat, ... (even-odd rule). */
export function inRing(ring: ReadonlyArray<number>, lng: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], yi = ring[i + 1], xj = ring[j], yj = ring[j + 1];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The bounds of the US imagery area a point is in, or null. */
export function usImageryBoxAt(lng: number, lat: number): ImageryBounds | null {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  for (const a of US_IMAGERY_AREAS) {
    const b = a.bounds;
    if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) continue;
    if (!a.ring || inRing(a.ring, lng, lat)) return [b[0], b[1], b[2], b[3]];
  }
  return null;
}

/** Whether a farm (its centre [lng, lat], or its bbox [w, s, e, n]) gets the USGS layer. A bbox is
 *  judged by its centre: a farm straddling a box edge is still one farm. */
export function usesUsImagery(where: ReadonlyArray<number> | { lng: number; lat: number } | null | undefined): boolean {
  if (!where) return false;
  if (!Array.isArray(where)) { const p = where as { lng: number; lat: number }; return usImageryBoxAt(p.lng, p.lat) !== null; }
  if (where.length >= 4) return usImageryBoxAt((where[0] + where[2]) / 2, (where[1] + where[3]) / 2) !== null;
  if (where.length >= 2) return usImageryBoxAt(where[0], where[1]) !== null;
  return false;
}

/** One USGS tile's address (row is y, column is x). */
export function usImageryTileUrl(z: number, x: number, y: number): string {
  return US_IMAGERY_TILES.replace('{z}', String(z)).replace('{y}', String(y)).replace('{x}', String(x));
}

/** The MapLibre source for the US layer. `bounds` stops MapLibre asking USGS for tiles outside the
 *  box the map is in; `minzoom` means no request below field zoom. */
export function usImageryRasterSource(box?: ImageryBounds | null): {
  type: 'raster'; tiles: string[]; tileSize: number; minzoom: number; maxzoom: number; attribution: string; bounds?: [number, number, number, number];
} {
  const s: ReturnType<typeof usImageryRasterSource> = { type: 'raster', tiles: [US_IMAGERY_TILES], tileSize: IMAGERY_TILE_SIZE, minzoom: US_IMAGERY_MINZOOM, maxzoom: US_IMAGERY_MAXZOOM, attribution: US_IMAGERY_ATTRIBUTION };
  if (box) s.bounds = [box[0], box[1], box[2], box[3]];
  return s;
}

/** For engines that draw tiles themselves (the twin illustration): the imagery for a place. */
export function imageryAt(lng: number, lat: number): { us: boolean; maxzoom: number; credit: string; tileUrl: (z: number, x: number, y: number) => string } {
  return usImageryBoxAt(lng, lat)
    ? { us: true, maxzoom: US_IMAGERY_MAXZOOM, credit: US_IMAGERY_CREDIT, tileUrl: usImageryTileUrl }
    : { us: false, maxzoom: IMAGERY_MAXZOOM, credit: IMAGERY_CREDIT, tileUrl: imageryTileUrl };
}

/** The plain-text credit for what a self-drawn picture shows: USGS, EOX, or both (USGS first). */
export function imageryCredit(shown: { us: boolean; eox: boolean }): string {
  return [shown.us ? US_IMAGERY_CREDIT : '', shown.eox || !shown.us ? IMAGERY_CREDIT : ''].filter(Boolean).join('. ');
}

// The raster paint a satellite layer may carry (StudioMap dims and tints it); the US layer copies it.
const RASTER_PAINT = ['raster-opacity', 'raster-saturation', 'raster-contrast', 'raster-brightness-min', 'raster-brightness-max', 'raster-hue-rotate'] as const;

/** The minimum of a MapLibre map that followUsImagery uses (kept small so tests can fake it). */
export interface ImageryMap {
  getCenter(): { lng: number; lat: number };
  getStyle(): { layers?: Array<{ id: string; type: string; source?: string; layout?: { visibility?: string } }>; sources?: Record<string, { tiles?: string[]; bounds?: number[] }> } | undefined;
  getSource(id: string): unknown;
  getLayer(id: string): unknown;
  addSource(id: string, source: unknown): unknown;
  removeSource(id: string): unknown;
  addLayer(layer: unknown, beforeId?: string): unknown;
  removeLayer(id: string): unknown;
  getPaintProperty(layerId: string, name: string): unknown;
  setPaintProperty(layerId: string, name: string, value: unknown): unknown;
  on(type: string, fn: (e?: { sourceDataType?: string }) => void): unknown;
  off(type: string, fn: (e?: { sourceDataType?: string }) => void): unknown;
}

/** The id of the map's EOX layer (whatever the screen called it), or null when the map is showing
 *  another basemap (streets, dark) or has the imagery switched off. */
export function eoxLayerId(style: ReturnType<ImageryMap['getStyle']>): string | null {
  for (const l of style?.layers ?? []) {
    if (l.type !== 'raster' || !l.source || l.source === US_IMAGERY_SOURCE_ID || l.layout?.visibility === 'none') continue;
    if (style?.sources?.[l.source]?.tiles?.some((t) => isImageryTiles(t))) return l.id;
  }
  return null;
}

/**
 * Keep the US layer on a MapLibre map: while the view's centre is in a US area and the EOX layer is
 * showing, a USGS raster layer sits directly above it (from z11); anywhere else it is taken off.
 * The EOX layer stays underneath, so a USGS tile that is clear or fails (past the border, an outage) shows
 * EOX instead: that is the tile-failure fallback. MapLibre's credit control lists a source only
 * while one of its layers is drawn at the current zoom, so the credit names USGS only when its
 * tiles are on screen, and both when both are. Re-checked after every move and style change
 * (a setStyle() wipes added layers). Returns a function that stops following.
 */
// Takes a maplibregl.Map. Typed loosely: MapLibre's overloaded on()/getStyle() signatures do not
// match a small interface, and this module must not import maplibre-gl (tests run it in Node).
export function followUsImagery(mapIn: { getCenter(): { lng: number; lat: number }; on: unknown; getStyle: unknown }): () => void {
  const map = mapIn as unknown as ImageryMap;
  let busy = false;
  const sync = () => {
    if (busy) return;
    busy = true;
    try {
      const c = map.getCenter();
      const here = usImageryBoxAt(c.lng, c.lat);
      if (!here && !map.getLayer(US_IMAGERY_LAYER_ID) && !map.getSource(US_IMAGERY_SOURCE_ID)) return; // outside the US: nothing to do
      const style = map.getStyle();
      if (!style) return;
      const base = eoxLayerId(style);
      const box = base ? here : null;
      const src = map.getSource(US_IMAGERY_SOURCE_ID) ? style.sources?.[US_IMAGERY_SOURCE_ID] : undefined;
      const sameBox = !!src && !!box && Array.isArray(src.bounds) && src.bounds.every((v, i) => Math.abs(v - box[i]) < 1e-9);
      if (map.getLayer(US_IMAGERY_LAYER_ID) && (!box || !sameBox)) map.removeLayer(US_IMAGERY_LAYER_ID);
      if (src && (!box || !sameBox)) map.removeSource(US_IMAGERY_SOURCE_ID);
      if (!box || !base) return;
      if (!map.getSource(US_IMAGERY_SOURCE_ID)) map.addSource(US_IMAGERY_SOURCE_ID, usImageryRasterSource(box));
      if (!map.getLayer(US_IMAGERY_LAYER_ID)) {
        const layers = style.layers ?? [];
        const i = layers.findIndex((l) => l.id === base);
        const before = layers[i + 1]?.id;
        map.addLayer({ id: US_IMAGERY_LAYER_ID, type: 'raster', source: US_IMAGERY_SOURCE_ID, minzoom: US_IMAGERY_MINZOOM }, before);
      }
      for (const p of RASTER_PAINT) {
        const v = map.getPaintProperty(base, p);
        if (v !== undefined && JSON.stringify(v) !== JSON.stringify(map.getPaintProperty(US_IMAGERY_LAYER_ID, p))) map.setPaintProperty(US_IMAGERY_LAYER_ID, p, v);
      }
    } catch (e) {
      console.warn('[basemap] US imagery layer not set', e);
    } finally {
      busy = false;
    }
  };
  map.on('load', sync);
  map.on('moveend', sync);
  map.on('styledata', sync);
  // A source's tile list arrives with its metadata; tile-by-tile 'sourcedata' events are skipped.
  const onSourceData = (e?: { sourceDataType?: string }) => { if (e?.sourceDataType === 'metadata') sync(); };
  map.on('sourcedata', onSourceData);
  sync();
  return () => { map.off('load', sync); map.off('moveend', sync); map.off('styledata', sync); map.off('sourcedata', onSourceData); };
}

/** Set a paint property on the satellite imagery, the US layer included when it is on. */
export function setImageryPaint(map: Pick<ImageryMap, 'getLayer' | 'setPaintProperty'>, baseLayerId: string, name: string, value: unknown): void {
  map.setPaintProperty(baseLayerId, name, value);
  if (map.getLayer(US_IMAGERY_LAYER_ID)) map.setPaintProperty(US_IMAGERY_LAYER_ID, name, value);
}
