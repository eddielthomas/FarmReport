// Farm instruments: bring in water meter, soil probe and rain gauge records as a CSV, and see
// each import with what was kept and what was turned away (api/v1/farm/features/farm-instruments).
// The server checks every row; this only sends the file and shows the answer.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gauge } from 'lucide-react';
import { ApiError, apiDel, apiGet, apiPost } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import type { FeatureUi } from '../registry';

interface Instrument {
  id: string; label: string; kind: 'meter_litres' | 'probe_theta' | 'rain_mm' | 'energy_kwh'; meter_mode: 'total' | 'interval' | null;
  zone_id: string | null; zone_name: string | null; depth_cm: number | null; origin: string;
  readings: number; failed: number; first_at: string | null; last_at: string | null;
}
interface Row { line: number; reason: string }
interface Import {
  id: string; name: string | null; bytes: number; rows: number; accepted: number; failed: number; rejected: number;
  created_at: string; removed: boolean; by_you: boolean; again?: boolean; rejected_rows?: Row[]; failed_rows?: Row[];
}
interface Page {
  consent: boolean; state?: string; reason?: string; zones: { id: string; name: string }[];
  instruments: Instrument[]; imports: Import[]; format: { header: string; maxRows: number; maxBytes: number };
}

const KIND: Record<string, string> = { meter_litres: 'Water meter', probe_theta: 'Soil probe', rain_mm: 'Rain gauge', energy_kwh: 'Electricity meter' };
const ORIGIN: Record<string, string> = { public_reference: 'Public research data, shown as an example', simulated: 'Simulated example, not a real farm' };
const ROW: Record<string, string> = {
  missing_instrument: 'no instrument name', invalid_instrument: 'instrument name not allowed', unknown_kind: 'kind not known',
  unknown_unit: 'unit not known', invalid_zone: 'zone is not a zone id', missing_zone: 'water meters and probes need a zone',
  unknown_zone: 'zone is not on this farm', invalid_depth: 'probe depth missing or wrong', depth_not_allowed: 'only probes have a depth',
  invalid_time: 'time not readable', time_does_not_exist: 'that clock time was skipped when the clocks went forward',
  time_ambiguous: 'that clock time happened twice when the clocks went back; add the offset', time_too_old: 'time before 2000',
  time_in_future: 'time in the future', instrument_changed: 'the instrument\'s kind, zone or depth changed', duplicate_row: 'the same reading twice',
  already_imported: 'already brought in', blank: 'empty', not_a_number: 'not a number', out_of_range: 'outside what the instrument can read',
  logger_flagged: 'the logger marked it as failed',
};
const REFUSED: Record<string, string> = {
  no_consent: 'This farm has not given its data agreement, so records cannot be brought in yet.',
  missing_columns: 'The first line must name the columns. Check it matches the format below.',
  duplicate_columns: 'A column is named twice in the first line.',
  empty_file: 'The file is empty.', no_rows: 'The file has a first line but no readings.',
  too_many_rows: 'The file has too many rows. Split it into smaller files.', file_too_large: 'The file is too large. Split it into smaller files.',
  unclosed_quote: 'A quoted cell is never closed. Check the file in a spreadsheet.', not_text: 'That does not look like a CSV file.',
  nothing_imported: 'None of the rows could be used. Check the zone ids, kinds and units against the format below.', farm_reading_limit: 'This farm holds as many readings as it can. Remove an older import first.',
  feature_not_available: 'This is paused, so nothing new can be brought in.',
};
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const inches = (cm: number) => `${Math.round((cm / 2.54) * 10) / 10} in`;

