// Orchard and vineyard tools: one panel on a farm's crop tab. docs/features/orchard.md
import { Trees } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { OrchardPanel } from './OrchardPanel';

const ui: FeatureUi = {
  name: 'orchard',
  farmPanels: [{ id: 'orchard', tab: 'crop', order: 100, title: 'Orchard and vineyard blocks', icon: Trees, capability: 'orchard', reading: true, wide: true, Panel: OrchardPanel }],
};
export default ui;
