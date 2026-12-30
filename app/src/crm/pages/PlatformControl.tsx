// /tenants.html?view=platform: the operator's control page. Switch features, scans and
// reports on and off, record the evidence each one needs, and edit draft plans.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Circle, Search } from 'lucide-react';
import { ApiError, api, apiGet } from '@crm/lib/api';
import { CATALOGUE_KEY, UNIT_LABEL } from '@crm/lib/catalogue';

type State = 'planned' | 'testing' | 'on' | 'paused' | 'retired';
interface Cap {
  id: string; kind: 'feature' | 'scan' | 'report'; name: string; summary: string; state: State; built: boolean;
  depends_on: string[]; credits: number | null; unit: string | null; limits_text: string; blockers: string[];
  checks: { gate: string; evidence: string; cost_usd: number | null; at: string }[];
  testers: { id: string; customer: string; farm: string | null }[];
  interest: number; interested_customers: number; credits_30d: number;
  runs: { runs: number; failed: number; median_seconds: number | null; last_at: string } | null;
}
type Json = number | string | boolean | null | Json[] | { [k: string]: Json };
interface Plan { id: string; plan_key: string; version: number; status: 'draft' | 'approved' | 'superseded'; name: string; audience: string; price: Json; limits: Json; credits: Json; capabilities: string[]; included: string[]; notes?: Record<string, string>; subscribers: number; stripe_prices: Record<string, string> }
interface Pack { id: string; pack_key: string; version: number; status: 'draft' | 'approved' | 'superseded'; name: string; credits: number; usd: string; stripe_price: string | null }
interface Data {
  capabilities: Cap[]; plans: Plan[]; packs: Pack[];
  events: { id: string; from_state: State; to_state: State; reason: string; at: string; by: string | null }[];
  customers: { slug: string; name: string; farms: { id: string; name: string }[] }[];
  alert_emails?: AlertEmail[];
}
interface AlertEmail { kind: string; capability_id: string; emails: boolean; reason: string; updated_at: string; by: string | null }

const LABEL: Record<State, string> = { planned: 'Planned', testing: 'Testing', on: 'On', paused: 'Paused', retired: 'Retired' };
const GATES: [string, string, string][] = [
  ['tests', 'Automated tests pass', 'Which tests, and when'],
  ['real_run', 'It has run on real farms', 'Which farms, and what you saw'],
  ['limits', 'You approve the wording of its limits', 'Who approved it'],
  ['cost', 'Its cost per run is measured', 'How it was measured'],
];
const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const btn = 'inline-flex h-8 items-center justify-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-strong)] px-3 text-[12px] font-medium text-[var(--fg)] hover:bg-[var(--surface-sunken)] disabled:opacity-45 disabled:hover:bg-transparent';
const primary = 'inline-flex h-8 items-center justify-center rounded-[var(--radius-md)] bg-[var(--accent)] px-3 text-[12px] font-semibold text-[var(--fg-on-accent)] disabled:opacity-45';
const field = 'h-8 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--fg)]';

const ERRORS: Record<string, string> = {
  reason_required: 'Say why, so the record makes sense later.',
  pause_it_first: 'Pause it before changing this.',
  write_the_limits_first: 'Write the limits first, then approve them.',
  unknown_or_already_testing: 'That farm is already testing this.',
  approved_plans_are_fixed: 'Approved plans cannot change. Start a new draft.',
  confirm_with_plan_name: 'Type the plan name exactly to approve it.',
  draft_already_exists: 'This plan already has a draft.',
  stripe_prices_not_ready: 'It cannot be sold yet: its Stripe prices are missing or do not charge exactly these amounts. Run the Stripe setup script (prices), then approve.',
  stripe_prices_do_not_match: 'Those Stripe prices do not charge exactly what this draft says.',
  price_already_used: 'That Stripe price already sells another version. Each version needs prices of its own.',
  changed_while_checking: 'It changed while Stripe was being checked. Try again.',
  price_shape_unknown: 'This price has a shape that cannot be sold through checkout.',
  stripe_not_configured: 'Payments are not connected (STRIPE_SECRET_KEY).',
  stripe_error: 'Stripe did not answer. Try again in a minute.',
};

