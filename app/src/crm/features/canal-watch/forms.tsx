// Canal and grade watch: the forms managers and owners use. Every change is confirmed in words.
import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { apiGet, apiPost, apiPut } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import {
  LININGS, MEASURED, SECTION_KINDS, SOURCES, STRUCTURE_KINDS, area, field, labelCls, length, numOrNone, refusal, type Structure,
} from './shared';

type Done = (words: string) => Promise<unknown> | void;
type Editing = (on: boolean) => void;
type LineChoice = { from: 'none' } | { from: 'studio'; twin: string } | { from: 'pasted'; text: string };
const today = () => new Date().toISOString().slice(0, 10);

// Tells the section's row while this form is open, so a cut-short list keeps it shown (ZoneListLimit).
function useReportOpen(editing: Editing | undefined, open: boolean) {
  React.useEffect(() => { editing?.(open); }, [editing, open]);
  React.useEffect(() => () => editing?.(false), [editing]);
}

// The line of a section: copied from a Studio line on this farm, pasted as GeoJSON, or none yet.
function LinePicker({ farmId, value, onChange, allowNone = true }: { farmId: string; value: LineChoice; onChange: (v: LineChoice) => void; allowNone?: boolean }) {
  const lines = useQuery({
    queryKey: ['farm', 'canal-watch', farmId, 'studio-lines'],
    queryFn: () => apiGet<{ available: boolean; lines: { id: string; name: string; length_ft: number }[] }>(`/farm/farms/${farmId}/canal-watch/studio-lines`),
    staleTime: 60_000,
  });
  const studio = lines.data?.available ? lines.data.lines : [];
  const name = React.useId();
  return (
    <fieldset className="space-y-2 sm:col-span-2">
      <legend className="text-[12px] font-medium text-[var(--fg)]">Its line on the map</legend>
      <p className="text-[12px] text-[var(--fg-muted)]">The line lets us match it to the zones it runs through. Without one, ground figures cannot be used for it.</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
        {studio.length > 0 && (
          <label className="inline-flex items-center gap-1.5"><input type="radio" name={name} checked={value.from === 'studio'} onChange={() => onChange({ from: 'studio', twin: studio[0].id })} />Copy a line drawn in the Studio</label>
        )}
        <label className="inline-flex items-center gap-1.5"><input type="radio" name={name} checked={value.from === 'pasted'} onChange={() => onChange({ from: 'pasted', text: '' })} />Paste a line (GeoJSON)</label>
        {allowNone && <label className="inline-flex items-center gap-1.5"><input type="radio" name={name} checked={value.from === 'none'} onChange={() => onChange({ from: 'none' })} />No line for now</label>}
      </div>
      {lines.isLoading && <p className="text-[12px] text-[var(--fg-muted)]">Looking for Studio lines…</p>}
      {lines.data && !lines.data.available && <p className="text-[12px] text-[var(--fg-muted)]">Studio lines aren't part of your plan, so a line can only be pasted.</p>}
      {lines.data?.available && studio.length === 0 && <p className="text-[12px] text-[var(--fg-muted)]">No lines are drawn on this farm in the Studio yet. The Studio's Row tool draws one.</p>}
      {value.from === 'studio' && (
        <label className={labelCls}>Studio line
          <select className={field} value={value.twin} onChange={(e) => onChange({ from: 'studio', twin: e.target.value })}>
            {studio.map((l) => <option key={l.id} value={l.id}>{l.name} ({length(l.length_ft)})</option>)}
          </select>
          <span className="mt-1 block text-[12px] text-[var(--fg-muted)]">The line is copied. Later changes in the Studio do not move it.</span>
        </label>
      )}
      {value.from === 'pasted' && (
        <label className={labelCls}>GeoJSON LineString, longitude first
          <textarea className={area} rows={4} required spellCheck={false} value={value.text} onChange={(e) => onChange({ from: 'pasted', text: e.target.value })}
            placeholder='{"type":"LineString","coordinates":[[-112.0012,40.5511],[-111.9987,40.5523]]}' />
        </label>
      )}
    </fieldset>
  );
}

// → the body part for the line, or an error in words.
function lineBody(v: LineChoice): { body: Record<string, unknown> } | { error: string } {
  if (v.from === 'none') return { body: {} };
  if (v.from === 'studio') return { body: { from_twin: v.twin } };
  try { return { body: { path: JSON.parse(v.text) } }; } catch { return { error: "That isn't GeoJSON. Paste a LineString such as the example." }; }
}

function Saved({ said }: { said: string }) {
  return <p role="status" className={said ? 'text-[12px] text-[var(--fg)]' : 'sr-only'}>{said}</p>;
}
function Refused({ error, fallback }: { error: unknown; fallback: string }) {
  if (!error) return null;
  return <p role="alert" className="text-[12px] text-[var(--risk-high)] sm:col-span-2">{refusal(error, fallback)}</p>;
}

export function AddSection({ farmId, done }: { farmId: string; done: Done }) {
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState('');
  const [kind, setKind] = React.useState('canal');
  const [lining, setLining] = React.useState('unknown');
  const [note, setNote] = React.useState('');
  const [line, setLine] = React.useState<LineChoice>({ from: 'none' });
  const [bad, setBad] = React.useState('');
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiPost<{ section: { name: string } }>(`/farm/farms/${farmId}/canal-watch/sections`, body),
    onSuccess: async (r) => { setOpen(false); setName(''); setNote(''); setLine({ from: 'none' }); await done(`Added ${r.section.name}.`); },
  });
  if (!open) return <Button size="md" variant="outline" onClick={() => { save.reset(); setBad(''); setOpen(true); }}>Add a section</Button>;
  return (
    <form className="grid gap-3 rounded-[var(--radius-md)] border border-[var(--border)] p-3 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault(); setBad('');
      const l = lineBody(line);
      if ('error' in l) { setBad(l.error); return; }
      save.mutate({ name, kind, lining, ...(note.trim() ? { note } : {}), ...l.body });
    }}>
      <h3 className="text-[13px] font-semibold text-[var(--fg)] sm:col-span-2">Add a canal or ditch section</h3>
      <label className={labelCls}>Name<input className={field} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Lateral 4, headgate to check 2" /></label>
      <label className={labelCls}>Kind
        <select className={field} value={kind} onChange={(e) => setKind(e.target.value)}>{SECTION_KINDS.map(([k, w]) => <option key={k} value={k}>{w}</option>)}</select>
      </label>
      <label className={labelCls}>Lining
        <select className={field} value={lining} onChange={(e) => setLining(e.target.value)}>{LININGS.map(([k, w]) => <option key={k} value={k}>{w}</option>)}</select>
      </label>
      <label className={labelCls}>Note (optional)<input className={field} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <LinePicker farmId={farmId} value={line} onChange={setLine} />
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <Button size="md" type="submit" disabled={save.isPending}>{save.isPending ? 'Adding…' : 'Add section'}</Button>
        <Button size="md" variant="ghost" type="button" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
      {bad && <p role="alert" className="text-[12px] text-[var(--risk-high)] sm:col-span-2">{bad}</p>}
      <Refused error={save.error} fallback="That section wasn't added. Check the form and try again." />
    </form>
  );
}

