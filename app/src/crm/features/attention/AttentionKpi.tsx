// The card on the portfolio page: how many farms are at each level today. These are
// counts of farms, from the same answer as the panel below it. Not a score.
import { Eye } from 'lucide-react';
import { KpiCard } from '@crm/components/ui/kpi-card';
import { Guard } from '../registry';
import { WORDS, useAttention } from './shared';

function Card() {
  const q = useAttention();
  const c = q.data?.counts;
  return (
    <KpiCard
      icon={<Eye className="size-4" />} label="Farms Needing Attention" tint="yellow"
      // Until the answer is here there is no number to show, and none is made up.
      value={c ? c.needs_attention.toLocaleString() : '—'}
      primary={c ? { label: WORDS.watch, value: c.watch.toLocaleString() } : undefined}
      secondary={c ? { label: WORDS.no_recent_reading, value: c.no_recent_reading.toLocaleString() } : undefined}
      footnote={q.isLoading ? 'Loading…'
        : !c ? <span role="alert" className="text-[var(--risk-high)]">Couldn't load this. Reload the page to try again.</span>
        : `${c.steady.toLocaleString()} steady. From open alerts, weather warnings and satellite readings.`}
    />
  );
}

export const AttentionKpi = () => <Guard><Card /></Guard>;
