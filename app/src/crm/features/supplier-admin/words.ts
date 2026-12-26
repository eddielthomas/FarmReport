// What the supplier and region page says. Kept apart so the wording is easy to change.
import { ApiError } from '@crm/lib/api';

// people, removed_people and schedules come only to owners and managers.
export interface Supplier { id: string; name: string; region_id: string | null; region_name: string | null; farms: number; people?: number; removed_people?: number; schedules?: number }
type Use = Pick<Supplier, 'farms' | 'people' | 'removed_people' | 'schedules'>;
export interface Region { id: string; name: string; suppliers: number }
export interface Listing { suppliers: Supplier[]; regions: Region[]; cut: { suppliers: boolean; regions: boolean } }

export const n = (x: number) => x.toLocaleString('en-US');
export const plural = (x: number, one: string, many: string) => `${n(x)} ${x === 1 ? one : many}`;

function list(parts: string[]) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** What uses a supplier, in words, or null when nothing does. */
export function supplierUse(s: Use): string | null {
  const parts = [
    s.farms ? plural(s.farms, 'farm', 'farms') : '',
    s.people ? plural(s.people, 'person who sees only this supplier', 'people who see only this supplier') : '',
    s.removed_people ? plural(s.removed_people, 'person removed from your team who was limited to it', 'people removed from your team who were limited to it') : '',
    s.schedules ? plural(s.schedules, 'report schedule', 'report schedules') : '',
  ].filter(Boolean);
  return parts.length ? list(parts) : null;
}

/** Why a supplier cannot be deleted, and what to do about it. */
export function supplierKeep(s: Use): string | null {
  const use = supplierUse(s);
  if (!use) return null;
  const steps = [
    s.farms ? 'move its farms to another supplier on each farm\'s page' : '',
    s.people ? 'change what those people see on the Team page' : '',
    s.schedules ? 'stop its report schedules on the Reports page' : '',
  ].filter(Boolean);
  const total = s.farms + (s.people ?? 0) + (s.removed_people ?? 0) + (s.schedules ?? 0);
  const first = steps.length ? ` To delete it, first ${list(steps)}.` : '';
  // Removed people keep their limit so they can never come back seeing every supplier.
  // No page can clear it yet; support can.
  const removed = s.removed_people ? ' The limit of people removed from your team can\'t be cleared on any page yet. Contact Report.Farm support if you need this supplier deleted.' : '';
  return `It can't be deleted while ${use} ${total === 1 ? 'uses' : 'use'} it.${first}${removed}`;
}

export function regionKeep(r: Pick<Region, 'suppliers'>): string | null {
  if (!r.suppliers) return null;
  return `It can't be deleted while ${plural(r.suppliers, 'supplier belongs', 'suppliers belong')} to it. To delete it, first give ${r.suppliers === 1 ? 'that supplier' : 'those suppliers'} another region, or none.`;
}

const ERRORS: Record<string, string> = {
  name_taken: 'That name is already used. Choose another one.',
  name_required: 'Type a name first.',
  name_too_long: 'A name can be up to 200 characters.',
  name_invalid: 'A name can\'t start with =, +, - or @, because spreadsheets would read it as a formula.',
  unknown_region: 'That region is no longer there. Reload the page and choose again.',
  region_invalid: 'That region is no longer there. Reload the page and choose again.',
  busy_try_again: 'Another change to your suppliers is being saved right now. Try again in a moment.',
  supplier_in_use: 'This supplier is now in use, so it was not deleted. The list has been updated to show what uses it.',
  region_in_use: 'Suppliers now belong to this region, so it was not deleted. The list has been updated to show them.',
  whole_account_only: 'Only people who see every supplier can change suppliers and regions.',
  feature_not_available: 'Changes to suppliers are switched off right now. Try again later.',
  feature_not_in_plan: 'Your plan does not include the supplier portfolio.',
  not_found: 'It is no longer there. The list has been updated.',
};

export function errorText(e: unknown): string {
  const code = e instanceof ApiError ? e.message : '';
  if (Object.hasOwn(ERRORS, code)) return ERRORS[code];
  if (e instanceof ApiError && e.status === 403) return 'You can\'t change suppliers. Ask an owner or manager of your account.';
  return 'That didn\'t work. Check your connection and try again.';
}
