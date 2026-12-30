// Farm details: rename a farm, change its crops and its supplier, archive it; and, for
// owners, the archived farms with Restore.
// docs/features/farm-settings.md
import { Archive, Settings2 } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { DetailsPanel } from './DetailsPanel';
import { ArchivedFarms } from './ArchiveFarm';

// For managers and owners only: the server refuses viewers (needs 'setup'), so they are not
// shown a panel they cannot use.
const ui: FeatureUi = {
  name: 'farm-settings',
  farmPanels: [
    { id: 'farm-settings', tab: 'overview', order: 90, title: 'Farm details', icon: Settings2, capability: 'farm-setup', reading: true, roles: ['farm:onboard'], Panel: DetailsPanel },
  ],
  // Archived farms are the whole account's; restoring is an owner's (the server: 403 otherwise).
  homePanels: [
    { id: 'archived-farms', order: 900, title: 'Archived farms', icon: Archive, capability: 'farm-setup', reading: true, roles: ['account:owner'], wholeAccount: true, Panel: ArchivedFarms },
  ],
};
export default ui;
