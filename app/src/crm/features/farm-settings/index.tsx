// Farm details: rename a farm, change its crops and its supplier.
// docs/features/farm-settings.md
import { Settings2 } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { DetailsPanel } from './DetailsPanel';

const ui: FeatureUi = {
  name: 'farm-settings',
  farmPanels: [
    { id: 'farm-settings', tab: 'overview', order: 90, title: 'Farm details', icon: Settings2, capability: 'farm-setup', reading: true, Panel: DetailsPanel },
  ],
};
export default ui;
