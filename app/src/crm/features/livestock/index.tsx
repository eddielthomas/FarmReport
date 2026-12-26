// Pasture and livestock tools: heat stress on a farm's weather tab, pasture greenness on
// its crop tab. docs/features/livestock.md
import { Sprout, ThermometerSun } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { HeatPanel } from './HeatPanel';
import { PasturePanel } from './PasturePanel';

const ui: FeatureUi = {
  name: 'livestock',
  farmPanels: [
    { id: 'livestock-heat', tab: 'weather', order: 120, title: 'Heat stress for animals', icon: ThermometerSun, capability: 'livestock', reading: true, wide: true, Panel: HeatPanel },
    { id: 'livestock-pasture', tab: 'crop', order: 120, title: 'Pasture', icon: Sprout, capability: 'livestock', reading: true, Panel: PasturePanel },
  ],
};
export default ui;
