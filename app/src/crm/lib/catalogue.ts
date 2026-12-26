// The server's catalogue of features, scans and reports, with this customer's status
// for each. Screens ask here; nothing about plans or releases is decided in the browser.
import { useQuery } from '@tanstack/react-query';
import { apiGet } from './api';
import { useAuthStore } from './auth-store';

// read_only: the account may look but not use (its trial ended, or its plan lapsed).
export type Status = 'available' | 'coming_soon' | 'paused' | 'upgrade' | 'unavailable' | 'read_only';
export interface Item {
  id: string; kind: 'feature' | 'scan' | 'report'; name: string; summary: string; limits: string;
  credits: number | null; unit: string | null; included: boolean;
  status: Status; testing: boolean; interested: boolean; from_plan: string | null;
}

export const CATALOGUE_KEY = ['catalogue'];

export function useCatalogue() {
  const signedIn = useAuthStore((s) => !!s.user);
  return useQuery({ queryKey: CATALOGUE_KEY, queryFn: () => apiGet<Item[]>('/farm/catalogue'), enabled: signedIn, staleTime: 60_000 });
}

// `item` is undefined until the list arrives. Until then, and on any doubt, not usable.
// `failed`: the list could not be loaded, so "not usable" may be wrong; say so rather than
// telling the customer the feature is not theirs.
export function useCapability(id: string): { item: Item | undefined; usable: boolean; loading: boolean; readable: boolean; failed: boolean } {
  const q = useCatalogue();
  const item = q.data?.find((c) => c.id === id);
  return { item, usable: item?.status === 'available', readable: item?.status === 'available' || item?.status === 'paused' || item?.status === 'read_only', loading: q.isLoading, failed: q.isError };
}

export const UNIT_LABEL: Record<string, string> = {
  per_50_acres_pass: 'per 50 acres, each clear pass', each: 'each', acre_month: 'per acre a month', acre: 'per acre',
};
export function creditPrice(i: Pick<Item, 'credits' | 'unit' | 'included'>): string | null {
  if (i.included) return 'Included in your plan';
  if (i.credits === null) return null;
  if (i.credits === 0) return 'Free';
  return `${i.credits.toLocaleString()} credit${i.credits === 1 ? '' : 's'}${i.unit && i.unit !== 'each' ? ` ${UNIT_LABEL[i.unit]}` : ''}`;
}
