// /operations.html?view=ops-health: is the machinery working? For Report.Farm staff.
//   …&list=<check>&kind=<kind>    the list behind one number
// It only looks. Nothing on this page changes anything.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, ChevronRight } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { EmptyNote } from '@crm/components/farm/Panel';
import type { FeatureUi } from '../registry';
import { CHECKS, figures, isCheck, when, type Check, type CheckId, type Health, type Limits, type Listing, type Row } from './checks';

const HOME = '/operations.html?view=ops-health';
const listHref = (id: CheckId, kind?: string | null) => `${HOME}&list=${id}${kind ? `&kind=${kind}` : ''}`;
const LIST_MAX = 200;   // the most the server gives at once
const card = 'min-w-0 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5';
const link = 'underline underline-offset-2 hover:text-[var(--accent)]';

function Page({ crumb, title, children }: { crumb?: string; title: string; children: React.ReactNode }) {
  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[1200px] px-5 py-6 sm:px-8">
        <nav className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--accent)]">Farms</a><ChevronRight className="size-3" aria-hidden />
          {crumb ? <><a href={HOME} className="hover:text-[var(--accent)]">Health</a><ChevronRight className="size-3" aria-hidden /><span>{crumb}</span></> : <span>Health</span>}
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">{title}</h1>
        {children}
      </div>
    </div>
  );
}

function Checked({ at, busy, again }: { at: string | null; busy: boolean; again: () => void }) {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 text-[13px] text-[var(--fg-muted)]">
      <Button size="sm" variant="outline" disabled={busy} onClick={again}>{busy ? 'Checking…' : 'Check again'}</Button>
      {at && <span className="tabular-nums">Checked {when(at)}</span>}
    </div>
  );
}

const Failed = ({ had }: { had: string | null }) => (
  <p role="alert" className="mt-5 rounded-[var(--radius-lg)] border border-[var(--risk-high)] px-4 py-3 text-[13px] text-[var(--risk-high)]">
    The checks could not be read just now. Press "Check again". If it keeps failing, the service itself is in trouble.
    {had && ` What you see below is from ${when(had)} and may be out of date.`}
  </p>
);

