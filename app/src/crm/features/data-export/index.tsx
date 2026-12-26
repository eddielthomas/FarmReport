// /operations.html?view=data-export: account owners download their farms, outlines, readings,
// alerts, the list of their reports, their studio twins and their own satellite builds. Not everything we hold: NOT_INCLUDED says what is not.
// Everyone else in the account sees only "Download your satellite builds" (MyBuilds): each
// person's builds are kept for them alone (owner decision 2026-12-26), and stay theirs to take
// when the studio is switched off. Their top-bar link shows only when they have one (OwnLink).
// Server: api/v1/farm/features/data-export/. Notes: docs/features/data-export.md.
// It only reads. Nothing on this page changes or removes anything.
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Download } from 'lucide-react';
import { ApiError, apiGet } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import type { FeatureUi } from '../registry';
import { MINE, saveFile, type Held, type Saved } from './download';

interface Listing { files: { file: string; total: number }[]; zip: string; limits: { rows: number; megabytes: number } }
interface MineListing { file: string; total: number; limits: { rows: number; megabytes: number } }

// The words for each file the server offers. `first` says which part a cut-off file keeps.
const FILES: Record<string, { title: string; about: string; one: string; many: string; opens: string; first: string }> = {
  'farms.geojson': { title: 'Farms', about: 'The outline of each farm, with its name, crops and area.', one: 'farm', many: 'farms', opens: 'Map file', first: 'the farms you added first' },
  'parcels.geojson': { title: 'Parcels', about: 'The outline of each parcel, with its farm and area.', one: 'parcel', many: 'parcels', opens: 'Map file', first: 'those on the farms you added first' },
  'zones.geojson': { title: 'Zones', about: 'The outline of each zone, with its farm, its area and the settings you chose for it.', one: 'zone', many: 'zones', opens: 'Map file', first: 'those on the farms you added first' },
  'greenness-readings.csv': {
    title: 'Greenness readings', about: 'One row for each satellite pass over each zone: the date, the greenness (NDVI), and whether the reading is counted or held back.',
    one: 'reading', many: 'readings', opens: 'Spreadsheet', first: 'those on the farms you added first',
  },
  'alerts.csv': { title: 'Alerts', about: 'Every alert, open or closed: what it said, when it came, and what was recorded when it was closed.', one: 'alert', many: 'alerts', opens: 'Spreadsheet', first: 'the newest' },
  'reports.csv': { title: 'Reports', about: 'The list of your reports: title, farm, period and date. Not their pages: open a report to read or print it.', one: 'report', many: 'reports', opens: 'Spreadsheet', first: 'the newest' },
  'twins.geojson': {
    title: 'Studio twins', about: 'Everything drawn in the Twin Studio, with its shape, its farm (or none) and the details kept for it.',
    one: 'twin', many: 'twins', opens: 'Map file', first: 'those on the farms you added first, then those on no farm',
  },
  'scan-jobs.csv': {
    title: 'Your satellite builds', about: 'The satellite builds you started from the Twin Studio: name, status, outline and when. Only yours: builds other people started are kept for them alone.',
    one: 'build', many: 'builds', opens: 'Spreadsheet', first: 'the newest',
  },
};
const known = (file: string) => Object.hasOwn(FILES, file);

// What the files do not hold. The same list is in the zip's guide (server rules.mjs NOT_INCLUDED).
const NOT_INCLUDED = [
  'The pages of your reports (only the list of them is here).',
  'Report schedules and report links you shared.',
  'Alert rules for zones, and weather alert settings.',
  'Suppliers and sourcing regions that have no farm (those with farms are named in the farms file).',
  'Livestock farms and pastures, irrigation zones, equipment and other assets, and sensor connections.',
  "Satellite builds started by other people in your account: each person's builds are kept for them alone, so the builds file holds only yours. Each person can download their own from Your data. Who drew or changed each twin.",
  'Action cards with their steps, notes and values, and recommendations.',
  'Readings other than greenness (NDVI), and greenness readings of zones you removed.',
  'Scans, satellite image records, soil and land look-ups, stored forecasts, risk scores, outlooks and other figures worked out from your data.',
  'Supply disruption alerts, stewardship windows, fix checks, partner offers, questions you asked the assistant, feedback you gave, and webhook settings.',
  'The people in your account, email settings, billing and credit history, and the audit log.',
  'Anything newer in Report.Farm that this list does not name.',
];

