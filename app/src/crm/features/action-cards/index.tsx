// Action cards: what to check about each open alert, who checked it, and what is at stake.
// Server: api/v1/farm/features/action-cards. Notes: docs/features/action-cards.md.
import { ListChecks } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { ActionCards } from './ActionCards';

const ui: FeatureUi = {
  name: 'action-cards',
  farmPanels: [{
    // A low order, so the cards sit right under the platform's alert list.
    id: 'action-cards', tab: 'overview', order: 10, title: 'Action cards', icon: ListChecks,
    capability: 'action-cards', reading: true, wide: true, Panel: ActionCards,
  }],
};
export default ui;