function useSave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method = 'PUT', body }: { path: string; method?: string; body?: unknown }) => api(path, { method, body: body as BodyInit }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['platform'] }); void qc.invalidateQueries({ queryKey: CATALOGUE_KEY }); },
  });
}
function Failure({ error }: { error: unknown }) {
  if (!error) return null;
  const code = (error as ApiError).message;
  const detail = (error as ApiError).detail;
  return <p role="alert" className="text-[12px] text-[var(--risk-high)]">{ERRORS[code] ?? `That didn't save (${code}).`}{detail ? ` ${detail}.` : ''}</p>;
}

export function PlatformControl() {
  const q = useQuery({ queryKey: ['platform'], queryFn: () => apiGet<Data>('/platform/catalogue') });
  const [tab, setTab] = React.useState<'catalogue' | 'plans'>('catalogue');
  const [find, setFind] = React.useState('');
  const [show, setShow] = React.useState<'all' | State | 'ready'>('all');
  const [open, setOpen] = React.useState<string | null>(null);

  const caps = q.data?.capabilities ?? [];
  const ready = (c: Cap) => c.state !== 'on' && c.built && c.blockers.length === 0;
  const shown = caps.filter((c) => (show === 'all' || (show === 'ready' ? ready(c) : c.state === show))
    && `${c.name} ${c.id}`.toLowerCase().includes(find.toLowerCase()));

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[1100px] px-4 py-6 sm:px-8">
        <h1 className="font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Platform control</h1>
        <p className="mt-1 text-[13px] text-[var(--fg-muted)]">Switch things on as they become ready. Customers see the change within a minute.</p>
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {(['catalogue', 'plans'] as const).map((t) => (
            <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}
              className={`h-8 rounded-full px-4 text-[13px] font-medium ${tab === t ? 'bg-[var(--fg)] text-[var(--bg)]' : 'text-[var(--fg-muted)] hover:text-[var(--fg)]'}`}>
              {t === 'catalogue' ? 'Features, scans and reports' : 'Plans and prices'}
            </button>
          ))}
        </div>

        {q.isLoading && <p className="mt-8 text-[13px] text-[var(--fg-muted)]">Loading…</p>}
        {q.isError && <p role="alert" className="mt-8 text-[13px] text-[var(--risk-high)]">Couldn't load the catalogue. Reload the page to try again.</p>}

        {q.data && tab === 'catalogue' && (
          <>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <label className="relative w-full sm:w-64">
                <span className="sr-only">Find by name</span>
                <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-[var(--fg-subtle)]" />
                <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find by name" className={`${field} pl-8`} />
              </label>
              {(['all', 'on', 'testing', 'ready', 'paused', 'planned'] as const).map((s) => (
                <button key={s} type="button" aria-pressed={show === s} onClick={() => setShow(s)}
                  className={`h-8 rounded-full border px-3 text-[12px] ${show === s ? 'border-[var(--accent)] text-[var(--fg)]' : 'border-[var(--border)] text-[var(--fg-muted)]'}`}>
                  {s === 'all' ? 'All' : s === 'ready' ? 'Ready to switch on' : LABEL[s]}{' '}
                  <span className="tabular-nums">{caps.filter((c) => (s === 'all' ? true : s === 'ready' ? ready(c) : c.state === s)).length}</span>
                </button>
              ))}
            </div>
            {shown.length === 0 && <p className="mt-8 text-[13px] text-[var(--fg-muted)]">Nothing matches.</p>}
            {(['scan', 'feature', 'report'] as const).map((kind) => {
              const rows = shown.filter((c) => c.kind === kind);
              return rows.length > 0 && (
                <section key={kind} className="mt-6">
                  <h2 className="text-[15px] font-semibold">{kind === 'scan' ? 'Scans' : kind === 'feature' ? 'Features' : 'Reports'}</h2>
                  <ul className="mt-2 overflow-hidden rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)]">
                    {rows.map((c) => (
                      <li key={c.id} className="border-t border-[var(--border)] first:border-t-0">
                        <button type="button" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}
                          className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-0.5 px-4 py-3 text-left hover:bg-[var(--surface-sunken)]/50 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_5rem]">
                          <span className="min-w-0 text-[14px] font-medium">{c.name}</span>
                          <span className="order-last col-span-2 min-w-0 text-[12px] text-[var(--fg-muted)] sm:order-none sm:col-span-1">
                            {c.state === 'on' ? (c.runs ? `${c.runs.runs} runs in 30 days, ${c.runs.failed} failed` : 'Switched on')
                              : c.blockers.length ? `${c.blockers[0]}${c.blockers.length > 1 ? `, and ${c.blockers.length - 1} more` : ''}` : 'Ready to switch on'}
                            {c.interest > 0 && ` · ${c.interest} waiting`}
                          </span>
                          <StateTag state={c.state} />
                        </button>
                        {open === c.id && <Detail cap={c} data={q.data} />}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </>
        )}
        {q.data && tab === 'plans' && <Plans data={q.data} />}
      </div>
    </div>
  );
}

function StateTag({ state }: { state: State }) {
  const tint = state === 'on' ? 'var(--risk-healthy)' : state === 'testing' ? 'var(--accent)' : 'var(--fg-subtle)';
  return (
    <span className="inline-flex items-center gap-1.5 justify-self-end text-[12px] font-medium">
      <span aria-hidden className="size-2 rounded-full" style={state === 'planned' ? { border: `1.5px solid ${tint}` } : { background: tint }} />{LABEL[state]}
    </span>
  );
}

function Detail({ cap, data }: { cap: Cap; data: Data }) {
  const move = useSave();
  const [reason, setReason] = React.useState('');
  const go = (state: State) => move.mutate({ path: `/platform/capabilities/${cap.id}/state`, method: 'POST', body: { state, reason } }, { onSuccess: () => setReason('') });
  const history = data.events.filter((e) => e.id === cap.id).slice(0, 5);
  const moves: [State, string][] = cap.state === 'on' ? [['paused', 'Pause']]
    : [['on', 'Switch on'], ...(cap.state === 'testing' ? [['paused', 'Pause']] : [['testing', 'Start testing']]) as [State, string][], ...(cap.state !== 'planned' ? [['planned', 'Back to planned']] as [State, string][] : [])];
  return (
    <div className="space-y-6 border-t border-[var(--border)] bg-[var(--surface-sunken)]/35 px-4 py-5">
      <p className="max-w-[70ch] text-[13px] text-[var(--fg-muted)]">{cap.summary}</p>

      {cap.state !== 'on' && cap.blockers.length > 0 && (
        <div>
          <h3 className="text-[13px] font-semibold">Before it can be switched on</h3>
          <ul className="mt-1.5 space-y-1 text-[13px]">
            {cap.blockers.map((b) => <li key={b} className="flex gap-2"><Circle aria-hidden className="mt-1 size-3 shrink-0 text-[var(--fg-subtle)]" />{b}</li>)}
          </ul>
        </div>
      )}

      {cap.built && (
        <form onSubmit={(e) => e.preventDefault()} className="space-y-2">
          <label className="block max-w-[520px] text-[12px] text-[var(--fg-muted)]">Reason for the change
            <input value={reason} onChange={(e) => setReason(e.target.value)} className={`${field} mt-1`} />
          </label>
          <div className="flex flex-wrap gap-2">
            {moves.map(([to, label]) => (
              <button key={to} type="button" onClick={() => go(to)} className={to === 'on' ? primary : btn}
                disabled={move.isPending || !reason.trim() || (to === 'on' && cap.blockers.length > 0)}>{label}</button>
            ))}
          </div>
          <Failure error={move.error} />
        </form>
      )}

      {cap.built && <Checks cap={cap} />}
      {(data.alert_emails ?? []).some((a) => a.capability_id === cap.id) && <AlertEmails list={(data.alert_emails ?? []).filter((a) => a.capability_id === cap.id)} />}
      <Settings key={`${cap.credits}|${cap.unit}|${cap.limits_text}`} cap={cap} />
      {cap.built && cap.state !== 'on' && <Testers cap={cap} data={data} />}

      {(cap.runs || cap.credits_30d > 0) && (
        <p className="text-[12px] tabular-nums text-[var(--fg-muted)]">
          Last 30 days: {cap.runs ? `${cap.runs.runs} runs, ${cap.runs.failed} failed` : 'no scheduled runs'}
          {cap.runs?.median_seconds != null && `, usually ${Math.round(cap.runs.median_seconds)} seconds each`}, {cap.credits_30d.toLocaleString()} credits of work.
        </p>
      )}
      {history.length > 0 && (
        <div>
          <h3 className="text-[13px] font-semibold">History</h3>
          <ul className="mt-1.5 space-y-1 text-[12px] text-[var(--fg-muted)]">
            {history.map((e) => <li key={e.at}>{when(e.at)}: {LABEL[e.from_state]} to {LABEL[e.to_state]}. {e.reason}{e.by && ` (${e.by})`}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

// Alerts of these kinds always show on screen; this decides whether new ones are emailed too.
function AlertEmails({ list }: { list: AlertEmail[] }) {
  return (
    <div>
      <h3 className="text-[13px] font-semibold">Alert emails</h3>
      <p className="mt-0.5 max-w-[70ch] text-[12px] text-[var(--fg-muted)]">Its alerts always show on screen. While emails are off, nobody is emailed about them; switching on does not send the ones already raised.</p>
      <ul className="mt-2 space-y-3">{list.map((a) => <AlertEmailRow key={a.kind} a={a} />)}</ul>
    </div>
  );
}
function AlertEmailRow({ a }: { a: AlertEmail }) {
  const save = useSave();
  const [reason, setReason] = React.useState('');
  return (
    <li className="text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium">{a.kind}</span>
        <span className="text-[12px] text-[var(--fg-muted)]">{a.emails ? 'Emailed' : 'Screen only'}</span>
      </div>
      {a.reason && <p className="text-[12px] text-[var(--fg-muted)]">{a.reason}{a.by && ` (${a.by})`} {when(a.updated_at)}</p>}
      <form className="mt-2 flex max-w-[620px] flex-wrap items-end gap-2" onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ path: `/platform/alert-emails/${a.kind}`, body: { emails: !a.emails, reason } }, { onSuccess: () => setReason('') });
      }}>
        <label className="min-w-[200px] flex-1 text-[12px] text-[var(--fg-muted)]">Reason for the change<input value={reason} onChange={(e) => setReason(e.target.value)} className={`${field} mt-1`} /></label>
        <button type="submit" className={a.emails ? btn : primary} disabled={save.isPending || !reason.trim()}>{a.emails ? 'Stop emails' : 'Start emails'}</button>
      </form>
      <Failure error={save.error} />
    </li>
  );
}

function Checks({ cap }: { cap: Cap }) {
  const needed = GATES.filter(([g]) => g !== 'cost' || (cap.kind !== 'feature' && (cap.credits ?? 0) > 0));
  return (
    <div>
      <h3 className="text-[13px] font-semibold">Evidence</h3>
      <ul className="mt-2 space-y-3">
        {needed.map(([gate, label, hint]) => <CheckRow key={gate} cap={cap} gate={gate} label={label} hint={hint} />)}
      </ul>
    </div>
  );
}
function CheckRow({ cap, gate, label, hint }: { cap: Cap; gate: string; label: string; hint: string }) {
  const done = cap.checks.find((c) => c.gate === gate);
  const save = useSave();
  const [edit, setEdit] = React.useState(false);
  const [evidence, setEvidence] = React.useState('');
  const [cost, setCost] = React.useState('');
  const path = `/platform/capabilities/${cap.id}/checks/${gate}`;
  return (
    <li className="text-[13px]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {done ? <Check aria-label="Recorded" className="size-4 text-[var(--risk-healthy)]" /> : <Circle aria-label="Not recorded" className="size-4 text-[var(--fg-subtle)]" />}
        <span className="font-medium">{label}</span>
        {!edit && <button type="button" onClick={() => setEdit(true)} className="text-[12px] text-[var(--accent)] hover:underline">{done ? 'Replace' : 'Record'}</button>}
        {done && cap.state !== 'on' && <button type="button" onClick={() => save.mutate({ path, method: 'DELETE' })} className="text-[12px] text-[var(--fg-muted)] hover:underline">Remove</button>}
      </div>
      {done && <p className="ml-7 text-[12px] text-[var(--fg-muted)]">{done.evidence}{done.cost_usd != null && ` $${Number(done.cost_usd).toFixed(2)} each.`} {when(done.at)}</p>}
      {edit && (
        <form className="ml-7 mt-2 flex max-w-[620px] flex-wrap items-end gap-2" onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ path, body: { evidence, ...(gate === 'cost' ? { cost_usd: Number(cost) } : {}) } }, { onSuccess: () => { setEdit(false); setEvidence(''); setCost(''); } });
        }}>
          <label className="min-w-[200px] flex-1 text-[12px] text-[var(--fg-muted)]">{hint}<input autoFocus value={evidence} onChange={(e) => setEvidence(e.target.value)} className={`${field} mt-1`} /></label>
          {gate === 'cost' && <label className="w-28 text-[12px] text-[var(--fg-muted)]">Cost, dollars<input type="number" min="0" step="0.001" value={cost} onChange={(e) => setCost(e.target.value)} className={`${field} mt-1`} /></label>}
          <button type="submit" className={primary} disabled={save.isPending || !evidence.trim() || (gate === 'cost' && cost === '')}>Save</button>
          <button type="button" className={btn} onClick={() => setEdit(false)}>Cancel</button>
        </form>
      )}
      <div className="ml-7"><Failure error={save.error} /></div>
    </li>
  );
}

function Settings({ cap }: { cap: Cap }) {
  const save = useSave();
  const [credits, setCredits] = React.useState(cap.credits === null ? '' : String(cap.credits));
  const [unit, setUnit] = React.useState(cap.unit ?? 'each');
  const [limits, setLimits] = React.useState(cap.limits_text);
  const priced = cap.kind !== 'feature';
  const body = { limits_text: limits, ...(priced ? { credits: credits === '' ? null : Number(credits), unit } : {}) };
  return (
    <form className="max-w-[620px] space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: `/platform/capabilities/${cap.id}`, body }); }}>
      <h3 className="text-[13px] font-semibold">Wording{priced && ' and price'}</h3>
      <label className="block text-[12px] text-[var(--fg-muted)]">What it cannot do, as customers will read it
        <textarea value={limits} onChange={(e) => setLimits(e.target.value)} rows={3} className={`${field} mt-1 h-auto py-2`} />
      </label>
      {priced && (
        <div className="flex flex-wrap gap-3">
          <label className="w-32 text-[12px] text-[var(--fg-muted)]">Credits<input type="number" min="0" step="1" value={credits} onChange={(e) => setCredits(e.target.value)} placeholder="Not set" className={`${field} mt-1`} /></label>
          <label className="w-60 text-[12px] text-[var(--fg-muted)]">Charged<select value={unit} onChange={(e) => setUnit(e.target.value)} className={`${field} mt-1`}>{Object.entries(UNIT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        </div>
      )}
      <div className="flex items-center gap-3"><button type="submit" className={btn} disabled={save.isPending}>Save</button>{save.isSuccess && <span role="status" className="text-[12px] text-[var(--fg-muted)]">Saved</span>}</div>
      <Failure error={save.error} />
    </form>
  );
}

function Testers({ cap, data }: { cap: Cap; data: Data }) {
  const save = useSave();
  const [tenant, setTenant] = React.useState('');
  const [farm, setFarm] = React.useState('');
  const farms = data.customers.find((c) => c.slug === tenant)?.farms ?? [];
  return (
    <div>
      <h3 className="text-[13px] font-semibold">Who can use it while testing</h3>
      {cap.testers.length === 0 ? <p className="mt-1 text-[12px] text-[var(--fg-muted)]">Nobody yet.</p> : (
        <ul className="mt-1.5 space-y-1 text-[13px]">
          {cap.testers.map((t) => (
            <li key={t.id} className="flex items-center gap-3">{t.customer}, {t.farm ?? 'all farms'}
              <button type="button" onClick={() => save.mutate({ path: `/platform/testers/${t.id}`, method: 'DELETE' })} className="text-[12px] text-[var(--fg-muted)] hover:underline">Remove</button></li>
          ))}
        </ul>
      )}
      <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: `/platform/capabilities/${cap.id}/testers`, method: 'POST', body: { tenant, farm_id: farm || null } }); }}>
        <label className="w-52 text-[12px] text-[var(--fg-muted)]">Customer<select value={tenant} onChange={(e) => { setTenant(e.target.value); setFarm(''); }} className={`${field} mt-1`}><option value="">Choose</option>{data.customers.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</select></label>
        <label className="w-52 text-[12px] text-[var(--fg-muted)]">Farm<select value={farm} onChange={(e) => setFarm(e.target.value)} disabled={!tenant} className={`${field} mt-1`}><option value="">All farms</option>{farms.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
        <button type="submit" className={btn} disabled={!tenant || save.isPending}>Add</button>
      </form>
      <Failure error={save.error} />
    </div>
  );
}

// --- plans ---------------------------------------------------------------------------
const NAMES: Record<string, string> = {
  monthly: 'Monthly price, $', yearly: 'Yearly price, $', yearly_per_acre: 'Per acre a year, $', yearly_minimum: 'Yearly minimum, $',
  yearly_per_supplier_farm: 'Per supplier farm a year, $', first_farms: 'Farms at that price', yearly_per_farm_after: 'Each farm after that, $',
  free_days: 'Free days', up_to: 'Up to, acres', credits: 'Credits a month', farms: 'Farms', zones: 'Zones', users: 'Users',
  farm_acres: 'Acres', zone_acres: 'Acres measured', history_years: 'Years of history', once: 'Credits, once', per_month: 'Credits a month',
  per_acre_year: 'Credits an acre a year', month_minimum: 'Minimum credits a month', per_supplier_farm_year: 'Credits a supplier farm a year',
};
// Every number inside a setting, as [path, label, value].
function numbers(v: Json, path: (string | number)[] = []): [(string | number)[], string, number][] {
  if (typeof v === 'number') { const k = path.at(-1); return [[path, NAMES[String(k)] ?? String(k), v]]; }
  if (Array.isArray(v)) return v.flatMap((x, i) => numbers(x, [...path, i]).map(([p, l, n]) => [p, `Size ${i + 1}: ${l}`, n] as [(string | number)[], string, number]));
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => numbers(x, [...path, k]));
  return [];
}
function withNumber(v: Json, [head, ...rest]: (string | number)[], n: number): Json {
  if (head === undefined) return n;
  if (Array.isArray(v)) return v.map((x, i) => (i === head ? withNumber(x, rest, n) : x));
  return { ...(v as { [k: string]: Json }), [head]: withNumber((v as { [k: string]: Json })[head], rest, n) };
}

function Plans({ data }: { data: Data }) {
  return (
    <div className="mt-5 space-y-4">
      <p className="max-w-[70ch] text-[13px] text-[var(--fg-muted)]">Drafts can be edited and charge nothing. Approving a plan puts it on sale and starts charging its credits. Customers keep the version they bought.</p>
      {data.plans.filter((p) => p.status !== 'superseded').map((p) => <PlanCard key={p.id + JSON.stringify([p.price, p.limits, p.credits, p.capabilities, p.included])} plan={p} data={data} />)}
      <Packs packs={data.packs.filter((k) => k.status !== 'superseded')} />
    </div>
  );
}

// Credit packs: approved like plans, each through its own Stripe price (docs/core/pay-sell.md).
function Packs({ packs }: { packs: Pack[] }) {
  return (
    <section className="rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5">
      <h2 className="text-[16px] font-semibold">Credit packs</h2>
      <p className="mt-0.5 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">Bought credits expire 12 months after purchase. A pack is sold only once approved, with a Stripe price that charges exactly its amount; the Stripe setup script (prices) makes and links those prices for drafts.</p>
      {packs.length === 0 ? <p className="mt-3 text-[13px] text-[var(--fg-muted)]">No packs.</p>
        : <ul className="mt-3 space-y-3">{packs.map((k) => <PackRow key={k.id} pack={k} />)}</ul>}
    </section>
  );
}
function PackRow({ pack }: { pack: Pack }) {
  const act = useSave();
  const [confirm, setConfirm] = React.useState('');
  const draft = pack.status === 'draft';
  return (
    <li className="border-t border-[var(--border)] pt-3">
      <div className="text-[13px]"><span className="font-semibold">{pack.name}</span>, ${Number(pack.usd).toLocaleString('en-US', { minimumFractionDigits: 2 })}. Version {pack.version}, {draft ? 'draft' : 'on sale'}. {pack.stripe_price ? 'Stripe price linked.' : 'No Stripe price linked yet.'}</div>
      {draft ? (
        <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); act.mutate({ path: `/platform/packs/${pack.id}/approve`, method: 'POST', body: { confirm } }); }}>
          <label className="w-64 text-[12px] text-[var(--fg-muted)]">Type “{pack.name}” to put it on sale<input value={confirm} onChange={(e) => setConfirm(e.target.value)} className={`${field} mt-1`} /></label>
          <button type="submit" className={primary} disabled={confirm !== pack.name || act.isPending}>Approve pack</button>
        </form>
      ) : <button type="button" className={`${btn} mt-2`} disabled={act.isPending} onClick={() => act.mutate({ path: `/platform/packs/${pack.id}/draft`, method: 'POST' })}>Start a new draft</button>}
      <Failure error={act.error} />
    </li>
  );
}
function PlanCard({ plan, data }: { plan: Plan; data: Data }) {
  const save = useSave(); const other = useSave();
  const [v, setV] = React.useState({ price: plan.price, limits: plan.limits, credits: plan.credits });
  const [caps, setCaps] = React.useState(() => new Set(plan.capabilities));
  const [free, setFree] = React.useState(() => new Set(plan.included));
  const priced = data.capabilities.filter((c) => caps.has(c.id) && (c.credits ?? 0) > 0);
  const [confirm, setConfirm] = React.useState('');
  const draft = plan.status === 'draft';
  const on = plan.capabilities.filter((id) => data.capabilities.find((c) => c.id === id)?.state === 'on').length;
  return (
    <section className="rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[16px] font-semibold">{plan.name}</h2>
        <span className="text-[12px] text-[var(--fg-muted)]">Version {plan.version}, {draft ? 'draft' : 'on sale'}, {plan.subscribers} subscribers</span>
      </div>
      <p className="mt-0.5 text-[13px] text-[var(--fg-muted)]">{plan.audience}. {on} of the {plan.capabilities.length} things it includes are switched on.</p>
      <p className="mt-0.5 text-[12px] text-[var(--fg-muted)]">{Object.keys(plan.stripe_prices ?? {}).length ? `Stripe prices linked: ${Object.keys(plan.stripe_prices).join(', ')}.` : 'No Stripe prices linked.'}</p>
      <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ path: `/platform/plans/${plan.id}`, body: { ...v, capabilities: [...caps], included: [...free].filter((id) => caps.has(id)) } }); }}>
        {(['price', 'limits', 'credits'] as const).map((k) => numbers(v[k]).length > 0 && (
          <fieldset key={k} disabled={!draft}>
            <legend className="text-[12px] font-medium">{k === 'price' ? 'Price' : k === 'limits' ? 'Limits' : 'Credits included'}</legend>
            <div className="mt-1.5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {numbers(v[k]).map(([path, label, n]) => (
                <label key={path.join('.')} className="text-[12px] text-[var(--fg-muted)]">{label}
                  <input type="number" min="0" step="any" value={n} onChange={(e) => setV({ ...v, [k]: withNumber(v[k], path, Number(e.target.value)) })} className={`${field} mt-1 tabular-nums disabled:opacity-60`} />
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        <details>
          <summary className="cursor-pointer text-[12px] font-medium">What it includes ({caps.size})</summary>
          <fieldset disabled={!draft} className="mt-2 grid gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
            <legend className="sr-only">What {plan.name} includes</legend>
            {data.capabilities.map((c) => (
              <label key={c.id} className="flex items-center gap-2 text-[13px]">
                <input type="checkbox" checked={caps.has(c.id)} onChange={() => setCaps((s) => { const n = new Set(s); if (!n.delete(c.id)) n.add(c.id); return n; })} />{c.name}
                {plan.notes?.[c.id] && <span className="text-[12px] text-[var(--fg-muted)]">({plan.notes[c.id]})</span>}
              </label>
            ))}
          </fieldset>
        </details>
        {priced.length > 0 && (
          <fieldset disabled={!draft}>
            <legend className="text-[12px] font-medium">Covered by the plan price, using no credits</legend>
            <div className="mt-2 grid gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {priced.map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-[13px]">
                  <input type="checkbox" checked={free.has(c.id)} onChange={() => setFree((s) => { const n = new Set(s); if (!n.delete(c.id)) n.add(c.id); return n; })} />{c.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {draft && <div className="flex items-center gap-3"><button type="submit" className={btn} disabled={save.isPending}>Save draft</button>{save.isSuccess && <span role="status" className="text-[12px] text-[var(--fg-muted)]">Saved</span>}</div>}
        <Failure error={save.error} />
      </form>
      {draft ? (
        <form className="mt-5 flex flex-wrap items-end gap-2 border-t border-[var(--border)] pt-4" onSubmit={(e) => { e.preventDefault(); other.mutate({ path: `/platform/plans/${plan.id}/approve`, method: 'POST', body: { confirm } }); }}>
          <label className="w-64 text-[12px] text-[var(--fg-muted)]">Type “{plan.name}” to put it on sale<input value={confirm} onChange={(e) => setConfirm(e.target.value)} className={`${field} mt-1`} /></label>
          <button type="submit" className={primary} disabled={confirm !== plan.name || other.isPending}>Approve plan</button>
        </form>
      ) : <button type="button" className={`${btn} mt-4`} disabled={other.isPending} onClick={() => other.mutate({ path: `/platform/plans/${plan.id}/draft`, method: 'POST' })}>Start a new draft</button>}
      <Failure error={other.error} />
    </section>
  );
}
