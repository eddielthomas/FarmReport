// water-map: where water is likely to collect in each field, from free US public maps,
// and the drainage report made from it. The server module is api/v1/farm/features/water-map/.
// See docs/features/water-map.md.
import { Waves } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { WaterPanel } from './WaterPanel';
import { DrainageReport } from './DrainageReport';

const ui: FeatureUi = {
  name: 'water-map',
  farmPanels: [{ id: 'water-map', tab: 'water', order: 50, title: 'Where water is likely to collect', icon: Waves, capability: 'water-map', reading: true, wide: true, Panel: WaterPanel }],
  reports: [{
    kind: 'drainage', scope: 'farm', capability: 'report.drainage', reading: true,
    label: 'Water and drainage',
    about: 'Where water is likely to collect in each field, from public flood, soil and stream maps, with slope and the rain forecast for the coming week.',
    Report: DrainageReport,
  }],
};
export default ui;
