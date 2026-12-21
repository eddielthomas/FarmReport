// =============================================================================
// /signup.html: start a free trial.
// -----------------------------------------------------------------------------
// Name, email and farm or business name. We email a link to choose a password; following
// it is what proves the address. The password is chosen on Keycloak's page, never here.
// Before the first farm the owner checks a card (onboarding, TrialCardStep): one card, one trial.
// Said here only when the server runs the check (config.card_check). A server that cannot run
// it takes no sign-ups (sign_up false, docs/core/card-gate.md): this page then says sign-ups
// are paused and how to ask for an account, as it does for every other reason sign-up is off.
// =============================================================================

import { useEffect, useRef, useState } from 'react';
import { ArrowRight, MailCheck } from 'lucide-react';
import { apiGet } from '@crm/lib/api';
import { useSurfaceMode } from '@crm/lib/surface-store';
import { Button } from '@crm/components/ui/button';
import { Input, Label } from '@crm/components/ui/input';
import { Card, CardContent } from '@crm/components/ui/card';
import { BrandMark } from '@crm/components/ui/brand-mark';
import { SurfaceModeToggle } from '@crm/components/ui/surface-mode-toggle';

type Config = { sign_up?: boolean; bot_check_key?: string | null; card_check?: boolean };
type Fields = { name: string; email: string; company: string };

declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, o: Record<string, unknown>) => string; reset: (id?: string) => void };
  }
}

// The bot check, when the server has one. Loads Cloudflare's script only on this page.
function useBotCheck(siteKey: string | null | undefined) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    if (!siteKey || !box.current) return;
    const draw = () => {
      if (!window.turnstile || !box.current || widget.current) return;
      widget.current = window.turnstile.render(box.current, {
        sitekey: siteKey,
        theme: document.documentElement.getAttribute('data-surface') === 'dark' ? 'dark' : 'light',
        callback: (t: string) => setToken(t),
        'expired-callback': () => setToken(null),
        'error-callback': () => setToken(null),
      });
    };
    if (window.turnstile) return draw();
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true; s.onload = draw;
    document.head.appendChild(s);
  }, [siteKey]);
  const reset = () => { setToken(null); if (widget.current) window.turnstile?.reset(widget.current); };
  return { box, token, needed: !!siteKey, reset };
}

export function SignupPage() {
  useSurfaceMode();
  const [config, setConfig] = useState<Config | null>(null);
  const [state, setState] = useState<'loading' | 'off' | 'form' | 'sent' | 'offline'>('loading');
  const [f, setF] = useState<Fields>({ name: '', email: '', company: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof Fields, string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const bot = useBotCheck(config?.bot_check_key);

  useEffect(() => {
    void apiGet<Config>('/auth/config')
      .then((c) => { setConfig(c); setState(c.sign_up ? 'form' : 'off'); })
      .catch(() => setState('offline'));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setProblem(null); setErrors({}); setBusy(true);
    try {
      const res = await fetch('/api/v1/auth/signup', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-report-farm': '1' },
        body: JSON.stringify({ ...f, turnstile_token: bot.token }),
      });
      const body = (await res.json().catch(() => null)) as
        { success?: boolean; data?: { message?: string }; error?: string; fields?: typeof errors; message?: string } | null;
      if (res.ok && body?.success) { setMessage(body.data?.message ?? ''); setState('sent'); return; }
      if (body?.fields) setErrors(body.fields);
      else setProblem(body?.message ?? 'Sign-up did not go through. Please try again.');
      bot.reset();
    } catch {
      setProblem('We could not reach the server. Please try again.');
      bot.reset();
    } finally { setBusy(false); }
  }

  const field = (key: keyof Fields, label: string, type = 'text', auto?: string) => (
    <div className="space-y-1">
      <Label htmlFor={key}>{label}</Label>
      <Input id={key} type={type} autoComplete={auto} required maxLength={key === 'email' ? 254 : 120}
        value={f[key]} aria-invalid={!!errors[key]} aria-describedby={errors[key] ? `${key}-err` : undefined}
        onChange={(e) => setF({ ...f, [key]: e.target.value })} />
      {errors[key] && <p id={`${key}-err`} className="text-[12px] text-[var(--risk-high)]">{errors[key]}</p>}
    </div>
  );

  return (
    <div className="flex min-h-screen w-full flex-col bg-[var(--bg)] text-[var(--fg)]">
      <div className="flex items-center justify-between px-4 py-4 sm:px-6">
        <a href="/" aria-label="Report.Farm home" className="flex items-center gap-2 rounded-[var(--radius-md)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          <BrandMark size={32} /><span className="text-[14px] font-semibold">Report.Farm</span>
        </a>
        <SurfaceModeToggle compact />
      </div>
      <main className="flex flex-1 items-start justify-center px-4 pb-10 pt-6 sm:items-center sm:pt-0">
        <div className="w-full max-w-md">
          <Card><CardContent className="space-y-5 p-6">
            {state === 'loading' && <p role="status" className="text-[14px] text-[var(--fg-muted)]">Loading…</p>}
            {state === 'offline' && <>
              <h1 className="text-[22px] font-semibold">We can't reach the server</h1>
              <Button size="lg" className="w-full" onClick={() => window.location.reload()}>Try again</Button>
            </>}
            {state === 'off' && <>
              <h1 className="text-[22px] font-semibold">Sign-ups are paused for now</h1>
              <p className="text-[14px] text-[var(--fg-muted)]">Accounts are by invitation until they open again. <a className="underline underline-offset-2" href="/contact.html">Ask us for one</a>, or <a className="underline underline-offset-2" href="/login.html">sign in</a> if you have one.</p>
            </>}
            {state === 'sent' && <>
              <MailCheck className="size-8 text-[var(--accent)]" aria-hidden />
              <h1 className="text-[22px] font-semibold">Check your email</h1>
              <p role="status" className="text-[14px] text-[var(--fg-muted)]">{message}</p>
              <p className="text-[13px] text-[var(--fg-muted)]">Nothing after a few minutes? Look in your spam folder, or <a className="underline underline-offset-2" href="/contact.html">tell us</a>.</p>
            </>}
            {state === 'form' && <form className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
              <div className="space-y-1">
                <h1 className="text-[22px] font-semibold">Start a free trial</h1>
                <p className="text-[14px] text-[var(--fg-muted)]">Watch up to 10 acres of one farm.</p>
              </div>
              {problem && <p role="alert" className="rounded-[var(--radius-md)] border border-[var(--risk-high)] px-3 py-2 text-[13px] text-[var(--risk-high)]">{problem}</p>}
              {field('name', 'Your name', 'text', 'name')}
              {field('email', 'Email', 'email', 'email')}
              {field('company', 'Farm or business name', 'text', 'organization')}
              {bot.needed && <div ref={bot.box} className="min-h-[65px]" />}
              <p className="text-[12px] text-[var(--fg-muted)]">One free trial per piece of land: land that another trial already measured in the last year can't be used for a new one.</p>
              {config?.card_check && (
                <p className="text-[12px] text-[var(--fg-muted)]">Before you add your first farm, we ask you to check a card. We check your card so each farm gets one free trial. Nothing is charged and we don't keep the card.</p>
              )}
              <Button type="submit" size="lg" className="w-full" disabled={busy || (bot.needed && !bot.token)}>
                {busy ? 'Starting…' : <>Start my trial <ArrowRight /></>}
              </Button>
              <p className="text-[13px] text-[var(--fg-muted)]">Already have an account? <a className="underline underline-offset-2" href="/login.html">Sign in</a>.</p>
            </form>}
          </CardContent></Card>
        </div>
      </main>
    </div>
  );
}
