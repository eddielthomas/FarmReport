// Regional trends (RF2): a farm's own yes to being added, and an organization's page of
// trends for its areas. Both are hidden when the capability is off.
// Server: api/v1/farm/features/regional-intel. Notes: docs/features/regional-intel.md.
import { MapPinned, Users } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { SharePanel } from './SharePanel';
import TrendsPage, { AreaLink } from './TrendsPage';

const ui: FeatureUi = {
  name: 'regional-intel',
  farmPanels: [{
    id: 'regional-intel', tab: 'overview', order: 910, title: 'Regional trends', icon: Users,
    capability: 'regional-intel', reading: true, wide: true, Panel: SharePanel,
  }],
  // For an account staff gave areas to. Not for people limited to one supplier (the server
  // refuses them: whole_account_only). The link shows only when the account has an area.
  views: [{
    view: 'regional-intel', capability: 'regional-intel', reading: true, wholeAccount: true, View: TrendsPage,
    nav: { label: 'Regional trends', icon: MapPinned, order: 300, When: AreaLink },
  }],
};
export default ui;