const REASONS: Record<string, string> = {
  account_owner_required: 'Only an owner of this account can download its data.',
  own_account_only: "You are looking at a customer's account as Report.Farm staff. Only that account's own owners can download its data.",
  tenant_suspended: 'This account is paused, and nothing can be downloaded from it while it is paused. Nothing was changed.',
  export_in_progress: 'A download for this account is already being made. Wait for it to finish, then try again.',
  busy_try_again: 'Report.Farm is making other downloads right now. Nothing was changed. Try again in a minute.',
  no_such_part: 'That part is not there any more: your data changed since the last part. Download this file again from the first part.',
  access_gate_required: 'Your pass to this site has run out. Enter the site passcode again, then try once more.',
  signed_in_person_required: 'Your sign-in does not say who you are, so we cannot tell which builds are yours. Sign out, sign in again, then try once more.',
};
const SIGNED_OUT = 'You are signed out. Reload the page and sign in again, then try once more.';
const reason = (e: unknown) => {
  if (!(e instanceof ApiError)) return null;
  if (Object.hasOwn(REASONS, e.message)) return REASONS[e.message];
  return e.status === 401 ? SIGNED_OUT : null;
};

const n = (x: number) => x.toLocaleString('en-US');
const count = (file: string, x: number) => `${n(x)} ${x === 1 ? FILES[file].one : FILES[file].many}`;
const card = 'min-w-0 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5';
const link = 'underline underline-offset-2 hover:text-[var(--accent)]';

/** The last download: what it was, and how far a file that comes in parts has got. */
interface Last extends Saved { file: string; zip: boolean; part: number; firstTotal: number | null }

/** What the last download was, in words. A file the limit cut off is said to be incomplete. */
function Done({ saved, busy, onNext }: { saved: Last; busy: boolean; onNext: (file: string, part: number) => void }) {
  const held = saved.contents.filter((c) => known(c.file));
  const cut = held.filter((c) => c.cut);
  const one: Held | undefined = saved.zip ? undefined : held[0];
  const inParts = !!one && (one.cut || saved.part > 1);
  const from = one?.first ?? 1;
  const changed = inParts && one && saved.firstTotal !== null && saved.firstTotal !== one.total;
  return (
    <div className="mt-5 rounded-[var(--radius-lg)] border border-[var(--border-strong)] px-4 py-3 text-[13px]">
      <p>
        <span className="break-all font-medium">{saved.name}</span> was sent to your browser. Look for it in your downloads.
        {saved.zip && ' It holds every file below and a short guide to what each column means.'}
        {one && !inParts && (one.included === 0 ? ` You have no ${FILES[one.file].many} yet, so it is empty.` : ` It holds ${count(one.file, one.included)}.`)}
      </p>
      {one && inParts && (
        <div className="mt-2 border-t border-[var(--border)] pt-2">
          <p className="tabular-nums">
            <span className="font-semibold">Part {saved.part}</span> holds {FILES[one.file].many} {n(from)} to {n(from + one.included - 1)} of your {n(one.total)}.{' '}
            {one.cut ? 'There is more: download the next part to go on.' : `This was the last part. With the parts before it, you have all ${count(one.file, one.total)}.`}
          </p>
          {changed && (
            <p className="mt-1 font-semibold text-[var(--risk-high)]">
              Your {FILES[one.file].many} changed while you were downloading the parts: there were {n(saved.firstTotal ?? 0)}, now {n(one.total)}.
              A row may be in two parts or in none. To be sure, download this file again from the first part.
            </p>
          )}
          {one.cut && (
            <Button variant="outline" className="mt-2" disabled={busy} onClick={() => { onNext(one.file, saved.part + 1); }}>
              <Download aria-hidden />Download part {saved.part + 1}
            </Button>
          )}
        </div>
      )}
      {saved.zip && cut.length > 0 && (
        <div className="mt-2 border-t border-[var(--border)] pt-2">
          <p className="font-semibold text-[var(--risk-high)]">Not complete</p>
          <ul className="mt-1 space-y-1">
            {cut.map((c) => (
              <li key={c.file} className="tabular-nums">{FILES[c.file].title}: {n(c.included)} of your {count(c.file, c.total)} are in the zip, {FILES[c.file].first}.</li>
            ))}
          </ul>
          <p className="mt-1 text-[var(--fg-muted)]">
            One file in the zip holds only so much. The rest is still in your account: to get all of it, download that file on its own below. It comes in parts, and this page offers each next part until you have it all.
          </p>
        </div>
      )}
    </div>
  );
}