function FarmInstrumentsPanel({ farmId }: { farmId: string }) {
  const key = React.useMemo(() => ['farm', 'farm-instruments', farmId], [farmId]);
  const qc = useQueryClient();
  const usable = useCapability('farm-instruments').usable;
  const canAct = useHasRole('farm:onboard') && usable;
  const [said, setSaid] = React.useState('');
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/instruments`) });
  const changed = (words: string) => { setSaid(words); return qc.invalidateQueries({ queryKey: ['farm'] }); };

  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load this farm's instruments. Reload the page to try again.</p>;
  const p = q.data;
  if (!p.consent) {
    return <EmptyNote>This farm has not given its data agreement, so its own meter and probe records are not used. An account owner can give it in the data agreement panel.</EmptyNote>;
  }
  return (
    <div className="space-y-4">
      {p.instruments.length === 0 ? (
        <EmptyNote>{canAct ? 'No records yet. Bring in a CSV from your meter, probe or rain gauge logger below.' : 'No records yet. An owner or manager of this account can bring them in.'}</EmptyNote>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)]">
          <table className="w-full min-w-[480px] text-left text-[13px]">
            <caption className="sr-only">Instruments on this farm</caption>
            <thead className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]">
              <tr><th className="px-2 py-1.5 font-medium">Instrument</th><th className="px-2 py-1.5 font-medium">Where</th><th className="px-2 py-1.5 text-right font-medium">Readings</th><th className="px-2 py-1.5 font-medium">From – to</th></tr>
            </thead>
            <tbody>
              {p.instruments.map((i) => (
                <tr key={i.id} className="border-t border-[var(--border)]">
                  <td className="px-2 py-1.5">
                    <span className="font-medium text-[var(--fg)]">{i.label}</span>
                    <span className="block text-[12px] text-[var(--fg-muted)]">{KIND[i.kind]}{i.depth_cm ? `, ${inches(i.depth_cm)} deep` : ''}{i.meter_mode === 'total' ? ', running total' : i.meter_mode === 'interval' ? ', per interval' : ''}</span>
                    {Object.hasOwn(ORIGIN, i.origin) && <span className="block text-[12px] font-medium text-[var(--fg)]">{ORIGIN[i.origin]}</span>}
                  </td>
                  <td className="px-2 py-1.5">{i.zone_name ?? (i.zone_id ? 'A zone' : 'Whole farm')}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{i.readings.toLocaleString('en-US')}{i.failed > 0 && <span className="block text-[12px] text-[var(--fg-muted)]">{i.failed.toLocaleString('en-US')} failed, kept empty</span>}</td>
                  <td className="px-2 py-1.5 tabular-nums">{i.first_at && i.last_at ? `${day(i.first_at)} – ${day(i.last_at)}` : 'None'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p role="status" className={said ? 'text-[13px] text-[var(--fg)]' : 'sr-only'}>{said}</p>
      {!usable && <p className="text-[12px] text-[var(--fg-muted)]">This is paused. What you brought in stays here, and nothing new can be added or removed.</p>}
      {canAct && <Upload farmId={farmId} format={p.format} changed={changed} />}
      {p.imports.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-[13px] font-semibold text-[var(--fg)]">Files brought in</h3>
          <ul>{p.imports.map((i) => <ImportRow key={i.id} i={i} farmId={farmId} canAct={canAct} changed={changed} />)}</ul>
        </section>
      )}
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(p.instruments.map((i) => i.origin))} />
    </div>
  );
}

function Counts({ i }: { i: Import }) {
  return (
    <p className="text-[12px] tabular-nums text-[var(--fg-muted)]">
      {i.accepted.toLocaleString('en-US')} of {i.rows.toLocaleString('en-US')} rows kept
      {i.failed > 0 && `, ${i.failed.toLocaleString('en-US')} of them failed readings kept empty`}
      {i.rejected > 0 && `, ${i.rejected.toLocaleString('en-US')} turned away`}.
    </p>
  );
}

function Reasons({ title, rows, total }: { title: string; rows?: Row[]; total: number }) {
  if (!rows?.length) return null;
  return (
    <details className="text-[12px]">
      <summary className="cursor-pointer text-[var(--fg)]">{title} ({total.toLocaleString('en-US')})</summary>
      <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto pl-4">
        {rows.map((r) => <li key={`${r.line}-${r.reason}`} className="tabular-nums text-[var(--fg-muted)]">Line {r.line}: {ROW[r.reason] ?? r.reason}</li>)}
      </ul>
      {total > rows.length && <p className="mt-1 text-[var(--fg-muted)]">The first {rows.length} are listed.</p>}
    </details>
  );
}

function ImportRow({ i, farmId, canAct, changed }: { i: Import; farmId: string; canAct: boolean; changed: (w: string) => Promise<void> }) {
  const [asking, setAsking] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const detail = useQuery({ queryKey: ['farm', 'farm-instruments', farmId, 'import', i.id], enabled: open, queryFn: () => apiGet<Import>(`/farm/farms/${farmId}/instruments/imports/${i.id}`) });
  const name = i.name ?? `File of ${day(i.created_at)}`;
  const remove = useMutation({
    mutationFn: () => apiDel(`/farm/farms/${farmId}/instruments/imports/${i.id}`),
    onSuccess: () => changed(`Took out ${name} and its readings.`),
  });
  return (
    <li className="border-b border-[var(--border)] py-2.5 last:border-b-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words text-[13px] font-medium text-[var(--fg)]">{name}</p>
          <p className="text-[12px] text-[var(--fg-muted)]">{day(i.created_at)}{i.by_you ? ', by you' : ''}{i.removed ? '. Taken out: its readings are gone.' : ''}</p>
          <Counts i={i} />
        </div>
        {canAct && !i.removed && !asking && (
          <Button size="md" variant="outline" className="shrink-0" aria-label={`Take out ${name}`} onClick={() => { remove.reset(); setAsking(true); }}>Take out</Button>
        )}
      </div>
      {(i.rejected > 0 || i.failed > 0) && !open && <button type="button" className="mt-1 text-[12px] text-[var(--accent)] underline" onClick={() => setOpen(true)}>Show which rows and why</button>}
      {open && detail.isLoading && <p className="mt-1 text-[12px] text-[var(--fg-muted)]">Loading…</p>}
      {open && detail.isError && <p role="alert" className="mt-1 text-[12px] text-[var(--risk-high)]">Couldn't load the rows. Try again later.</p>}
      {open && detail.data && (
        <div className="mt-1 space-y-1">
          <Reasons title="Rows turned away" rows={detail.data.rejected_rows} total={i.rejected} />
          <Reasons title="Failed readings kept empty" rows={detail.data.failed_rows} total={i.failed} />
        </div>
      )}
      {asking && (
        <div className="mt-2 space-y-2">
          <p className="text-[13px] text-[var(--fg)]">Take this file out? Its readings go, and waterings worked out from them are worked out again.</p>
          <div className="flex gap-2">
            <Button size="md" variant="outline" disabled={remove.isPending} onClick={() => remove.mutate()}>{remove.isPending ? 'Taking out…' : 'Yes, take it out'}</Button>
            <Button size="md" variant="ghost" autoFocus disabled={remove.isPending} onClick={() => setAsking(false)}>Keep it</Button>
          </div>
          {remove.isError && <p role="alert" className="text-[12px] text-[var(--risk-high)]">That wasn't taken out. Reload the page and try again.</p>}
        </div>
      )}
    </li>
  );
}

function Upload({ farmId, format, changed }: { farmId: string; format: Page['format']; changed: (w: string) => Promise<void> }) {
  const [file, setFile] = React.useState<File | null>(null);
  const [tooBig, setTooBig] = React.useState(false);
  const [result, setResult] = React.useState<Import | null>(null);
  const [refusal, setRefusal] = React.useState<{ words: string; report?: Import } | null>(null);
  const send = useMutation({
    mutationFn: async () => apiPost<Import>(`/farm/farms/${farmId}/instruments/imports`, { csv: await file!.text(), name: file!.name.slice(0, 120) }),
    onSuccess: (r) => { setResult(r); setRefusal(null); return changed(r.again ? 'That file was already brought in. Nothing changed.' : `Brought in ${r.accepted.toLocaleString('en-US')} readings.`); },
    onError: (e) => {
      const code = e instanceof ApiError ? e.message : '';
      setResult(null);
      setRefusal({ words: Object.hasOwn(REFUSED, code) ? REFUSED[code] : "That file didn't come in. Check it and try again." });
    },
  });
  return (
    <form className="space-y-3 border-t border-[var(--border)] pt-4" onSubmit={(e) => { e.preventDefault(); if (file && !tooBig) send.mutate(); }}>
      <h3 className="text-[13px] font-semibold text-[var(--fg)]">Bring in a file</h3>
      <label className="block text-[12px] text-[var(--fg)]">CSV file from your logger
        <input type="file" accept=".csv,text/csv,text/plain" className="mt-1 block w-full text-[13px]"
          onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setTooBig(!!f && f.size > format.maxBytes); setResult(null); setRefusal(null); }} />
      </label>
      {tooBig && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{REFUSED.file_too_large}</p>}
      <Button size="md" type="submit" disabled={!file || tooBig || send.isPending}>{send.isPending ? 'Bringing in…' : 'Bring in file'}</Button>
      {refusal && <p role="alert" className="text-[12px] text-[var(--risk-high)]">{refusal.words}</p>}
      {result && (
        <div className="space-y-1 rounded-[var(--radius-md)] border border-[var(--border)] p-2">
          <Counts i={result} />
          <Reasons title="Rows turned away" rows={result.rejected_rows} total={result.rejected} />
          <Reasons title="Failed readings kept empty" rows={result.failed_rows} total={result.failed} />
        </div>
      )}
      <details className="text-[12px] text-[var(--fg-muted)]">
        <summary className="cursor-pointer text-[var(--fg)]">What the file must look like</summary>
        <div className="mt-1 space-y-1 leading-relaxed">
          <p>The first line names the columns:</p>
          <code className="block overflow-x-auto whitespace-pre rounded bg-[var(--surface-sunken)] p-1.5 text-[12px] text-[var(--fg)]">{format.header}</code>
          <p>Kind is meter_total (the running total a meter shows), meter_interval (water since the last reading), probe or rain. For a pump's electricity meter, energy_total (the running total of kWh) or energy_interval (kWh since the last reading), in kWh, Wh or MWh. Water meters and probes need the zone they are in; a rain gauge or an electricity meter may be left without one. Probes need their depth in centimetres. Times with an offset, like 2026-07-01T06:00:00Z, are safest; a time without one is read as this farm's clock. An empty or unreadable value is kept as a failed reading, never as zero. Up to {format.maxRows.toLocaleString('en-US')} rows a file.</p>
        </div>
      </details>
    </form>
  );
}

const ui: FeatureUi = {
  name: 'farm-instruments',
  farmPanels: [{ id: 'farm-instruments', tab: 'water', order: 300, title: 'Meter and probe records', icon: Gauge, capability: 'farm-instruments', reading: true, wide: true, Panel: FarmInstrumentsPanel }],
};
export default ui;
