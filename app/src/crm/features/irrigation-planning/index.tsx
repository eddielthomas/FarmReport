// irrigation-planning: an estimate of the water each zone's crop will use this week.
// The server module is api/v1/farm/features/irrigation-planning/.
import { Droplets } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { IrrigationPanel } from './IrrigationPanel';

const ui: FeatureUi = {
  name: 'irrigation-planning',
  farmPanels: [{ id: 'irrigation-planning', tab: 'water', order: 100, title: 'Irrigation planning', icon: Droplets, capability: 'irrigation-planning', reading: true, wide: true, Panel: IrrigationPanel }],
};
export default ui;
