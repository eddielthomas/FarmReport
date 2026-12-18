// /operations.html?view=webhooks: account owners tell their own systems when something happens.
// Server: api/v1/farm/features/webhooks/. Notes: docs/features/webhooks.md.
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Webhook } from 'lucide-react';
import { apiDel, apiGet, apiPost, apiPut } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { Input, Label } from '@crm/components/ui/input';
import { EmptyNote } from '@crm/components/farm/Panel';
import type { FeatureUi } from '../registry';
import { eventWords, failure, refused, when } from './words';

interface Endpoint {
  id: string; url: string; status: 'on' | 'off'; off_reason: 'owner' | 'failures' | null; secret_hint: string;
  given_up: number; last_ok_at: string | null; last_failure_at: string | null; created_at: string; waiting: number;
}
interface Listing {
  endpoints: Endpoint[]; events: string[]; limits: { endpoints: number; per_minute: number; tries: number; off_after: number }; ready: boolean;
  /** The server's answer: an owner of this account, in their own account. Staff only read. */
  can_change: boolean;
}
interface Message {
  id: string; type: string; status: 'waiting' | 'sending' | 'sent' | 'failed'; attempts: number; created_at: string;
  last_try_at: string | null; next_try_at: string | null; last_status: number | null; last_error: string | null; sent_at: string | null;
}

const KEY = ['farm', 'webhooks'];
const HOLD_HOURS = 48;   // rules.mjs LIMITS.expireHours
const card = 'min-w-0 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5';
const said = 'mt-3 rounded-[var(--radius-lg)] border border-[var(--border-strong)] px-4 py-3 text-[13px]';
const alarm = 'mt-3 rounded-[var(--radius-lg)] border border-[var(--risk-high)] px-4 py-3 text-[13px] text-[var(--risk-high)]';

function stateWords(e: Endpoint) {
  if (e.status === 'on') return 'On: messages are sent here';
  return e.off_reason === 'failures' ? 'Switched off by us: messages kept failing' : 'Switched off by you';
}

// --- adding ------------------------------------------------------------------------
function AddForm({ full, most, ready, onAdded }: { full: boolean; most: number; ready: boolean; onAdded: (secret: string, url: string) => void }) {
  const [url, setUrl] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const qc = useQueryClient();
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const r = await apiPost<{ endpoint: Endpoint; secret: string }>('/farm/webhooks', { url: url.trim() });
      setUrl('');
      onAdded(r.secret, r.endpoint.url);
      await qc.invalidateQueries({ queryKey: KEY });
    } catch (e) {
      setError(refused(e, 'The address could not be added. Nothing was saved. Try again in a minute.'));
    } finally { setBusy(false); }
  };
  if (!ready) return <p className={said}>Addresses cannot be added yet: Report.Farm has not finished setting this up. Please ask us.</p>;
  if (full) return <p className={said}>You have {most} addresses, which is the most an account can have. Remove one to add another.</p>;
  return (
    <form onSubmit={(e) => { void submit(e); }} className="mt-3">
      <Label htmlFor="wh-url">Address of your system</Label>
      <div className="mt-1 flex flex-col gap-2 sm:flex-row">
        <Input id="wh-url" type="url" inputMode="url" autoComplete="off" spellCheck={false} maxLength={500} required
          placeholder="https://hooks.example.com/report-farm" value={url} onChange={(e) => setUrl(e.target.value)} className="min-w-0 flex-1" />
        <Button type="submit" disabled={busy || !url.trim()} className="shrink-0">{busy ? 'Checking…' : 'Add address'}</Button>
      </div>
      <p className="mt-1 text-[12px] text-[var(--fg-muted)]">
        It must start with https:// and be reachable from the internet. We check it before saving.
        Please do not put a password or key in the address: every message is signed, so your system can tell it came from us.
      </p>
      {error && <p role="alert" className={alarm}>{error}</p>}
    </form>
  );
}

