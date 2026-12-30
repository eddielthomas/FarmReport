// /operations.html?view=command. The morning view is not built; the catalogue says when it is.
import { FeatureGate } from '@crm/components/farm/FeatureGate';

export function OperationsCommandCenter() {
  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[640px] px-5 py-16">
        <FeatureGate feature="report.command">
          <p className="text-center text-[13px] text-[var(--fg-muted)]">Nothing to show yet.</p>
        </FeatureGate>
      </div>
    </div>
  );
}
