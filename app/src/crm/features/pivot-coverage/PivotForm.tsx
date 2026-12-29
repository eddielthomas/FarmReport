// Describing a pivot: its shape (a pivot drawn in the Twin Studio, or a centre and radius),
// where its towers stand along the arm, the arc it sweeps and how wide each sector is.
// Feet and degrees on screen; the server keeps metres.
import * as React from 'react';
import { ApiError } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { FT_PER_M, ft, type Page, type Pivot } from './types';

const field = 'block w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1.5 text-[13px] text-[var(--fg)]';
const label = 'block text-[12px] text-[var(--fg)]';
const hint = 'mt-0.5 text-[12px] text-[var(--fg-muted)]';

const REFUSED: Record<string, string> = {
  invalid_name: 'Give the pivot a name of up to 80 characters.',
  invalid_center: 'Enter the centre as latitude and longitude in decimal degrees.',
  invalid_radius: 'The radius must be between 66 and 4,921 ft.',
  invalid_towers: 'List the towers\' distances from the centre in feet, nearest first, each inside the pivot\'s radius.',
  invalid_rings: 'Ring edges must be in feet, nearest first, inside the radius.',
  invalid_arc: 'For part of a circle, give where the arm starts and stops, in degrees clockwise from north, at least 10° apart.',
  invalid_sector: 'Sectors must be 10° to 90° wide.',
  invalid_track_buffer: 'The track buffer must be 0 to 164 ft.',
  name_taken: 'Another pivot on this farm already has that name.',
  twin_not_found: 'That studio pivot is no longer on this farm. Reload the page.',
  twin_not_a_pivot: 'That studio drawing is not a pivot circle.',
  zone_not_found: 'That zone is no longer on this farm. Reload the page.',
  too_many_pivots: 'This farm already has 50 pivots described.',
  twin_or_center: 'Use either a studio pivot or a centre and radius, not both.',
  feature_not_available: 'Pivot coverage is paused, so nothing can be changed.',
};
export const refusedWords = (e: unknown) => (e instanceof ApiError && Object.hasOwn(REFUSED, e.message) ? REFUSED[e.message] : null);

const feet = (list: string) => list.split(/[,\s]+/).filter(Boolean).map(Number);
const toM = (x: number) => Math.round((x / FT_PER_M) * 100) / 100;

export interface PivotBody {
  name: string; twin_id?: string; center?: { lng: number; lat: number }; radius_m?: number; zone_id: string | null;
  arc_from_deg: number | null; arc_to_deg: number | null; sector_deg: number; towers_m: number[]; track_buffer_m: number;
}

