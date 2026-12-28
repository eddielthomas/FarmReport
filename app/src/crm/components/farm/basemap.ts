// The satellite basemap: one place for the tile address, its zoom range and its credit, so every
// map shows the same imagery and a later setting can change it here (docs/core/data-credits.md).
//
// EOxCloudless 2016 (Sentinel-2, 10 m), CC BY 4.0. EOX's FAQ allows a commercial app to use the
// free 2016 endpoint "provided traffic is reasonable"; its 2018+ layers are non-commercial on the
// free endpoint, so do not change the layer to a later year without a paid EOX licence.
// No key, no account. The tiles allow cross-origin reads (WebGL textures need that).
import { IMAGERY_ATTRIBUTION, IMAGERY_CREDIT } from './credit-words.ts';

export const IMAGERY_HOST = 'https://tiles.maps.eox.at';
export const IMAGERY_LAYER = 's2cloudless_3857';
/** XYZ template (WMTS REST: TileMatrix/TileRow/TileCol = z/y/x). */
export const IMAGERY_TILES = `${IMAGERY_HOST}/wmts/1.0.0/${IMAGERY_LAYER}/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg`;
/** 10 m pixels are sharp to about z14; one more level, then MapLibre stretches the z15 tile
 *  instead of asking EOX for upsampled tiles (keeps our traffic "reasonable"). */
export const IMAGERY_MAXZOOM = 15;
export const IMAGERY_TILE_SIZE = 256;

/** One tile's address, for engines that draw tiles themselves (the 3D views). */
export function imageryTileUrl(z: number, x: number, y: number): string {
  return IMAGERY_TILES.replace('{z}', String(z)).replace('{y}', String(y)).replace('{x}', String(x));
}

/** A MapLibre raster source for the imagery, credit included. */
export function imageryRasterSource(): { type: 'raster'; tiles: string[]; tileSize: number; maxzoom: number; attribution: string } {
  return { type: 'raster', tiles: [IMAGERY_TILES], tileSize: IMAGERY_TILE_SIZE, maxzoom: IMAGERY_MAXZOOM, attribution: IMAGERY_ATTRIBUTION };
}

export { IMAGERY_ATTRIBUTION, IMAGERY_CREDIT };
