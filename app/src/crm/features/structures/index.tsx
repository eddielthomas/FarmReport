// structures: the buildings and ponds public US maps already show inside a farm, on the land tab.
// The server reads the maps (api/v1/farm/features/structures). Notes: docs/features/structures.md
import { Warehouse } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { StructuresPanel } from './StructuresPanel';

const ui: FeatureUi = {
  name: 'structures',
  farmPanels: [
    { id: 'structures', tab: 'land', order: 60, title: 'Buildings and ponds', icon: Warehouse, capability: 'scan.structures', reading: true, Panel: StructuresPanel },
  ],
};
export default ui;