export function PivotForm({ farmId, page, pivot, saving, onSave, onCancel }: {
  farmId: string; page: Page; pivot?: Pivot; saving: boolean;
  onSave: (body: PivotBody) => void; onCancel: () => void;
}) {
  const id = (k: string) => `pivot-${pivot?.id ?? 'new'}-${k}-${farmId}`;
  const twins = page.twins.filter((t) => t.radius_m);
  const [name, setName] = React.useState(pivot?.name ?? '');
  const [source, setSource] = React.useState<'twin' | 'entered'>(pivot ? pivot.source : twins.length ? 'twin' : 'entered');
  const [twin, setTwin] = React.useState(pivot?.twin?.id ?? '');
  const [lat, setLat] = React.useState(pivot?.center ? String(pivot.center.lat) : '');
  const [lng, setLng] = React.useState(pivot?.center ? String(pivot.center.lng) : '');
  const [radius, setRadius] = React.useState(pivot?.source === 'entered' && pivot.radius_m ? String(ft(pivot.radius_m)) : '');
  const [towers, setTowers] = React.useState(pivot ? pivot.towers_m.map(ft).join(', ') : '');
  const [full, setFull] = React.useState(pivot ? pivot.arc_from_deg === null : true);
  const [from, setFrom] = React.useState(pivot?.arc_from_deg != null ? String(pivot.arc_from_deg) : '0');
  const [to, setTo] = React.useState(pivot?.arc_to_deg != null ? String(pivot.arc_to_deg) : '180');
  const [sector, setSector] = React.useState(String(pivot?.sector_deg ?? 30));
  const [buffer, setBuffer] = React.useState(String(ft(pivot?.track_buffer_m ?? 10)));
  const [zone, setZone] = React.useState(pivot?.zone_id ?? '');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const shape = source === 'twin' ? { twin_id: twin } : { center: { lat: Number(lat), lng: Number(lng) }, radius_m: toM(Number(radius)) };
    onSave({
      name: name.trim(), ...shape, zone_id: zone || null,
      arc_from_deg: full ? null : Number(from), arc_to_deg: full ? null : Number(to),
      sector_deg: Number(sector), towers_m: feet(towers).map(toM), track_buffer_m: toM(Number(buffer)),
    });
  };
  const ready = name.trim() && towers.trim() && (source === 'twin' ? twin : lat && lng && radius);

  return (
    <form className="space-y-3 rounded-[var(--radius-lg)] border border-[var(--border)] p-3" onSubmit={submit}>
      <div>
        <label htmlFor={id('name')} className={label}>Name</label>
        <input id={id('name')} className={field} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. North pivot" />
      </div>
      <fieldset className="space-y-2">
        <legend className={label}>Where it is</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
          <label className="inline-flex items-center gap-1.5">
            <input type="radio" name={id('source')} checked={source === 'twin'} disabled={!twins.length} onChange={() => setSource('twin')} />
            A pivot drawn in the Twin Studio
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input type="radio" name={id('source')} checked={source === 'entered'} onChange={() => setSource('entered')} />
            Enter its centre and radius
          </label>
        </div>
        {!twins.length && <p className={hint}>No pivot is drawn on this farm in the Twin Studio yet.</p>}
        {source === 'twin' ? (
          <div>
            <label htmlFor={id('twin')} className={label}>Studio pivot</label>
            <select id={id('twin')} className={field} value={twin} onChange={(e) => setTwin(e.target.value)}>
              <option value="">Choose a pivot</option>
              {twins.map((t) => <option key={t.id} value={t.id}>{t.name} ({ft(t.radius_m ?? 0).toLocaleString('en-US')} ft radius)</option>)}
            </select>
            <p className={hint}>Its centre and radius follow the studio drawing.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div><label htmlFor={id('lat')} className={label}>Centre latitude</label><input id={id('lat')} className={field} inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} placeholder="41.0001" /></div>
            <div><label htmlFor={id('lng')} className={label}>Centre longitude</label><input id={id('lng')} className={field} inputMode="decimal" value={lng} onChange={(e) => setLng(e.target.value)} placeholder="-96.5001" /></div>
            <div><label htmlFor={id('radius')} className={label}>Radius (ft)</label><input id={id('radius')} className={field} inputMode="numeric" value={radius} onChange={(e) => setRadius(e.target.value)} placeholder="1312" /></div>
          </div>
        )}
      </fieldset>
      <div>
        <label htmlFor={id('towers')} className={label}>Tower distances from the centre (ft)</label>
        <input id={id('towers')} className={field} value={towers} onChange={(e) => setTowers(e.target.value)} placeholder="180, 360, 540, 720" />
        <p className={hint}>Nearest first, separated by commas. Each span between towers is one ring, and the towers' wheel tracks are left out.</p>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor={id('sector')} className={label}>Sector width (degrees)</label>
          <input id={id('sector')} className={field} inputMode="numeric" value={sector} onChange={(e) => setSector(e.target.value)} />
        </div>
        <div>
          <label htmlFor={id('buffer')} className={label}>Leave out this far each side of a wheel track (ft)</label>
          <input id={id('buffer')} className={field} inputMode="numeric" value={buffer} onChange={(e) => setBuffer(e.target.value)} />
        </div>
      </div>
      <fieldset>
        <legend className="sr-only">Swept arc</legend>
        <label className="inline-flex items-center gap-1.5 text-[13px]">
          <input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} /> Full circle
        </label>
        {!full && (
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div><label htmlFor={id('from')} className={label}>Arm starts at (degrees from north)</label><input id={id('from')} className={field} inputMode="numeric" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div><label htmlFor={id('to')} className={label}>Arm stops at (degrees, clockwise)</label><input id={id('to')} className={field} inputMode="numeric" value={to} onChange={(e) => setTo(e.target.value)} /></div>
          </div>
        )}
      </fieldset>
      <div>
        <label htmlFor={id('zone')} className={label}>Zone it waters (optional)</label>
        <select id={id('zone')} className={field} value={zone} onChange={(e) => setZone(e.target.value)}>
          <option value="">No zone</option>
          {page.zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
        </select>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={saving || !ready}>{saving ? 'Saving…' : pivot ? 'Save changes' : 'Add pivot'}</Button>
        <Button size="sm" type="button" variant="outline" disabled={saving} onClick={onCancel}>Cancel</Button>
      </div>
      {pivot && <p className={hint}>Saving a change starts this pivot's reviews again, because a ring or sector number may then mean another part of the field. Earlier reviews are kept as a record.</p>}
    </form>
  );
}
