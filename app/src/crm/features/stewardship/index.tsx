// Stewardship: evidence of green cover between one cash crop and the next.
// A panel on a farm's Crop tab, and the report that carries the same evidence.
// The server side, and what the evidence can and cannot show: api/v1/farm/features/stewardship.
import { Sprout } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { GreenCoverPanel } from './GreenCoverPanel';
import { GreenCoverReport, MakeGreenCoverReport } from './GreenCoverReport';

const ui: FeatureUi = {
  name: 'stewardship',
  farmPanels: [{
    id: 'stewardship', tab: 'crop', order: 420, title: 'Green cover between crops', icon: Sprout,
    capability: 'stewardship', reading: true, Panel: GreenCoverPanel,
  }],
  reports: [{
    kind: 'verification', label: 'Green cover evidence', scope: 'farm', capability: 'report.verification',
    about: 'What satellites saw on every zone between one cash crop and the next, for one season. Evidence you can share, not a certificate.',
    Report: GreenCoverReport, Make: MakeGreenCoverReport,
  }],
};
export default ui;