// --- pure: whether the top-bar link shows (tests/unit/data-export-link.test.mjs) ---
/** Owners and staff always see "Your data". Anyone else only once the count of their own
 *  builds is known and above 0: while it loads, if it fails, or at 0, the link is hidden. */
export function showYourDataLink(x: { owner: boolean; total?: number | null; failed?: boolean }): boolean {
  if (x.owner) return true;
  if (x.failed) return false;
  return typeof x.total === 'number' && x.total > 0;
}
// --- end pure ---

// Asked once per page load at most: the link and the page share this answer.
const mineQuery = {
  queryKey: ['farm', 'data-export', 'mine'],
  queryFn: () => apiGet<MineListing>('/farm/data-export/mine'),
  staleTime: 10 * 60_000,
  retry: false,
} as const;

/** Around the top-bar link: for people who are not owners, only when they have builds to download. */
function OwnLink({ children }: { children: React.ReactNode }) {
  const owner = useHasRole('account:owner');
  const q = useQuery({ ...mineQuery, enabled: !owner });
  const client = useQueryClient();
  // A build just started in the studio: count again so the link shows at once.
  // The event name is BUILD_SAVED in lib/scan-jobs.ts (not imported: that would start its store here).
  React.useEffect(() => {
    if (owner) return undefined;
    const again = () => { void client.invalidateQueries({ queryKey: mineQuery.queryKey }); };
    window.addEventListener('farm:build-saved', again);
    return () => window.removeEventListener('farm:build-saved', again);
  }, [owner, client]);
  return showYourDataLink({ owner, total: q.data?.total, failed: q.isError }) ? <>{children}</> : null;
}

