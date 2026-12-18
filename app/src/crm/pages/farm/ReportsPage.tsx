// /operations.html?view=reports: every report in the account, and the ones about the
// whole account. Reports about one farm are made on that farm's page.
import { ChevronRight } from 'lucide-react';
import { FeatureGate } from '@crm/components/farm/FeatureGate';
import { ReportPanel } from '@crm/components/farm/ReportPanel';

export function ReportsPage() {
  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[960px] px-5 py-6 sm:px-8">
        <nav className="flex items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--fg)]">Farms</a><ChevronRight className="size-3" aria-hidden /><span>Reports</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Reports</h1>
        <p className="mt-1 text-[13px] text-[var(--fg-muted)]">To make a report about one farm, open that farm and choose Reports.</p>
        <div className="mt-6 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5">
          <FeatureGate feature="reports" reading><ReportPanel /></FeatureGate>
        </div>
      </div>
    </div>
  );
}
