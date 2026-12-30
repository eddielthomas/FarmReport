// report-command: the morning view of the whole account, what needs action first.
// The server reads and orders everything (api/v1/farm/features/report-command); these
// screens show it. Notes: docs/features/report-command.md
import { Sunrise } from 'lucide-react';
import type { FeatureUi } from '../registry';
import { CommandPanel } from './CommandPanel';
import { CommandReport } from './CommandReport';

const ui: FeatureUi = {
  name: 'report-command',
  homePanels: [
    { id: 'report-command', order: 5, title: 'This morning', icon: Sunrise, capability: 'report.command', reading: true, Panel: CommandPanel },
  ],
  reports: [{
    kind: 'command', label: 'Operations command center', scope: 'account', capability: 'report.command',
    about: 'The morning view of your whole account: new crop and weather alerts, weather warnings, crop alerts still open, farms with no recent reading or no fields, and failed scans. Scheduled daily, it comes at about the time of day the schedule was set up. It shows how things stand when it is made, whatever period you pick.',
    Report: CommandReport,
  }],
};
export default ui;
