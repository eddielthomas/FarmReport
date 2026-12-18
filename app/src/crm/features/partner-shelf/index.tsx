// Partner shelf: offers from other companies, shown to the farms they fit.
// Server: api/v1/farm/features/partner-shelf/. Notes: docs/features/partner-shelf.md.
import { Store } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { ShelfPanel } from './ShelfPanel';
import { StaffPage } from './StaffPage';

const ui: FeatureUi = {
  name: 'partner-shelf',
  // No `reading`: while the shelf is paused, customers are shown no offers.
  homePanels: [{ id: 'partner-shelf', order: 900, title: 'Offers that fit your farm', icon: Store, capability: 'partner-shelf', Panel: ShelfPanel }],
  // Staff keep the list here, also before the shelf is switched on.
  views: [{ view: 'partner-shelf', roles: ['platform:admin'], View: StaffPage, nav: { label: 'Partner shelf', icon: Store, order: 900 } }],
};
export default ui;
