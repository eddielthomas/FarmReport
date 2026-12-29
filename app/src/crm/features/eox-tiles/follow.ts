// Ask the server once whether this person's maps load EOX tiles through our cache, and point
// basemap.ts at it if so. Kept free of React and of the API client so a test can run it in Node.
// Server: api/v1/farm/features/eox-tiles/. Notes: docs/core/eox-tile-cache.md.
import { setImageryCache } from '../../components/farm/basemap.ts';

export const STATUS_PATH = '/api/v1/farm/tiles/eox/status';

export interface Who {
  /** A development sign-in (a token the page holds). MapLibre's tile requests and <img> loads
   *  cannot carry it, so tiles from our route would be refused: those pages stay on EOX. */
  bearer: boolean;
}

type Fetch = (url: string, init: { credentials: 'same-origin'; headers: Record<string, string> }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** → true when the maps now use our cache. Any doubt or failure: false, and EOX directly. */
export async function followTileCache(who: Who, origin: string, get: Fetch): Promise<boolean> {
  if (who.bearer) { setImageryCache(null); return false; }
  // Not signed in (or the session ended): the server answers 401, and EOX is used.
  try {
    // No X-Tenant-Id: the answer is for the account the tile requests themselves resolve to
    // (the signed-in person's own), since they cannot send that header either.
    const r = await get(STATUS_PATH, { credentials: 'same-origin', headers: { 'x-report-farm': '1' } });
    if (!r.ok) { setImageryCache(null); return false; }
    const body = (await r.json()) as { data?: { on?: unknown; tiles?: unknown } } | null;
    const d = body?.data;
    if (d?.on !== true || typeof d.tiles !== 'string' || !d.tiles.startsWith('/')) { setImageryCache(null); return false; }
    return setImageryCache(origin + d.tiles);
  } catch {
    setImageryCache(null);
    return false;
  }
}
