// Making a land report: name the land, draw its outline on the map or paste it, then make
// the report. The server measures the outline as it changes and says why it will not do.
// Loaded only when someone opens this form: the map is heavy.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiPost } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { Input, Label, Textarea } from '@crm/components/ui/input';
import { BoundaryEditorMap } from '@crm/components/farm/BoundaryEditorMap';
import { extractPolygonal } from '@crm/components/farm/BoundaryImport';

type Outline = GeoJSON.Polygon | GeoJSON.MultiPolygon;

// The server's reasons (report-land/rules.mjs and feature.mjs), in words.
const WHY_NOT: Record<string, string> = {
  outline_required: 'Draw the outline on the map, or paste it, first.',
  outline_not_polygon: 'That is not an outline. It needs to be a GeoJSON Polygon or MultiPolygon.',
  outline_bad_coordinates: 'Some of the numbers in this outline are not coordinates. Each corner is a longitude and a latitude.',
  outline_ring_open: 'Each ring of the outline needs at least three corners, and must end where it starts.',
  outline_off_the_map: 'These coordinates are not on the map. GeoJSON puts longitude first, then latitude, both in degrees.',
  outline_too_spread_out: 'This outline is spread too far apart. It may be at most about a third of a degree wide and tall, roughly 20 to 25 miles. Make a report for each piece instead.',
  outline_outside_us: 'This outline is outside the United States. The soil, crop and elevation maps cover the United States only, so there would be nothing to report.',
  outline_too_many_points: 'This outline has more than 5,000 corners. Simplify it, or trace it again with fewer.',
  outline_not_valid: 'This outline, or one of its pieces, crosses itself. Redraw it so that its edge never crosses.',
  outline_too_small: 'This outline is smaller than a tenth of an acre. Draw the whole field.',
  outline_too_large: 'This outline is larger than 60,000 acres. Draw a smaller piece, and make a report for each.',
};
const MADE_NOT: Record<string, string> = {
  not_enough_credits: 'Not enough credits for this report. See Billing for your balance.',
  nothing_to_report: 'None of the public maps had anything for this outline, so no report was made and you were not charged. The maps cover the United States only, and now and then one cannot be reached. You can try again later.',
  feature_not_available: 'This report cannot be made on your account right now. You were not charged.',
  feature_not_in_plan: 'This report is not in your plan. You were not charged.',
};
const label = 'text-[13px] font-medium normal-case tracking-normal text-[var(--fg)]';

