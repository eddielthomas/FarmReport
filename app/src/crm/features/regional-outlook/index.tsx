// regional-outlook: drought and the month ahead across each sourcing region, for buyers.
// The server gathers and adds it up (api/v1/farm/features/regional-outlook); this shows it
// on the start page. Notes: docs/features/regional-outlook.md
import { CloudSun } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { OutlookPanel } from './OutlookPanel';

const ui: FeatureUi = {
  name: 'regional-outlook',
  homePanels: [
    { id: 'regional-outlook', order: 40, title: 'Regional outlook', icon: CloudSun, capability: 'scan.regional', reading: true, Panel: OutlookPanel },
  ],
};
export default ui;
