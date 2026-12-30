// What GET /farm/farms/:farmId/action-cards returns (api/v1/farm/features/action-cards/rules.mjs).

export interface Done { by: string | null; at: string }
export interface Step { key: string; text: string; done: Done | null }
export interface Note { id: string; text: string; by: string | null; at: string }
export interface Source { publisher: string; title: string; url: string }
export interface Stake {
  usd: number; acres: number; usd_per_acre: number;
  /** Whose figure it is: this zone's own, or the farm's. */
  from: 'zone' | 'farm';
  entered_at: string | null; entered_by: string | null;
}
export interface Card {
  alert_id: string; zone_id: string | null; list: string; about: string;
  steps: Step[]; notes: Note[]; sources: Source[];
  stake: Stake | null;
  /** Why no amount is shown. 'zone_gone': the alert was about a zone that has since been removed. */
  no_stake: 'whole_farm' | 'zone_gone' | 'no_figure' | 'no_acres' | null;
  figures: { zone: number | null; farm: number | null };
}

/** The whole answer. `more`: there are more open alerts than cards, and the oldest have none. */
export interface Cards { cards: Card[]; more: boolean }

/** One change to a card, and the words that confirm it. */
export interface Job { run: () => Promise<unknown>; said: string }

/** "Dec 18", with the year when it is not this year: "Dec 18, 2025". */
export const day = (iso: string) => {
  const d = new Date(iso);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', thisYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
};
/** "1 acre", "31.5 acres". */
export const acresText = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'acre' : 'acres'}`;
/** Someone whose name we no longer have is said to be so, not left blank. */
export const person = (name: string | null) => name ?? 'someone no longer in this account';
export const dollars = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