export function ChangeLine({ farmId, sectionId, hasPath, done, editing }: { farmId: string; sectionId: string; hasPath: boolean; done: Done; editing?: Editing }) {
  const [open, setOpen] = React.useState(false);
  const [line, setLine] = React.useState<LineChoice>({ from: 'pasted', text: '' });
  const [bad, setBad] = React.useState('');
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiPut(`/farm/farms/${farmId}/canal-watch/sections/${sectionId}`, body),
    onSuccess: async () => { setOpen(false); await done(hasPath ? 'Replaced the line.' : 'Added the line.'); },
  });
  useReportOpen(editing, open);
  if (!open) return <Button size="md" variant="ghost" onClick={() => { save.reset(); setBad(''); setOpen(true); }}>{hasPath ? 'Replace its line' : 'Add its line'}</Button>;
  return (
    <form className="grid gap-2 rounded-[var(--radius-md)] border border-[var(--border)] p-3 sm:grid-cols-2" onSubmit={(e) => {
      e.preventDefault(); setBad('');
      const l = lineBody(line);
      if ('error' in l) { setBad(l.error); return; }
      save.mutate(l.body);
    }}>
      <LinePicker farmId={farmId} value={line} onChange={setLine} allowNone={false} />
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <Button size="md" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save the line'}</Button>
        <Button size="md" variant="ghost" type="button" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
      {bad && <p role="alert" className="text-[12px] text-[var(--risk-high)] sm:col-span-2">{bad}</p>}
      <Refused error={save.error} fallback="The line wasn't saved. Check it and try again." />
    </form>
  );
}

