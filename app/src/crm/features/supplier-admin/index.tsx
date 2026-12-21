// Suppliers and sourcing regions: add, rename, and delete when nothing uses them.
// Server: api/v1/farm/features/supplier-admin/. Notes: docs/features/supplier-admin.md.
import { Building2 } from 'lucide-react';
import type { FeatureUi } from '../registry';
import SupplierAdminPage from './SupplierAdminPage';

const ui: FeatureUi = {
  name: 'supplier-admin',
  // Owners and managers (who may set up farms), where the buyer portfolio is available.
  // Shown while paused too, so the list stays readable; the page hides its buttons then.
  // Not for people limited to one supplier: the server refuses them (whole_account_only).
  views: [{
    view: 'supplier-admin', capability: 'buyer-portfolio', reading: true, roles: ['farm:onboard'], wholeAccount: true, View: SupplierAdminPage,
    nav: { label: 'Suppliers and regions', icon: Building2, order: 290 },
  }],
};
export default ui;