/** For everyone in the account who is not an owner: a file of the builds they started. */
function MyBuilds() {
  const q = useQuery(mineQuery);
  const [busy, setBusy] = React.useState(false);
  const [saved, setSaved] = React.useState<Last | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);
  const file = 'scan-jobs.csv';

  const save = async (part = 1) => {
    if (busy) return;
    const firstTotal = part > 1 && saved ? (saved.firstTotal ?? saved.contents[0]?.total ?? null) : null;
    setBusy(true); setFailed(null);
    if (part === 1) setSaved(null);
    try {
      const got = await saveFile(MINE, part);
      setSaved({ ...got, file, zip: false, part, firstTotal: part === 1 ? (got.contents[0]?.total ?? null) : firstTotal });
    } catch (e) {
      setFailed(reason(e) ?? 'The download did not work. Nothing was changed. Try again in a minute.');
    } finally {
      setBusy(false);
    }
  };

  const total = q.data?.total ?? 0;
  return (
    <>
      <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">
        Downloading the account's farms, readings, alerts and reports is for the account's owners: ask one of them for a copy.
        The satellite builds you started are kept for you alone, so you can download those yourself. Each download is recorded with who made it.
      </p>
      <div aria-live="polite">
        {saved && <Done saved={saved} busy={busy} onNext={(_f, part) => { void save(part); }} />}
        {failed && <p role="alert" className="mt-5 rounded-[var(--radius-lg)] border border-[var(--risk-high)] px-4 py-3 text-[13px] text-[var(--risk-high)]">{failed}</p>}
      </div>
      {q.data && total === 0 && (
        <div className="mt-6"><EmptyNote>There is nothing here for you to download: you have not started any satellite builds.</EmptyNote></div>
      )}
      {(!q.data || total > 0) && (
        <section className={`mt-6 ${card}`} aria-labelledby="de-mine">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <h2 id="de-mine" className="text-[15px] font-semibold">Your satellite builds <span className="text-[12px] font-normal text-[var(--fg-muted)]">Spreadsheet (.csv)</span></h2>
              <p className="mt-0.5 text-[13px] text-[var(--fg-muted)]">The satellite builds you started from the Twin Studio: name, status, outline and when. Only yours: builds other people started are not in it.</p>
              {q.isLoading && <p className="mt-1 text-[13px]">Counting your builds…</p>}
              {q.isError && <p role="alert" className="mt-1 text-[13px] text-[var(--risk-high)]">{reason(q.error) ?? "Couldn't count your builds. Reload the page to try again."}</p>}
              {q.data && <p className="mt-1 text-[13px] tabular-nums">You have {count(file, total)}.</p>}
              {q.data && total > q.data.limits.rows && (
                <p className="mt-1 text-[13px]"><span className="font-semibold">More than one file can hold, so it comes in parts.</span> Part 1 keeps the newest; this page then offers each next part.</p>
              )}
            </div>
            {total > 0 && (
              <Button variant="outline" className="shrink-0 self-start" disabled={busy} onClick={() => { void save(); }}>
                <Download aria-hidden />{busy ? 'Preparing…' : 'Download your satellite builds'}
              </Button>
            )}
          </div>
        </section>
      )}
      <p className="mt-4 max-w-[70ch] text-[12px] text-[var(--fg-muted)]">
        The file opens in Excel, Numbers or Google Sheets; times in it are in UTC. An empty cell means we do not have that value.
      </p>
    </>
  );
}

/** Owners (and staff) get the whole account's download; everyone else their own builds. */
function YourData() {
  const owner = useHasRole('account:owner');
  if (owner) return <DataPage />;
  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[860px] px-5 py-6 sm:px-8">
        <nav className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--accent)]">Farms</a><ChevronRight className="size-3" aria-hidden /><span>Your data</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Your data</h1>
        <MyBuilds />
      </div>
    </div>
  );
}