export function AddStructure({ farmId, sectionId, done, editing }: { farmId: string; sectionId: string; done: Done; editing?: Editing }) {
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState('');
  const [kind, setKind] = React.useState('check');
  const [station, setStation] = React.useState('');
  const save = useMutation({
    mutationFn: () => apiPost<{ structure: { name: string } }>(`/farm/farms/${farmId}/canal-watch/structures`, { name, kind, section_id: sectionId, station_ft: numOrNone(station) }),
    onSuccess: async (r) => { setOpen(false); setName(''); setStation(''); await done(`Added ${r.structure.name}.`); },
  });
  useReportOpen(editing, open);
  if (!open) return <Button size="md" variant="ghost" onClick={() => { save.reset(); setOpen(true); }}>Add a structure</Button>;
  return (
    <form className="grid gap-2 rounded-[var(--radius-md)] border border-[var(--border)] p-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className={labelCls}>Name<input className={field} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Check 2" /></label>
      <label className={labelCls}>Kind
        <select className={field} value={kind} onChange={(e) => setKind(e.target.value)}>{STRUCTURE_KINDS.map(([k, w]) => <option key={k} value={k}>{w}</option>)}</select>
      </label>
      <label className={labelCls}>Distance from the start, ft (optional)<input className={field} type="number" inputMode="decimal" min="0" step="any" value={station} onChange={(e) => setStation(e.target.value)} /></label>
      <div className="flex flex-wrap gap-2 sm:col-span-3">
        <Button size="md" type="submit" disabled={save.isPending}>{save.isPending ? 'Adding…' : 'Add structure'}</Button>
        <Button size="md" variant="ghost" type="button" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
      <Refused error={save.error} fallback="That structure wasn't added. Check the form and try again." />
    </form>
  );
}