function SecretOnce({ secret, url, onDone }: { secret: string; url: string; onDone: () => void }) {
  const [copied, setCopied] = React.useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(secret); setCopied(true); } catch { setCopied(false); }
  };
  return (
    <section className={`mt-4 ${card} border-[var(--border-strong)]`} aria-labelledby="wh-secret">
      <h2 id="wh-secret" className="text-[15px] font-semibold">Copy the signing secret now</h2>
      <p className="mt-1 text-[13px]">
        <span className="break-all">{url}</span> was added. This is its signing secret. Your system uses it to check that each message came from us.
        <strong> It is shown only this once.</strong> If you lose it, remove the address and add it again to get a new one.
      </p>
      <code className="mt-3 block select-all break-all rounded-[var(--radius-md)] bg-[var(--surface-sunken)] px-3 py-2 font-mono text-[13px]">{secret}</code>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => { void copy(); }}>{copied ? 'Copied' : 'Copy secret'}</Button>
        <Button onClick={onDone}>I have saved it</Button>
      </div>
    </section>
  );
}

// --- the log -------------------------------------------------------------------------
function Log({ id }: { id: string }) {
  const q = useQuery({ queryKey: [...KEY, id, 'messages'], queryFn: () => apiGet<{ messages: Message[] }>(`/farm/webhooks/${id}/messages`) });
  if (q.isLoading) return <EmptyNote>Loading the messages…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load the messages. Reload the page to try again.</p>;
  const list = q.data.messages;
  if (!list.length) return <EmptyNote>No messages yet. One is sent when an alert is raised or changes, or a report is made. You can also send a test message.</EmptyNote>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-left text-[13px]">
        <caption className="sr-only">The newest messages to this address</caption>
        <thead className="text-[12px] text-[var(--fg-muted)]">
          <tr><th className="py-1 pr-3 font-medium">Made</th><th className="py-1 pr-3 font-medium">What</th><th className="py-1 pr-3 font-medium">Result</th><th className="py-1 font-medium">Tries</th></tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {list.map((m) => {
            const why = failure(m.last_error, m.last_status);
            const result = m.status === 'sent' ? `Delivered ${when(m.sent_at) ?? ''}`
              : m.status === 'failed' ? `Given up${why ? `: ${why}` : ''}`
              : m.status === 'sending' ? 'Sending now'
              : m.last_error === 'secret_unreadable' ? 'Held: a problem on our side. It goes out once we have fixed it, within two days of being made'
              : m.attempts === 0 ? 'Waiting to be sent' : `${why ?? 'Failed'}. Trying again ${when(m.next_try_at) ?? 'soon'}`;
            return (
              <tr key={m.id}>
                <td className="whitespace-nowrap py-1.5 pr-3 tabular-nums">{when(m.created_at)}</td>
                <td className="whitespace-nowrap py-1.5 pr-3">{eventWords(m.type)}</td>
                <td className="py-1.5 pr-3">{result}</td>
                <td className="py-1.5 tabular-nums">{m.attempts}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 text-[12px] text-[var(--fg-muted)]">The newest 100 messages from the last 30 days.</p>
    </div>
  );
}

// --- one address -----------------------------------------------------------------------
function EndpointCard({ e, canChange, tries }: { e: Endpoint; canChange: boolean; tries: number }) {
  const qc = useQueryClient();
  const [busy, setBusy] = React.useState<string | null>(null);
  const [note, setNote] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [asking, setAsking] = React.useState(false);
  const [showLog, setShowLog] = React.useState(false);

  const act = async (what: string, run: () => Promise<{ ok: boolean; text: string }>) => {
    if (busy) return;
    setBusy(what); setNote(null);
    try { setNote(await run()); } catch (err) { setNote({ ok: false, text: refused(err, 'That did not work. Nothing was changed. Try again in a minute.') }); }
    finally {
      setBusy(null);
      await qc.invalidateQueries({ queryKey: KEY });
    }
  };
  const test = () => act('test', async () => {
    const r = await apiPost<{ delivered: boolean; status: number | null; error: string | null }>(`/farm/webhooks/${e.id}/test`);
    return r.delivered
      ? { ok: true, text: `The test message was delivered. Your system answered ${r.status}.` }
      : { ok: false, text: `The test message was not delivered. ${failure(r.error, r.status) ?? 'It failed'}. It is not tried again.` };
  });
  const toggle = () => act('toggle', async () => {
    await apiPut(`/farm/webhooks/${e.id}`, { on: e.status !== 'on' });
    return { ok: true, text: e.status === 'on' ? 'Switched off. Nothing will be sent here until you switch it on.' : 'Switched on. Messages are sent here again.' };
  });
  const remove = () => act('remove', async () => {
    await apiDel(`/farm/webhooks/${e.id}`);
    return { ok: true, text: 'Removed.' };
  });

  return (
    <li className="py-4">
      <div className="flex flex-col gap-1">
        <p className="break-all text-[14px] font-medium">{e.url}</p>
        <p className="text-[13px]">
          <span className={e.status === 'on' ? '' : 'font-semibold text-[var(--risk-high)]'}>{stateWords(e)}</span>
        </p>
        <p className="text-[12px] text-[var(--fg-muted)] tabular-nums">
          Secret ending …{e.secret_hint}. Added {when(e.created_at)}.
          {' '}{e.last_ok_at ? `Last delivered ${when(e.last_ok_at)}.` : 'Nothing delivered yet.'}
          {e.waiting > 0 && (e.status === 'on'
            ? ` ${e.waiting} waiting to be sent.`
            : ` ${e.waiting} held: each goes out only if you switch this on within ${HOLD_HOURS} hours of it being made.`)}
          {e.given_up > 0 && ` ${e.given_up} in a row given up after ${tries} tries each.`}
        </p>
      </div>
      {canChange && !asking && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy !== null} onClick={() => { void test(); }}>{busy === 'test' ? 'Sending…' : 'Send a test message'}</Button>
          <Button variant="outline" disabled={busy !== null} onClick={() => { void toggle(); }}>{e.status === 'on' ? 'Switch off' : 'Switch on'}</Button>
          <Button variant="ghost" disabled={busy !== null} onClick={() => setShowLog((s) => !s)} aria-expanded={showLog}>{showLog ? 'Hide messages' : 'Show messages'}</Button>
          <Button variant="ghost" disabled={busy !== null} onClick={() => setAsking(true)}>Remove</Button>
        </div>
      )}
      {!canChange && (
        <div className="mt-2"><Button variant="ghost" onClick={() => setShowLog((s) => !s)} aria-expanded={showLog}>{showLog ? 'Hide messages' : 'Show messages'}</Button></div>
      )}
      {asking && (
        <div className={said} role="group" aria-label="Confirm removal">
          <p>Remove this address? Nothing more is sent to it, and its list of messages is deleted. This cannot be undone.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="destructive" disabled={busy !== null} onClick={() => { setAsking(false); void remove(); }}>Remove address</Button>
            <Button variant="outline" onClick={() => setAsking(false)}>Keep it</Button>
          </div>
        </div>
      )}
      <div aria-live="polite">{note && <p role={note.ok ? undefined : 'alert'} className={note.ok ? said : alarm}>{note.text}</p>}</div>
      {showLog && <div className="mt-3"><Log id={e.id} /></div>}
    </li>
  );
}

// --- how a receiver checks a message ------------------------------------------------------
const SAMPLE = `// Node.js: check a Report.Farm message before trusting it.
const crypto = require('node:crypto');

function fromReportFarm(rawBody, headers, secret) {
  const timestamp = headers['x-reportfarm-timestamp'];
  const given = headers['x-reportfarm-signature'] || '';
  // Refuse old messages, so a copied one cannot be replayed.
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const want = 'v1=' + crypto.createHmac('sha256', secret)
    .update(timestamp + '.' + rawBody).digest('hex');
  return given.length === want.length &&
    crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want));
}`;

function HowToCheck() {
  return (
    <section className={`mt-4 ${card}`} aria-labelledby="wh-check">
      <h2 id="wh-check" className="text-[15px] font-semibold">For whoever builds the receiving system</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px]">
        <li>We send a POST with a JSON body to your address. Answer with any 2xx status within 8 seconds. We read nothing else from your answer.</li>
        <li>Every message is signed. The header <code>X-ReportFarm-Signature</code> is <code>v1=</code> followed by the HMAC-SHA256, in hex, of the timestamp from <code>X-ReportFarm-Timestamp</code>, a full stop, and the body exactly as received. The key is your address's signing secret.</li>
        <li>Refuse a message whose signature does not match, or whose timestamp is more than five minutes from now.</li>
        <li>A message can arrive twice or out of order. <code>X-ReportFarm-Delivery</code> is the same on every try of one message: use it to skip ones you already have.</li>
        <li>If your system does not answer with 2xx, we try again after 1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours, then give up. After three messages in a row are given up, we switch the address off and email the account owners.</li>
        <li>Redirects are not followed. Only https on the standard port, and only addresses on the public internet. Do not put a password or key in the address: check the signature instead.</li>
      </ul>
      <pre className="mt-3 overflow-x-auto rounded-[var(--radius-md)] bg-[var(--surface-sunken)] p-3 text-[12px] leading-5"><code>{SAMPLE}</code></pre>
    </section>
  );
}

