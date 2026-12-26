// A plan's price in words. The same shapes as platform.plan_version.price.
const usd = (n: number) => `$${n.toLocaleString('en-US')}`;
type Band = { up_to: number; yearly: number };

export function planPrice(p: Record<string, unknown>): { main: string; detail: string } {
  const n = (k: string) => Number(p[k]);
  if ('free_days' in p) return { main: `Free for ${n('free_days')} days`, detail: p.card_required ? 'Card checked, never charged' : '' };
  if ('monthly' in p) return { main: `${usd(n('monthly'))} a month`, detail: `or ${usd(n('yearly'))} a year` };
  if ('yearly_by_acres' in p) {
    const b = p.yearly_by_acres as Band[];
    return { main: `From ${usd(b[0].yearly)} a year`, detail: b.map((x) => `${usd(x.yearly)} up to ${x.up_to.toLocaleString('en-US')} acres`).join(', ') };
  }
  if ('yearly_per_acre' in p) return { main: `${usd(n('yearly_per_acre'))} an acre a year`, detail: `${usd(n('yearly_minimum'))} minimum` };
  if ('yearly_per_supplier_farm' in p) {
    return { main: `${usd(n('yearly_per_supplier_farm'))} a supplier farm a year`,
      detail: `${usd(n('yearly_per_farm_after'))} for each farm past ${n('first_farms')}, ${usd(n('yearly_minimum'))} minimum` };
  }
  return { main: 'Price not set', detail: '' };
}