/** Rows of one check, in a box that scrolls sideways by itself on a narrow screen. */
function Rows({ id, rows }: { id: CheckId; rows: Row[] }) {
  const { head, cells } = CHECKS[id];
  return (
    <div className="mt-3 overflow-x-auto rounded-[var(--radius-lg)] border border-[var(--border)]">
      <table className="w-full min-w-[640px] border-collapse text-left text-[13px]">
        <thead>
          <tr className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]">
            {head.map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-[var(--border)] align-top">
              {cells(r).map((cell, n) => <td key={n} className="break-words px-3 py-2 tabular-nums">{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CheckCard({ c, limits }: { c: Check; limits: Limits }) {
  if (!isCheck(c.id)) return null;   // a check newer than this page
  const id = c.id; const words = CHECKS[id];
  const bad = !c.unavailable && c.wrong.length > 0;
  const total = c.unavailable ? 0 : Object.values(c.counts).reduce((a, n) => a + n, 0);
  return (
    <section className={card} aria-labelledby={`check-${id}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id={`check-${id}`} className="text-[15px] font-semibold">{words.title}</h2>
        <span className={`text-[13px] font-medium ${c.unavailable || bad ? 'text-[var(--risk-high)]' : 'text-[var(--fg-muted)]'}`}>
          {c.unavailable ? 'Not checked' : bad ? 'Needs a look' : 'Nothing wrong'}
        </span>
      </div>
      <p className="mt-1 text-[12px] text-[var(--fg-muted)]">{words.about(limits)}</p>
      {c.unavailable ? (
        <p role="alert" className="mt-3 text-[13px] text-[var(--risk-high)]">
          This check could not be run, so nobody knows how this part is doing. The server log says why. Press "Check again" once it is put right.
        </p>
      ) : (
        <>
          <dl className="mt-3">
            {figures(id, c, limits).map((f) => {
              const wrong = c.wrong.includes(f.key);
              return (
                <div key={f.key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-t border-[var(--border)] py-2 text-[13px]">
                  <dt className="min-w-0 text-[var(--fg-muted)]">{f.label}</dt>
                  <dd className={`ml-auto text-right tabular-nums ${wrong ? 'font-semibold text-[var(--risk-high)]' : 'text-[var(--fg)]'}`}>
                    {f.kind && f.count > 0 ? <a className={link} href={listHref(id, f.kind)} aria-label={`${f.label}: ${f.value}. Open the list.`}>{f.value}</a> : f.value}
                    {wrong && <span className="block text-[12px] font-normal">Needs a look</span>}
                  </dd>
                </div>
              );
            })}
          </dl>
          {c.rows.length > 0 && <Rows id={id} rows={c.rows} />}
          {total > c.rows.length && <p className="mt-2 text-[13px]"><a className={link} href={listHref(id)}>See all {total.toLocaleString('en-US')}</a></p>}
        </>
      )}
    </section>
  );
}

function Verdict({ h }: { h: Health }) {
  const n = h.sections.length;
  const clear = h.wrong === 0 && h.unchecked === 0;
  return (
    <p role="status" className={`mt-5 rounded-[var(--radius-lg)] border px-4 py-3 text-[14px] ${clear ? 'border-[var(--border-strong)]' : 'border-[var(--risk-high)]'}`}>
      {clear && <><strong>Nothing wrong.</strong> All {n} checks ran and found nothing that needs you.</>}
      {h.wrong > 0 && <><strong>{h.wrong === 1 ? 'One check needs' : `${h.wrong} of ${n} checks need`} a look.</strong> Each is marked below. </>}
      {h.unchecked > 0 && <>{h.unchecked === 1 ? 'One check' : `${h.unchecked} checks`} could not be run, so this page cannot say that all is well.</>}
    </p>
  );
}

function Overview() {
  const q = useQuery({ queryKey: ['farm', 'ops-health'], queryFn: () => apiGet<Health>('/farm/ops-health'), refetchInterval: 60_000 });
  return (
    <Page title="Health">
      <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">
        Whether the machinery is working, across every customer. This page only looks: nothing here retries, repairs or changes anything.
      </p>
      <Checked at={q.data?.checked_at ?? null} busy={q.isFetching} again={() => { void q.refetch(); }} />
      {q.isLoading && <div className="mt-5"><EmptyNote>Running the checks…</EmptyNote></div>}
      {q.isError && <Failed had={q.data?.checked_at ?? null} />}
      {q.data && (
        <>
          <Verdict h={q.data} />
          <div className="mt-5 grid grid-cols-1 gap-5 xl:grid-cols-2">
            {q.data.sections.map((c) => <CheckCard key={c.id} c={c} limits={q.data.limits} />)}
          </div>
        </>
      )}
    </Page>
  );
}

function ListPage({ id, kind }: { id: CheckId; kind: string | null }) {
  const words = CHECKS[id];
  const q = useQuery({
    queryKey: ['farm', 'ops-health', id, kind],
    queryFn: () => apiGet<Listing>(`/farm/ops-health/${id}?limit=${LIST_MAX}${kind ? `&kind=${encodeURIComponent(kind)}` : ''}`),
  });
  const d = q.data;
  const tab = (k: string | null, label: string, n: number) => (
    <li key={k ?? 'all'}>
      {k === kind ? <span className="font-semibold" aria-current="page">{label} ({n.toLocaleString('en-US')})</span>
        : <a className={link} href={listHref(id, k)}>{label} ({n.toLocaleString('en-US')})</a>}
    </li>
  );
  return (
    <Page crumb={words.title} title={words.title}>
      {d && <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">{words.about(d.limits)}</p>}
      <Checked at={d?.checked_at ?? null} busy={q.isFetching} again={() => { void q.refetch(); }} />
      {q.isLoading && <div className="mt-5"><EmptyNote>Reading the list…</EmptyNote></div>}
      {q.isError && <Failed had={d?.checked_at ?? null} />}
      {d && (
        <section className={`mt-5 ${card}`}>
          <ul className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]" aria-label="Which rows to list">
            {tab(null, 'Everything', Object.values(d.counts).reduce((a, n) => a + n, 0))}
            {Object.entries(words.kinds).map(([k, label]) => tab(k, label(d.limits), d.counts[k] ?? 0))}
          </ul>
          {d.rows.length === 0
            ? <div className="mt-4"><EmptyNote>Nothing is in this list now. If a number sent you here, it has been put right since. <a className={link} href={HOME}>Back to all checks</a></EmptyNote></div>
            : <Rows id={id} rows={d.rows} />}
          {d.total > d.rows.length && (
            <p className="mt-2 text-[13px] text-[var(--fg-muted)]">Showing the first {d.rows.length.toLocaleString('en-US')} of {d.total.toLocaleString('en-US')}. The rest are not listed here.</p>
          )}
        </section>
      )}
    </Page>
  );
}

function HealthPage() {
  const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  const list = params.get('list'); const kind = params.get('kind');
  if (!isCheck(list)) return <Overview />;
  return <ListPage id={list} kind={kind && Object.hasOwn(CHECKS[list].kinds, kind) ? kind : null} />;
}

const ui: FeatureUi = {
  name: 'ops-health',
  views: [{ view: 'ops-health', roles: ['platform:admin'], View: HealthPage, nav: { label: 'Health', icon: Activity, order: 900 } }],
};
export default ui;