// --- the page -----------------------------------------------------------------------------
function WebhooksPage() {
  const q = useQuery({ queryKey: KEY, queryFn: () => apiGet<Listing>('/farm/webhooks') });
  const [fresh, setFresh] = React.useState<{ secret: string; url: string } | null>(null);
  const list = q.data;
  // From the server, not from the roles here: staff hold every role on this side but may only read.
  const canChange = list?.can_change === true;

  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[860px] px-5 py-6 sm:px-8">
        <nav className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--fg-muted)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--accent)]">Farms</a><ChevronRight className="size-3" aria-hidden /><span>Webhooks</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Webhooks</h1>
        <p className="mt-1 max-w-[70ch] text-[13px] text-[var(--fg-muted)]">
          Let your own systems hear about changes without anyone signing in. When an alert is raised or changes, or a report is made,
          we send a short signed message to each address you add here: what happened, its ids, and a few facts such as the farm and title.
          Messages usually leave within a minute or two.
        </p>

        {fresh && <SecretOnce secret={fresh.secret} url={fresh.url} onDone={() => setFresh(null)} />}

        {q.isLoading && <div className="mt-6"><EmptyNote>Loading your addresses…</EmptyNote></div>}
        {q.isError && <p role="alert" className={alarm}>{refused(q.error, "Couldn't load your addresses. Reload the page to try again.")}</p>}

        {list && (
          <>
            {canChange ? (
              <section className={`mt-6 ${card}`} aria-labelledby="wh-add">
                <h2 id="wh-add" className="text-[15px] font-semibold">Add an address</h2>
                <AddForm full={list.endpoints.length >= list.limits.endpoints} most={list.limits.endpoints} ready={list.ready} onAdded={(secret, url) => setFresh({ secret, url })} />
              </section>
            ) : (
              <p className={`mt-6 ${said}`}>
                You can see these addresses but not change them. Only the account&apos;s own owners can add, test, switch or remove an address.
                {' '}Addresses are shown without the part after the name, which can hold the customer&apos;s own keys.
              </p>
            )}
            <section className={`mt-4 ${card}`} aria-labelledby="wh-list">
              <h2 id="wh-list" className="text-[15px] font-semibold">Your addresses <span className="text-[12px] font-normal text-[var(--fg-muted)] tabular-nums">{list.endpoints.length} of {list.limits.endpoints}</span></h2>
              {list.endpoints.length === 0
                ? <div className="mt-3"><EmptyNote>No addresses yet. {canChange ? 'Add one above to start sending messages.' : 'An owner of this account can add one.'}</EmptyNote></div>
                : <ul className="divide-y divide-[var(--border)]">{list.endpoints.map((e) => <EndpointCard key={e.id} e={e} canChange={canChange} tries={list.limits.tries} />)}</ul>}
            </section>
            <HowToCheck />
          </>
        )}
      </div>
    </div>
  );
}

const ui: FeatureUi = {
  name: 'webhooks',
  views: [{ view: 'webhooks', capability: 'webhooks', reading: true, roles: ['account:owner'], View: WebhooksPage, nav: { label: 'Webhooks', icon: Webhook, order: 810 } }],
};
export default ui;
