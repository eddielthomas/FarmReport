// The order open alerts are shown in, most urgent first: serious ones first, then newest.
// Pure, so it can be tested on its own. Used by the alert list and the action cards, so
// both show the same alerts at the top.
//
// "Seen" (ack) does not move an alert down: marking one as seen would otherwise make it
// jump away from under the button just pressed. Closed alerts are a separate list.
import { byNeed } from './zone-limit.ts';

export interface Urgent { severity: string; created_at: string; title: string }

const time = (iso: string) => { const t = Date.parse(iso); return Number.isNaN(t) ? NaN : -t; };

export function byUrgency<T extends Urgent>(alerts: readonly T[]): T[] {
  return byNeed(alerts, (a) => [a.severity === 'high' ? 0 : 1, time(a.created_at)], (a) => a.title);
}

/** Closed alerts: newest first. */
export function byNewest<T extends Urgent>(alerts: readonly T[]): T[] {
  return byNeed(alerts, (a) => [time(a.created_at)], (a) => a.title);
}

/** How the cut-short line says these lists are ordered. */
export const URGENT_ORDER = 'most urgent first';
export const NEWEST_ORDER = 'newest first';
