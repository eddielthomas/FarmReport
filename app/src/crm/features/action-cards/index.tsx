// Action cards: what to check about each open alert, who checked it, and what is at stake.
// Field visits (RF2) are part of action cards too: plan a visit, record what was found.
// Server: api/v1/farm/features/action-cards. Notes: docs/features/action-cards.md.
import { ListChecks, MapPinned } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { ActionCards } from './ActionCards';
import { VisitsPanel } from './Visits';

const ui: FeatureUi = {
  name: 'action-cards',
  farmPanels: [
    {
      // A low order, so the cards sit right under the platform's alert list.
      id: 'action-cards', tab: 'overview', order: 10, title: 'Action cards', icon: ListChecks,
      capability: 'action-cards', reading: true, wide: true, Panel: ActionCards,
    },
    {
      // Behind FARM_RF2 on the server: while it is off the panel says visits are not available here.
      id: 'field-visits', tab: 'overview', order: 11, title: 'Field visits', icon: MapPinned,
      capability: 'action-cards', reading: true, wide: true, Panel: VisitsPanel,
    },
  ],
};
export default ui;
