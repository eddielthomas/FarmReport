// The zones a customer has marked as pasture, each with the trend of its checked
// greenness readings. Greenness only: no forage amounts and no grazing days.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPut } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import { Season, type Reading } from '@crm/components/farm/CropHealthPanel';
import { CopernicusCredit } from '@crm/components/farm/Credits';

interface Trend { value: number | null; direction: 'up' | 'down' | 'steady' | null; unconfirmed: boolean; text: string }
interface Zone { zone_id: string; name: string; acres: number | null; pasture: boolean; trend: Trend | null; readings: Reading[] }
interface Pasture { greenness: 'ok' | 'unavailable'; zones: Zone[] }

const WORD = { up: 'Greener', down: 'Less green', steady: 'Little changed' };
const NOTE: Record<Reading['status'], string> = { ok: '', unconfirmed: 'sharp drop, waiting for a second pass', rejected: 'ignored, likely haze' };
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const acres = (z: Zone) => (z.acres === null ? '' : `, ${z.acres.toLocaleString()} acres`);

export function PasturePanel({ farmId }: { farmId: string }) {
  const qc = useQueryClient();
  const key = ['farm', 'livestock', 'pasture', farmId];
  const { item, loading } = useCapability('livestock');
  // Decided only once the catalogue has arrived: loading is not the same as paused.
  const usable = item?.status === 'available';
  const paused = !loading && item?.status === 'paused';
  const manager = useHasRole('farm:onboard');
  const canEdit = manager && usable;
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Pasture>(`/farm/farms/${farmId}/livestock/pasture`) });
  const [picked, setPicked] = React.useState<string[] | null>(null);    // null: not choosing
  const [done, setDone] = React.useState<string | null>(null);
  const save = useMutation({
    mutationFn: (zone_ids: string[]) => apiPut(`/farm/farms/${farmId}/livestock/pastures`, { zone_ids }),
    onSuccess: async (_data, ids) => {
      await qc.invalidateQueries({ queryKey: key });
      setPicked(null);
      setDone(ids.length ? `Saved. ${ids.length} ${ids.length === 1 ? 'zone is' : 'zones are'} marked as pasture.` : 'Saved. No zone is marked as pasture.');
    },
  });

  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="py-6 text-center text-[13px] text-[var(--risk-high)]">Couldn't load this. Reload the page to try again.</p>;
  const { zones, greenness } = q.data;
  if (!zones.length) return <EmptyNote>Draw a zone on the Overview tab first. Pasture is shown zone by zone.</EmptyNote>;
  const pastures = zones.filter((z) => z.pasture);

  return (
    <div className="space-y-4">
      {picked === null && pastures.length === 0 && (
        <EmptyNote>{canEdit ? 'No zone is marked as pasture yet. Choose the zones your animals graze to follow their greenness here.'
          : manager && paused ? 'No zone is marked as pasture yet. You can mark them once pasture tools are back on.'
          : manager ? 'No zone is marked as pasture yet.'
          : 'No zone is marked as pasture yet. A manager or owner can mark them here.'}</EmptyNote>
      )}

      {picked === null && pastures.map((z) => (
        <section key={z.zone_id} aria-label={`Pasture ${z.name}`} className="rounded-[var(--radius-lg)] border border-[var(--border)] p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h3 className="min-w-0 truncate text-[13px] font-semibold">{z.name}<span className="font-normal tabular-nums text-[var(--fg-muted)]">{acres(z)}</span></h3>
            {z.trend && <span className="text-[13px] font-semibold">{z.trend.direction ? WORD[z.trend.direction] : z.trend.value === null ? 'No reading yet' : 'No trend yet'}</span>}
          </div>
          {z.trend && <p className="mt-1 max-w-[75ch] text-[13px] tabular-nums text-[var(--fg-muted)]">{z.trend.text}</p>}
          {z.readings.length > 1 && <Season readings={z.readings} name={z.name} />}
          {z.readings.length > 0 && (
            <details className="mt-1 text-[12px] text-[var(--fg-muted)]">
              <summary className="cursor-pointer">All {z.readings.length} readings from the last year</summary>
              <div className="mt-1.5 max-h-48 overflow-y-auto">
                <table className="w-full tabular-nums">
                  <thead><tr className="text-left"><th scope="col" className="font-medium">Date</th><th scope="col" className="font-medium">Greenness</th><th scope="col" className="font-medium">Note</th></tr></thead>
                  <tbody>
                    {[...z.readings].reverse().map((r) => (
                      <tr key={r.date}><td className="pr-3">{day(r.date)}</td><td className="pr-3">{r.value.toFixed(2)}</td><td>{NOTE[r.status]}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </section>
      ))}

      {picked === null && pastures.length > 0 && greenness === 'unavailable' && (
        <p className="text-[13px] text-[var(--fg-muted)]">Your pastures are saved. Their greenness comes from Crop health, which is not switched on for your account, so there is nothing to show yet.</p>
      )}

      {picked !== null && (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(picked); }}>
          <fieldset>
            <legend className="text-[13px] font-semibold">Which zones are pasture?</legend>
            <ul className="mt-2 space-y-1.5">
              {zones.map((z) => (
                <li key={z.zone_id}>
                  <label className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" className="size-4" checked={picked.includes(z.zone_id)}
                      onChange={(e) => setPicked(e.target.checked ? [...picked, z.zone_id] : picked.filter((id) => id !== z.zone_id))} />
                    <span className="min-w-0 truncate">{z.name}<span className="tabular-nums text-[var(--fg-muted)]">{acres(z)}</span></span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save pastures'}</Button>
            <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={() => setPicked(null)}>Cancel</Button>
          </div>
          {save.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">That didn't save. Reload the page and try again.</p>}
        </form>
      )}

      {canEdit && picked === null && (
        <Button size="sm" variant="outline" onClick={() => { save.reset(); setDone(null); setPicked(pastures.map((z) => z.zone_id)); }}>
          {pastures.length ? 'Change pastures' : 'Choose pastures'}
        </Button>
      )}
      {done && picked === null && <p role="status" className="text-[12px] text-[var(--fg-muted)]">{done}</p>}
      {paused && <p className="text-[12px] text-[var(--fg-muted)]">Pasture tools are paused. What is here stays readable.</p>}

      <p className="max-w-[75ch] text-[12px] text-[var(--fg-muted)]">
        Greenness is an index from free Sentinel-2 satellite images, averaged over the zone: higher means more green plant cover.
        It shows whether cover is building or fading, not how much feed there is and not why it changed.
        We don't estimate forage or grazing days: that takes measurements on your own pasture, and we don't have them.
      </p>
      {picked === null && <CopernicusCredit dates={pastures.flatMap((z) => z.readings.map((r) => r.date))} />}
    </div>
  );
}
