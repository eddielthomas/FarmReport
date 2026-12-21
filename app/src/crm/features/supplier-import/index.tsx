// Supplier import: add many suppliers and farms from one CSV or GeoJSON file.
// Server: api/v1/farm/features/supplier-import/. Notes: docs/features/supplier-import.md.
import { Upload } from 'lucide-react';
import type { FeatureUi } from '../registry';
import ImportPage from './ImportPage';

const ui: FeatureUi = {
  name: 'supplier-import',
  // Owners and managers (who may add farms), where the buyer portfolio is available.
  // Not shown while paused: an import only adds. Not for people limited to one supplier:
  // the server refuses them (whole_account_only).
  views: [{
    view: 'supplier-import', capability: 'buyer-portfolio', roles: ['farm:onboard'], wholeAccount: true, View: ImportPage,
    nav: { label: 'Add from a file', icon: Upload, order: 300 },
  }],
};
export default ui;
