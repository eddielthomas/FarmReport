// /operations.html?view=reports(&farm=<id>): every report the person can see, filtered by
// farm and kind, the reports about the whole account, and every schedule in the account.
// Reports about one farm are made on that farm's page.
import { ChevronRight } from 'lucide-react';
import { FeatureGate } from '@crm/components/farm/FeatureGate';
import { ReportPanel } from '@crm/components/farm/ReportPanel';
import { AllSchedules, ReportLibrary } from '@crm/components/farm/ReportLibrary';

const card = 'mt-6 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5';

export function ReportsPage() {
  const farm = new URLSearchParams(window.location.search).get('farm');
  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[960px] px-5 py-6 sm:px-8">
        <nav className="flex items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--fg)]">Farms</a><ChevronRight className="size-3" aria-hidden /><span>Reports</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Reports</h1>
        <p className="mt-1 text-[13px] text-[var(--fg-muted)]">To make a report about one farm, open that farm and choose Reports.</p>
        <FeatureGate feature="reports" reading>
          <div className={`${card} space-y-6`}>
            <ReportPanel history={false} />
            <ReportLibrary farm={farm} />
          </div>
          <div className={card}><AllSchedules /></div>
        </FeatureGate>
      </div>
    </div>
  );
}
