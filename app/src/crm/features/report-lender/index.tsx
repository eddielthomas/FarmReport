// The lender field report: evidence about one field for a lender, sealed with a
// fingerprint so a copy can be checked. See docs/features/report-lender.md.
import type { FeatureUi } from '../registry';
import { LenderReport } from './LenderReport';
import { MakeLenderReport } from './MakeLenderReport';

const ui: FeatureUi = {
  name: 'report-lender',
  reports: [{
    kind: 'lender', scope: 'farm', capability: 'report.lender', reading: true,
    label: 'Lender field report',
    about: 'Evidence about one field for a lender: where it is, its soil, slope and crop history, this year\'s greenness against earlier years, and its alerts. Not a valuation, a yield estimate or an inspection.',
    Report: LenderReport, Make: MakeLenderReport,
  }],
};
export default ui;