export function AddSurvey({ farmId, sectionId, done, editing }: { farmId: string; sectionId: string; done: Done; editing?: Editing }) {
  const [open, setOpen] = React.useState(false);
  const [f, setF] = React.useState({ point_label: '', station: '', measured: 'bed', source: 'survey', elevation: '', accuracy: '', datum: 'NAVD 88', surveyed_on: today(), method: '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const save = useMutation({
    mutationFn: () => apiPost(`/farm/farms/${farmId}/canal-watch/sections/${sectionId}/surveys`, {
      point_label: f.point_label, station_ft: numOrNone(f.station), measured: f.measured, source: f.source, elevation_ft: numOrNone(f.elevation),
      accuracy_ft: numOrNone(f.accuracy), datum: f.datum, surveyed_on: f.surveyed_on, ...(f.method.trim() ? { method: f.method } : {}),
    }),
    onSuccess: async () => { setOpen(false); setF({ ...f, point_label: '', station: '', elevation: '' }); await done(`Recorded the elevation of ${f.point_label}.`); },
  });
  useReportOpen(editing, open);
  if (!open) return <Button size="md" variant="ghost" onClick={() => { save.reset(); setOpen(true); }}>Record an elevation</Button>;
  return (
    <form className="grid gap-2 rounded-[var(--radius-md)] border border-[var(--border)] p-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className={labelCls}>Point name<input className={field} required maxLength={40} value={f.point_label} onChange={set('point_label')} placeholder="For example: Sta 12+50" /></label>
      <label className={labelCls}>What was measured
        <select className={field} value={f.measured} onChange={set('measured')}>{MEASURED.map(([k, w]) => <option key={k} value={k}>{w}</option>)}</select>
      </label>
      <label className={labelCls}>Elevation, ft<input className={field} type="number" inputMode="decimal" step="any" required value={f.elevation} onChange={set('elevation')} /></label>
      <label className={labelCls}>Stated accuracy, ± ft
        <input className={field} type="number" inputMode="decimal" min="0.001" step="any" value={f.accuracy} onChange={set('accuracy')} placeholder="Leave empty if not known" />
      </label>
      <label className={labelCls}>Datum or benchmark<input className={field} required maxLength={40} value={f.datum} onChange={set('datum')} /></label>
      <label className={labelCls}>Date<input className={field} type="date" required max={today()} value={f.surveyed_on} onChange={set('surveyed_on')} /></label>
      <label className={labelCls}>From
        <select className={field} value={f.source} onChange={set('source')}>{SOURCES.map(([k, w]) => <option key={k} value={k}>{w}</option>)}</select>
      </label>
      <label className={labelCls}>Distance from the start, ft (optional)<input className={field} type="number" inputMode="decimal" min="0" step="any" value={f.station} onChange={set('station')} /></label>
      <label className={labelCls}>How it was measured (optional)<input className={field} maxLength={200} value={f.method} onChange={set('method')} placeholder="For example: RTK GPS" /></label>
      <p className="text-[12px] text-[var(--fg-muted)] sm:col-span-3">Two records of one point are compared only when both have a stated accuracy and the same datum. Use the same point name each time.</p>
      <div className="flex flex-wrap gap-2 sm:col-span-3">
        <Button size="md" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save elevation'}</Button>
        <Button size="md" variant="ghost" type="button" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
      <Refused error={save.error} fallback="That elevation wasn't saved. Check the form and try again." />
    </form>
  );
}

