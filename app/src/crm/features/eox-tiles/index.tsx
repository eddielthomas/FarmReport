// EOX tile cache: no screens. When the page loads, ask once whether maps should load the EOX
// satellite tiles from our own cache (switch 'eox-tile-cache', off by default) and point
// basemap.ts there; otherwise maps keep loading them straight from EOX. The credit is the same.
// Server: api/v1/farm/features/eox-tiles/. Notes: docs/core/eox-tile-cache.md.
import { useAuthStore } from '@crm/lib/auth-store';
import type { FeatureUi } from '../registry';
import { followTileCache } from './follow';

// A module runs once per page, so this asks once per page.
if (typeof window !== 'undefined') {
  void followTileCache({ bearer: !!useAuthStore.getState().token }, window.location.origin, (url, init) => window.fetch(url, init));
}

const ui: FeatureUi = { name: 'eox-tiles' };
export default ui;
