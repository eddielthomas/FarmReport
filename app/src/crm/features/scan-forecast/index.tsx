// scan-forecast: forecasts on the farm page, contracted volumes, the yield estimate and the
// contract-risk report. All switched off until the AlphaGeo gateway serves forecasts and
// the owner switches them on. Server: api/v1/farm/features/scan-forecast/.
// Notes and the draft data contract: docs/features/scan-forecast.md.
import { FileSignature, TrendingUp } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { ForecastPanel } from './ForecastPanel';
import ContractsPage from './ContractsPage';
import { YieldReport } from './YieldReport';
import { ContractReport, MakeContractReport } from './ContractReport';

const ui: FeatureUi = {
  name: 'scan-forecast',
  farmPanels: [{ id: 'scan-forecast', tab: 'crop', order: 115, title: 'Forecasts: where each field is heading', icon: TrendingUp, capability: 'scan.forecast', reading: true, wide: true, Panel: ForecastPanel }],
  // The buyer's own terms: not for people limited to one supplier (the server refuses them too).
  views: [{
    view: 'supply-contracts', capability: 'report.contract', reading: true, wholeAccount: true, View: ContractsPage,
    nav: { label: 'Contracted volumes', icon: FileSignature, order: 295 },
  }],
  reports: [
    {
      kind: 'yield', scope: 'farm', capability: 'report.yield', reading: true, label: 'Yield estimate',
      about: 'A likely range for each field\'s harvest, and for the farm when every field has one, with when the forecast was made and what it rests on. A forecast, never a single number.',
      Report: YieldReport,
    },
    {
      kind: 'contract', scope: 'account', capability: 'report.contract', reading: true, label: 'Contract and quota risk',
      about: 'For each supplier, the volume you contracted against the forecast range for its farms: likely to deliver, at risk, or not enough data.',
      Report: ContractReport, Make: MakeContractReport,
    },
  ],
};
export default ui;