function DataPage() {
  const q = useQuery({ queryKey: ['farm', 'data-export'], queryFn: () => apiGet<Listing>('/farm/data-export') });
  const [busy, setBusy] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState<Last | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);

  const list = q.data;
  const files = (list?.files ?? []).filter((f) => known(f.file));
  const nothing = !!list && files.every((f) => f.total === 0);

  const save = async (file: string, part = 1) => {
    if (busy) return;
    // The number of rows when part 1 was made, to see whether it changed between parts.
    const firstTotal = part > 1 && saved?.file === file ? (saved.firstTotal ?? saved.contents[0]?.total ?? null) : null;
    setBusy(file); setFailed(null);
    if (part === 1) setSaved(null);
    try {
      const got = await saveFile(file, part);
      setSaved({ ...got, file, zip: file === list?.zip, part, firstTotal: part === 1 ? (got.contents[0]?.total ?? null) : firstTotal });
    } catch (e) {
      setFailed(reason(e) ?? 'The download did not work. Nothing was changed. Try again in a minute.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[860px] px-5 py-6 sm:px-8">
        <nav className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--accent)]">Farms</a><ChevronRight className="size-3" aria-hidden /><span>Your data</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Your data</h1>
        <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">
          Download your farms, parcels and zones, your greenness readings, your alerts and the list of your reports.
          The copy is yours to keep and to use anywhere. It is not everything Report.Farm holds for your account: what is left out is listed at the end of this page.
          Only owners of the account can do this, and each download is recorded with who made it.
        </p>

        <div aria-live="polite">
          {saved && <Done saved={saved} busy={busy !== null} onNext={(file, part) => { void save(file, part); }} />}
          {failed && <p role="alert" className="mt-5 rounded-[var(--radius-lg)] border border-[var(--risk-high)] px-4 py-3 text-[13px] text-[var(--risk-high)]">{failed}</p>}
        </div>

        {q.isLoading && <div className="mt-6"><EmptyNote>Counting what you have…</EmptyNote></div>}
        {q.isError && (
          <p role="alert" className="mt-6 rounded-[var(--radius-lg)] border border-[var(--risk-high)] px-4 py-3 text-[13px] text-[var(--risk-high)]">
            {reason(q.error) ?? "Couldn't check what you have. Reload the page to try again."}
          </p>
        )}
        {nothing && (
          <div className="mt-6">
            <EmptyNote>
              There is nothing to download yet. Once you add a farm, its outlines, readings, alerts and reports will be here.{' '}
              <a className={link} href="/operations.html?view=onboard">Add your first farm</a>
            </EmptyNote>
          </div>
        )}

        {list && !nothing && (
          <>
            <section className={`mt-6 ${card}`} aria-labelledby="de-all">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <h2 id="de-all" className="text-[15px] font-semibold">Everything in one file</h2>
                  <p className="mt-1 text-[13px] text-[var(--fg-muted)]">A zip file with every file below and a short guide to what each column means.</p>
                </div>
                <Button className="shrink-0 self-start sm:self-auto" disabled={busy !== null} onClick={() => { void save(list.zip); }}>
                  <Download aria-hidden />{busy === list.zip ? 'Preparing…' : 'Download everything'}
                </Button>
              </div>
            </section>

            <section className={`mt-4 ${card}`} aria-labelledby="de-each">
              <h2 id="de-each" className="text-[15px] font-semibold">One file at a time</h2>
              <ul className="mt-2 divide-y divide-[var(--border)]">
                {files.map((f) => {
                  const w = FILES[f.file];
                  return (
                    <li key={f.file} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                      <div className="min-w-0">
                        <p className="text-[14px] font-medium">{w.title} <span className="text-[12px] font-normal text-[var(--fg-muted)]">{w.opens} (.{f.file.split('.').pop()})</span></p>
                        <p className="mt-0.5 text-[13px] text-[var(--fg-muted)]">{w.about}</p>
                        <p className="mt-1 text-[13px] tabular-nums">{f.total === 0 ? `No ${w.many} yet.` : `You have ${count(f.file, f.total)}.`}</p>
                        {f.total > list.limits.rows && (
                          <p className="mt-1 text-[13px]">
                            <span className="font-semibold">More than one file can hold, so it comes in parts.</span> Part 1 keeps {w.first}; this page then offers each next part.
                          </p>
                        )}
                      </div>
                      {f.total > 0 && (
                        <Button variant="outline" className="shrink-0 self-start" disabled={busy !== null} onClick={() => { void save(f.file); }}>
                          {busy === f.file ? 'Preparing…' : <>Download<span className="sr-only"> {w.title.toLowerCase()}</span></>}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>

            <p className="mt-4 max-w-[70ch] text-[12px] text-[var(--fg-muted)]">
              Map files open in mapping software such as QGIS. Spreadsheet files open in Excel, Numbers or Google Sheets; times in them are in UTC.
              An empty cell means we do not have that value. One file holds at most {n(list.limits.rows)} rows and about {n(list.limits.megabytes)} MB, and
              a file can stop sooner because of its size. When one stops, it says so, and this page offers the next part.
            </p>
            <section className="mt-4 max-w-[70ch] text-[12px] text-[var(--fg-muted)]" aria-labelledby="de-not">
              <h2 id="de-not" className="font-semibold text-[var(--fg)]">Not in these files</h2>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {NOT_INCLUDED.map((x) => <li key={x}>{x}</li>)}
              </ul>
            </section>
          </>
        )}
      </div>
    </div>
  );
}

const ui: FeatureUi = {
  name: 'data-export',
  // Everyone in the account: owners get every file, the rest their own satellite builds (YourData).
  // The link shows to the rest only when they have builds of their own (OwnLink).
  views: [{ view: 'data-export', View: YourData, nav: { label: 'Your data', icon: Download, order: 800, When: OwnLink } }],
};
export default ui;
