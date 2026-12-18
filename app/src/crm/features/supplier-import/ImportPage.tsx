// /operations.html?view=supplier-import: add many suppliers and farms from one file.
// Two steps: a check that changes nothing, then "Add" which saves every row or none.
// Text from the file is shown only as React text, which escapes it.
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { ApiError, apiPost } from '@crm/lib/api';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { Label } from '@crm/components/ui/input';
import { acres, fileText, n, plural, problemText, type Added, type Checked, type Row } from './words';

const MAX_BYTES = 2 * 1024 * 1024;
const card = 'min-w-0 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5';
const alertBox = 'rounded-[var(--radius-lg)] border border-[var(--risk-high)] px-4 py-3 text-[13px] text-[var(--risk-high)]';
const link = 'underline underline-offset-2 hover:text-[var(--accent)]';

type Step =
  | { at: 'choose' }
  | { at: 'checking' }
  | { at: 'checked'; result: Checked; changed?: boolean }
  | { at: 'adding'; result: Checked }
  | { at: 'added'; added: Added }
  | { at: 'refused'; why: string };

const why = (e: unknown) => (e instanceof ApiError ? fileText(e.message, e.detail) : fileText('unknown'));

function where(format: Checked['format']) {
  return (line: number) => (format === 'csv' ? `row ${n(line)}` : `feature ${n(line)}`);
}

// Only an outline gives a farm its size. A number typed in the file is shown, and kept
// with the farm as a note, but it is not the farm's size and does not count toward the plan.
function AcresCell({ r }: { r: Row }) {
  const typed = r.file_acres !== null && <span className="block text-[12px] text-[var(--fg-muted)]">the file says {acres(r.file_acres)}</span>;
  if (r.acres === null) {
    return (
      <span className="tabular-nums">
        <span className="text-[var(--fg-muted)]">{r.file_acres === null ? 'Not known' : 'Not measured'}</span>
        {typed}
      </span>
    );
  }
  return (
    <span className="tabular-nums">
      {acres(r.acres)}
      <span className="block text-[12px] text-[var(--fg-muted)]">measured from the outline</span>
      {typed}
    </span>
  );
}

function Status({ r, ready, named }: { r: Row; ready: boolean; named: (line: number) => string }) {
  if (r.problems.length) {
    return (
      <>
        <span className="font-semibold text-[var(--risk-high)]">Not added</span>
        <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
          {r.problems.map((p, i) => <li key={i}>{problemText(p, named)}</li>)}
        </ul>
      </>
    );
  }
  return (
    <>
      {/* While any row has a problem nothing is added, so a good row is only "ready". */}
      <span>{ready ? 'Will be added' : 'Ready'}</span>
      {r.warnings.length > 0 && (
        <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-[var(--fg-muted)]">
          {r.warnings.map((p, i) => <li key={i}>Check: {problemText(p, named)}</li>)}
        </ul>
      )}
    </>
  );
}

