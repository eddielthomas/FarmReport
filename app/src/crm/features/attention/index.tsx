// attention: which farms, suppliers and sourcing regions need a look first.
// The server works the levels out (api/v1/farm/features/attention); these screens show
// them. Notes: docs/features/attention.md
import { Building2, Eye } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { AttentionPanel } from './AttentionPanel';
import { GroupsPanel } from './GroupsPanel';
import { AttentionReport } from './AttentionReport';

const ui: FeatureUi = {
  name: 'attention',
  homePanels: [
    { id: 'attention', order: 10, title: 'What needs attention', icon: Eye, capability: 'buyer-portfolio', reading: true, Panel: AttentionPanel },
    { id: 'attention-groups', order: 11, title: 'Suppliers and regions', icon: Building2, capability: 'buyer-portfolio', reading: true, Panel: GroupsPanel },
  ],
  reports: [{
    kind: 'attention', label: 'Fields requiring attention', scope: 'account', capability: 'report.attention',
    about: 'Every field in your account, the ones to look at first at the top, each with the reasons. It shows how things stand on the day it is made, whatever period you pick.',
    Report: AttentionReport,
  }],
};
export default ui;