export function AddBalance({ farmId, sectionId, structures, done, editing }: { farmId: string; sectionId: string; structures: Structure[]; done: Done; editing?: Editing }) {
  const [open, setOpen] = React.useState(false);
  const [f, setF] = React.useState({ from_day: '', to_day: '', inflow: '', outflow: '', taken: '', in_acc: '', out_acc: '', taken_acc: '', in_at: '', out_at: '', note: '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const save = useMutation({
    mutationFn: () => apiPost(`/farm/farms/${farmId}/canal-watch/sections/${sectionId}/balances`, {
      from_day: f.from_day, to_day: f.to_day, inflow_af: numOrNone(f.inflow), outflow_af: numOrNone(f.outflow), taken_out_af: numOrNone(f.taken) ?? null,
      in_accuracy_pct: numOrNone(f.in_acc), out_accuracy_pct: numOrNone(f.out_acc), taken_out_accuracy_pct: numOrNone(f.taken_acc),
      in_structure_id: f.in_at || undefined, out_structure_id: f.out_at || undefined, ...(f.note.trim() ? { note: f.note } : {}),
    }),
    onSuccess: async () => { setOpen(false); setF({ ...f, from_day: '', to_day: '', inflow: '', outflow: '', taken: '', note: '' }); await done('Recorded the water balance.'); },
  });
  useReportOpen(editing, open);
  if (!open) return <Button size="md" variant="ghost" onClick={() => { save.reset(); setOpen(true); }}>Record a water balance</Button>;
  const at = (k: 'in_at' | 'out_at', words: string) => structures.length > 0 && (
    <label className={labelCls}>{words} (optional)
      <select className={field} value={f[k]} onChange={set(k)}><option value="">Not named</option>{structures.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
    </label>
  );
  return (
    <form className="grid gap-2 rounded-[var(--radius-md)] border border-[var(--border)] p-3 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className={labelCls}>From<input className={field} type="date" required max={today()} value={f.from_day} onChange={set('from_day')} /></label>
      <label className={labelCls}>To<input className={field} type="date" required min={f.from_day || undefined} max={today()} value={f.to_day} onChange={set('to_day')} /></label>
      <span className="hidden sm:block" />
      <label className={labelCls}>Water in at the top, acre-feet<input className={field} type="number" inputMode="decimal" min="0" step="any" required value={f.inflow} onChange={set('inflow')} /></label>
      <label className={labelCls}>Water out at the bottom, acre-feet<input className={field} type="number" inputMode="decimal" min="0" step="any" required value={f.outflow} onChange={set('outflow')} /></label>
      <label className={labelCls}>Water taken out between, acre-feet
        <input className={field} type="number" inputMode="decimal" min="0" step="any" value={f.taken} onChange={set('taken')} placeholder="0 if none; empty if not known" />
      </label>
      <label className={labelCls}>Accuracy of water in, ± %<input className={field} type="number" inputMode="decimal" min="0.1" max="100" step="any" value={f.in_acc} onChange={set('in_acc')} /></label>
      <label className={labelCls}>Accuracy of water out, ± %<input className={field} type="number" inputMode="decimal" min="0.1" max="100" step="any" value={f.out_acc} onChange={set('out_acc')} /></label>
      <label className={labelCls}>Accuracy of water taken out, ± %<input className={field} type="number" inputMode="decimal" min="0.1" max="100" step="any" value={f.taken_acc} onChange={set('taken_acc')} /></label>
      {at('in_at', 'Measured in at')}{at('out_at', 'Measured out at')}
      <label className={labelCls}>Note (optional)<input className={field} maxLength={500} value={f.note} onChange={set('note')} /></label>
      <p className="text-[12px] text-[var(--fg-muted)] sm:col-span-3">
        Use the accuracy each meter or measuring structure is rated for, or what whoever installed it told you. A period with an accuracy or the water taken out left empty is kept but cannot be judged.
      </p>
      <div className="flex flex-wrap gap-2 sm:col-span-3">
        <Button size="md" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save water balance'}</Button>
        <Button size="md" variant="ghost" type="button" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
      <Refused error={save.error} fallback="That water balance wasn't saved. Check the form and try again." />
    </form>
  );
}

export function PlanSurvey({ farmId, sectionId, planned, done, editing }: { farmId: string; sectionId: string; planned: boolean; done: Done; editing?: Editing }) {
  const [open, setOpen] = React.useState(false);
  const [due, setDue] = React.useState('');
  const save = useMutation({
    mutationFn: () => apiPut(`/farm/farms/${farmId}/canal-watch/sections/${sectionId}/survey-plan`, { due_day: due || null }),
    onSuccess: async () => { setOpen(false); await done(due ? 'Survey planned.' : 'Survey planned, with no date yet.'); },
  });
  useReportOpen(editing, open);
  if (!open) return <Button size="md" variant={planned ? 'ghost' : 'outline'} onClick={() => { save.reset(); setOpen(true); }}>{planned ? 'Change the survey date' : 'Plan a survey'}</Button>;
  return (
    <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <label className={labelCls}>Survey by (optional)<input className={field} type="date" min={today()} value={due} onChange={(e) => setDue(e.target.value)} /></label>
      <Button size="md" type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
      <Button size="md" variant="ghost" type="button" onClick={() => setOpen(false)}>Cancel</Button>
      <div className="w-full"><Refused error={save.error} fallback="The plan wasn't saved. Try again." /></div>
    </form>
  );
}

export { Saved };