// The map cannot show a place that is not on the earth, so check before handing it over.
const onTheMap = (g: Outline) => (g.type === 'Polygon' ? g.coordinates : g.coordinates.flat()).flat()
  .every((p) => Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number' && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90);

export default function MakeLandReport({ onMade }: { farmId?: string; onMade: (reportId: string) => void }) {
  const qc = useQueryClient();
  const id = React.useId();
  const [name, setName] = React.useState('');
  const [outline, setOutline] = React.useState<Outline | null>(null);
  const [pasting, setPasting] = React.useState(false);
  const [pasted, setPasted] = React.useState('');
  const [pasteProblem, setPasteProblem] = React.useState<string | null>(null);

  const drawn = React.useMemo(() => (outline ? JSON.stringify(outline) : null), [outline]);
  const size = useQuery({
    queryKey: ['report-land', 'check', drawn], enabled: !!outline, retry: false, staleTime: 5 * 60_000,
    queryFn: () => apiPost<{ acres: number; points: number; joined?: boolean }>('/farm/report-land/check', { outline }),
  });
  const make = useMutation({
    // A land report has no period: it is what the maps say today.
    mutationFn: () => apiPost<{ id: string }>('/farm/reports/generate', { type: 'land', input: { name: name.trim(), outline },
      period: { start: new Date(Date.now() - 1000).toISOString(), end: new Date().toISOString() } }),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ['farm', 'reports'] }); onMade(r.id); },
  });

  const change = (g: Outline | null) => { make.reset(); setOutline(g); };
  const usePasted = () => {
    let read: unknown;
    try { read = JSON.parse(pasted); } catch { setPasteProblem('That is not GeoJSON. Paste the whole text of a .geojson file, from the first { to the last }.'); return; }
    const g = extractPolygonal(read);
    if (!g) { setPasteProblem('There is no outline in what you pasted. It needs a Polygon or a MultiPolygon.'); return; }
    if (!onTheMap(g)) { setPasteProblem(WHY_NOT.outline_off_the_map); return; }
    setPasteProblem(null); change(g);
  };
  // The server takes out invisible characters and wants a letter or a number (rules.mjs checkName).
  const named = /[\p{L}\p{N}]/u.test(name);
  const ready = !!outline && named && size.isSuccess;

  return (
    <form className="space-y-4 text-[13px]" onSubmit={(e) => { e.preventDefault(); if (ready && !make.isPending) make.mutate(); }}>
      <div>
        <Label htmlFor={`${id}-name`} className={label}>Name for this land</Label>
        <Input id={`${id}-name`} className="mt-1 max-w-[420px]" value={name} maxLength={80} autoComplete="off" onChange={(e) => { make.reset(); setName(e.target.value); }} />
        <p className="mt-1 text-[12px] text-[var(--fg-muted)]">It becomes the title of the report. Anyone you share the report with will see it.</p>
      </div>

      <div>
        <p className="font-medium">Its outline</p>
        <p className="mt-0.5 text-[var(--fg-muted)]">Zoom in to the land. Click each corner in turn, then double-click the last one to finish. You can drag the corners afterwards. Or paste an outline you already have.</p>
        {/* The map's own readout is in hectares; the size is shown in acres below. */}
        <BoundaryEditorMap value={outline} onChange={change} height={340} className="mt-2 [&>div:nth-child(4)]:hidden" />
        <div className="mt-2">
          <Button type="button" size="sm" variant="outline" aria-expanded={pasting} onClick={() => setPasting(!pasting)}>{pasting ? 'Hide the paste box' : 'Paste GeoJSON instead'}</Button>
        </div>
        {pasting && (
          <div className="mt-2">
            <Label htmlFor={`${id}-paste`} className={label}>The outline as GeoJSON</Label>
            <Textarea id={`${id}-paste`} className="mt-1 font-mono text-[12px]" rows={5} spellCheck={false} value={pasted} onChange={(e) => { setPasted(e.target.value); setPasteProblem(null); }} />
            <div className="mt-2"><Button type="button" size="sm" variant="outline" disabled={!pasted.trim()} onClick={usePasted}>Show it on the map</Button></div>
            {pasteProblem && <p role="alert" className="mt-2 text-[var(--risk-high)]">{pasteProblem}</p>}
          </div>
        )}
      </div>

      <div aria-live="polite">
        {!outline ? <p className="text-[var(--fg-muted)]">No outline yet.</p>
          : size.isPending ? <p className="text-[var(--fg-muted)]">Measuring the outline…</p>
          : size.isError ? <p role="alert" className="text-[var(--risk-high)]">{WHY_NOT[(size.error as ApiError).message] ?? "We couldn't measure this outline. Change it a little, or reload the page, to try again."}</p>
          : <p><span className="font-semibold tabular-nums">{size.data.acres.toLocaleString('en-US')} acres.</span>{size.data.joined && <span> Pieces that touch or overlap were joined into one outline, and measured once.</span>} <span className="text-[var(--fg-muted)]">The report gives its soil, drainage, crop history and slope from public maps of the United States. The outline is sent to USDA to look these up; its name is not.</span></p>}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!ready || make.isPending || make.isSuccess}>{make.isPending ? 'Making it…' : 'Make report'}</Button>
        {make.isPending && <span role="status" className="text-[var(--fg-muted)]">Asking the maps. This can take up to a minute.</span>}
        {make.isSuccess && <span role="status">Report made. Opening it…</span>}
        {!make.isPending && !make.isSuccess && outline && size.isSuccess && !named && <span className="text-[var(--fg-muted)]">Give the land a name first, with at least one letter or number.</span>}
      </div>
      {make.isError && (
        <p role="alert" className="text-[var(--risk-high)]">
          {make.error instanceof ApiError ? MADE_NOT[make.error.message] ?? "That didn't work, and you were not charged. Try again."
            : 'We lost the connection while the report was being made. Reload the page and look at the list of reports before trying again: it may have been made.'}
        </p>
      )}
    </form>
  );
}
