// The soil and land profile of land a customer does not run: a report kind of its own,
// made from an outline instead of a farm. See docs/features/report-land.md.
import * as React from 'react';
import type { FeatureUi } from '../registry';
import { LandReport } from './LandReport';

// The form brings the map with it, so it is fetched only when someone opens it. People
// who only read a report, or follow a shared link, never load it.
const Form = React.lazy(() => import('./MakeLandReport'));

function Make(props: { farmId?: string; onMade: (reportId: string) => void }) {
  return (
    <React.Suspense fallback={<p className="text-[13px] text-[var(--fg-muted)]">Loading the map…</p>}>
      <Form {...props} />
    </React.Suspense>
  );
}

const ui: FeatureUi = {
  name: 'report-land',
  reports: [{
    kind: 'land', scope: 'account', capability: 'report.land', reading: true,
    label: 'Soil and land profile of another farm',
    about: 'Soil, slope, drainage and crop history for land you do not run. Name it, draw or paste its outline, and keep or share the report.',
    Report: LandReport, Make,
  }],
};
export default ui;
