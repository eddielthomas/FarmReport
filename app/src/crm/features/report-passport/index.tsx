// The field passport: one field's history in one document, sealed with a fingerprint.
// See docs/features/report-passport.md.
import type { FeatureUi } from '../registry';
import MakePassport from './MakePassport';
import { PassportReport } from './PassportReport';

const ui: FeatureUi = {
  name: 'report-passport',
  reports: [{
    kind: 'passport', scope: 'farm', capability: 'report.passport', reading: true,
    label: 'Field passport',
    about: "One field's history in one document: land, greenness season by season, alerts, actions and green cover, oldest first, with what we do not hold said plainly.",
    Report: PassportReport, Make: MakePassport,
  }],
};
export default ui;