function RowsTable({ result }: { result: Checked }) {
  const named = where(result.format);
  // Rows with something wrong first, so they are seen; otherwise in file order.
  const rows = [...result.rows].sort((a, b) => (b.problems.length > 0 ? 1 : 0) - (a.problems.length > 0 ? 1 : 0) || a.line - b.line);
  return (
    <div className="mt-3 overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--border)]">
      <table className="w-full min-w-[720px] text-left text-[13px]">
        <caption className="sr-only">Each farm in the file and what would happen to it</caption>
        <thead className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">{result.format === 'csv' ? 'Row' : 'Feature'}</th>
            <th scope="col" className="px-3 py-2 font-medium">Farm</th>
            <th scope="col" className="px-3 py-2 font-medium">Supplier</th>
            <th scope="col" className="px-3 py-2 font-medium">Sourcing region</th>
            <th scope="col" className="px-3 py-2 font-medium">Crops</th>
            <th scope="col" className="px-3 py-2 font-medium">Acres</th>
            <th scope="col" className="px-3 py-2 font-medium">What happens</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {rows.map((r) => (
            <tr key={r.line} className="align-top">
              <td className="px-3 py-2 tabular-nums">{n(r.line)}</td>
              <td className="max-w-[16ch] break-words px-3 py-2">{r.farm || <span className="text-[var(--fg-muted)]">No name</span>}</td>
              <td className="max-w-[16ch] break-words px-3 py-2">
                {r.supplier || <span className="text-[var(--fg-muted)]">No supplier</span>}
                {r.supplier && r.new_supplier && <span className="block text-[12px] text-[var(--fg-muted)]">new supplier</span>}
              </td>
              <td className="max-w-[16ch] break-words px-3 py-2">
                {r.region ?? <span className="text-[var(--fg-muted)]">None</span>}
                {r.region && r.new_region && <span className="block text-[12px] text-[var(--fg-muted)]">new region</span>}
              </td>
              <td className="max-w-[16ch] break-words px-3 py-2">{r.crops.length ? r.crops.join(', ') : <span className="text-[var(--fg-muted)]">None given</span>}</td>
              <td className="px-3 py-2"><AcresCell r={r} /></td>
              <td className="min-w-[24ch] px-3 py-2"><Status r={r} ready={result.ready} named={named} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Summary({ result }: { result: Checked }) {
  const { create } = result;
  const list = (names: string[]) => (names.length > 6 ? `${names.slice(0, 6).join(', ')} and ${n(names.length - 6)} more` : names.join(', '));
  return (
    <div className="text-[13px]">
      <p className="tabular-nums">
        The file has {plural(result.total, 'farm', 'farms')}.{' '}
        {result.ready
          ? 'Nothing is wrong with it.'
          : `${plural(result.problems, 'row has', 'rows have')} something to fix, so nothing can be added yet.`}
        {result.warnings > 0 && ` ${plural(result.warnings, 'row has', 'rows have')} something to check first.`}
      </p>
      {result.ready ? (
        <ul className="mt-2 list-disc space-y-0.5 pl-5">
          <li className="tabular-nums">{plural(create.farms, 'farm', 'farms')} would be added.</li>
          {create.suppliers.length > 0 && <li><span className="tabular-nums">{plural(create.suppliers.length, 'new supplier', 'new suppliers')}</span>: {list(create.suppliers)}.</li>}
          {create.regions.length > 0 && <li><span className="tabular-nums">{plural(create.regions.length, 'new sourcing region', 'new sourcing regions')}</span>: {list(create.regions)}.</li>}
        </ul>
      ) : (
        <p className="mt-2 tabular-nums">
          {plural(create.farms, 'farm is', 'farms are')} ready. Once the other rows are fixed or taken out, these would be added.
        </p>
      )}
      {result.ignored.length > 0 && (
        <p className="mt-2 text-[var(--fg-muted)]">These columns are not used and will not be saved: {result.ignored.join(', ')}.</p>
      )}
    </div>
  );
}

// Importing adds farms, so the server also needs adding farms ('farm-setup'). Where that is
// not usable the file picker is not shown; the server checks it either way.
function ImportPage() {
  const adds = useCapability('farm-setup');
  if (adds.loading) return <Frame><p className="mt-6 text-[13px] text-[var(--fg-muted)]">Loading…</p></Frame>;
  if (!adds.usable) {
    return (
      <Frame>
        <p role="alert" className={`mt-6 ${alertBox}`}>
          {adds.item?.status === 'upgrade' ? 'Adding farms is not part of your plan, so farms cannot be added from a file either.'
            : 'Adding farms is not available on your account right now, so farms cannot be added from a file either. Try again later.'}
        </p>
      </Frame>
    );
  }
  return <Importer />;
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[1040px] px-5 py-6 sm:px-8">
        <h1 className="font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Add suppliers and farms from a file</h1>
        {children}
      </div>
    </div>
  );
}

function Importer() {
  const qc = useQueryClient();
  const inputId = React.useId();
  const [file, setFile] = React.useState<{ name: string; text: string } | null>(null);
  const [step, setStep] = React.useState<Step>({ at: 'choose' });
  const busy = step.at === 'checking' || step.at === 'adding';

  const check = async (text: string, changed = false) => {
    setStep({ at: 'checking' });
    try {
      setStep({ at: 'checked', result: await apiPost<Checked>('/farm/supplier-import/check', { text }), changed });
    } catch (e) {
      setStep({ at: 'refused', why: why(e) });
    }
  };

  const choose = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';   // choosing the same file again, after fixing it, checks it again
    if (!f || busy) return;
    if (f.size > MAX_BYTES) { setFile(null); setStep({ at: 'refused', why: fileText('file_too_large') }); return; }
    let text: string;
    try { text = await f.text(); } catch { setFile(null); setStep({ at: 'refused', why: 'The file could not be opened. Choose it again.' }); return; }
    setFile({ name: f.name, text });
    await check(text);
  };

  const add = async () => {
    if (!file || step.at !== 'checked' || !step.result.ready) return;
    setStep({ at: 'adding', result: step.result });
    try {
      const added = await apiPost<Added>('/farm/supplier-import/commit', { text: file.text });
      setStep({ at: 'added', added });
      setFile(null);
      void qc.invalidateQueries({ queryKey: ['farm'] });
    } catch (e) {
      // Something changed since the check (another person added a farm, the plan changed).
      // Nothing was saved. Check again, so the rows say what is in the way now.
      if (e instanceof ApiError && (e.status === 422 || e.message === 'plan_limit_reached')) await check(file.text, true);
      else setStep({ at: 'refused', why: why(e) });
    }
  };

  const startOver = () => { setFile(null); setStep({ at: 'choose' }); };
  const result = step.at === 'checked' || step.at === 'adding' ? step.result : null;

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[1040px] px-5 py-6 sm:px-8">
        <nav className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--accent)]">Farms</a><ChevronRight className="size-3" aria-hidden /><span>Add from a file</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Add suppliers and farms from a file</h1>
        <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">
          Add up to 500 farms at once. First we check the file and show you, row by row, what would be added and what needs fixing.
          Nothing is saved until you press Add. Then every farm is added, or none of them.
        </p>

        <section className={`mt-6 ${card}`} aria-labelledby="si-file">
          <h2 id="si-file" className="text-[15px] font-semibold">1. Choose your file</h2>
          <div className="mt-2 max-w-[70ch] space-y-2 text-[13px]">
            <p>
              <span className="font-medium">A spreadsheet saved as CSV.</span> The first line holds the column names:{' '}
              <span className="font-medium">supplier</span> and <span className="font-medium">farm name</span> are needed;{' '}
              <span className="font-medium">crops</span>, <span className="font-medium">acres</span> and <span className="font-medium">region</span> (the sourcing region) are optional.
              Separate several crops with a semicolon, like <span className="whitespace-nowrap">corn; soybeans</span>. A comma also separates crops, so a crop name cannot hold one.
              A number in the acres column is kept with the farm as a note; it is not taken as the farm's size.
            </p>
            <p>
              <span className="font-medium">Or a map file (GeoJSON)</span> where each feature is a farm outline, with the same names as properties.
              Acres are then measured from each outline.
            </p>
            <p className="text-[var(--fg-muted)]">
              A supplier or sourcing region you do not have yet is created. One you already have is used as it is: an import never changes, moves or removes anything already in your account.
            </p>
          </div>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <Label htmlFor={inputId} className="text-[13px] font-medium">File, CSV or GeoJSON, up to 2 MB</Label>
            <input
              id={inputId} type="file" disabled={busy}
              accept=".csv,.geojson,.json,text/csv,application/geo+json,application/json"
              onChange={(e) => { void choose(e); }}
              className="max-w-full text-[13px] file:mr-3 file:rounded-[var(--radius-md)] file:border file:border-[var(--border-strong)] file:bg-transparent file:px-3 file:py-1.5 file:text-[13px] file:text-[var(--fg)]"
            />
          </div>
          {file && <p className="mt-2 break-all text-[12px] text-[var(--fg-muted)]">Chosen: {file.name}</p>}
        </section>

        <div aria-live="polite">
          {step.at === 'checking' && <p className="mt-5 text-[13px] text-[var(--fg-muted)]">Checking your file… Nothing is saved yet.</p>}
          {step.at === 'refused' && <p role="alert" className={`mt-5 ${alertBox}`}>{step.why} Nothing was added.</p>}
          {step.at === 'added' && (
            <div className="mt-5 rounded-[var(--radius-lg)] border border-[var(--border-strong)] px-4 py-3 text-[13px]">
              <p className="font-semibold">Added.</p>
              <p className="mt-1 tabular-nums">
                {plural(step.added.farms, 'farm', 'farms')}, {plural(step.added.suppliers, 'new supplier', 'new suppliers')} and{' '}
                {plural(step.added.regions, 'new sourcing region', 'new sourcing regions')} are now in your account.
              </p>
              <p className="mt-1">
                <a className={link} href="/operations.html">See your suppliers and farms</a>
                {' · '}
                <button type="button" className={link} onClick={startOver}>Add another file</button>
              </p>
            </div>
          )}
          {step.at === 'checked' && step.changed && (
            <p role="alert" className={`mt-5 ${alertBox}`}>
              Nothing was added: something in your account changed since the check, such as a farm added or your plan.
              The rows below are checked again and say what is in the way now.
            </p>
          )}
        </div>

        {result && (
          <section className={`mt-5 ${card}`} aria-labelledby="si-check">
            <h2 id="si-check" className="text-[15px] font-semibold">2. Check what would be added</h2>
            <div className="mt-2"><Summary result={result} /></div>
            <RowsTable result={result} />
            <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
              {result.ready ? (
                <>
                  <Button disabled={busy} onClick={() => { void add(); }}>
                    {step.at === 'adding' ? 'Adding…' : `Add ${plural(result.create.farms, 'farm', 'farms')}`}
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={startOver}>Choose another file</Button>
                </>
              ) : (
                <p className="text-[13px]">
                  Fix the rows marked <span className="font-semibold">Not added</span> in your file, or take them out, then choose the file again.
                  Nothing is added while any row has something to fix, so you never end up with half a file.
                </p>
              )}
            </div>
            <p className="mt-3 max-w-[70ch] text-[12px] text-[var(--fg-muted)]">
              Acres measured from an outline are what the farm covers on the map, and they count toward your plan. Acres written in a file are
              kept as a note and not checked, so they are not the farm's size and do not count.
              New farms are added without fields. Crop greenness is read field by field, so nothing is read from space for a new farm until
              its fields are drawn. A farm with no outline also needs its outline first.
            </p>
          </section>
        )}
      </div>
    </div>
  );
}

export default ImportPage;
