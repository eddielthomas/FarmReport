// The health page's words: what each check is called, what its numbers mean, and how
// one row of its list reads. The server decides what is wrong (rules.mjs); nothing here does.
import * as React from 'react';

export type CheckId = 'scans' | 'forecasts' | 'land' | 'emails' | 'events' | 'reports' | 'credits';

export interface Limits {
  scan_stuck_hours: number; forecast_old_hours: number; land_stuck_minutes: number; email_wait_minutes: number;
  email_set_aside_days: number; event_behind_minutes: number; report_late_hours: number; hold_overdue_hours: number;
}
/** One row of a list. Which fields it has depends on the check; a fact we do not have is null. */
export interface Row {
  kind: string; at: string | null; customer?: string | null; farm?: string | null; error?: string | null; next_try_at?: string | null;
  scan?: string | null; needed?: number | null; available?: number | null;
  field?: string | null; parts?: string[];
  about?: string | null; to?: string | null; attempts?: number | null;
  feature?: string | null; event?: string | null; waiting?: number; failures?: number;
  report?: string | null; cadence?: string | null; reason?: string | null; since?: string | null; unclaimed?: boolean;
  work?: string | null; held?: number | null; charged?: boolean;
}
interface Outcome { day: number; week: number }
export interface Check {
  id: string; unavailable?: boolean; counts: Record<string, number>; wrong: string[]; rows: Row[];
  outcomes?: Record<'complete' | 'failed' | 'skipped' | 'running', Outcome>;
  oldest_waiting_at?: string | null; subscribers?: number; credits_overdue?: number;
}
export interface Health { checked_at: string; limits: Limits; wrong: number; unchecked: number; sections: Check[] }
export interface Listing extends Check { kind: string | null; total: number; limits: Limits; checked_at: string }

/** A number on the page. `kind` is the list behind it, when it has one. */
export interface Figure { key: string; label: string; value: string; count: number; kind?: string }
interface Words {
  title: string;
  /** One line under the title: what is being checked. */
  about: (l: Limits) => string;
  /** What each kind of row is called, as a number's label and a list's heading. */
  kinds: Record<string, (l: Limits) => string>;
  /** Numbers that are not a count of rows. */
  extra?: (c: Check, l: Limits) => Figure[];
  head: string[];
  cells: (r: Row) => React.ReactNode[];
}

// --- small words --------------------------------------------------------------------
const NOT_RECORDED = 'Not recorded';
export const when = (iso: string | null | undefined) =>
  (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : null);
const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : more}`;
export function age(iso: string, now = Date.now()) {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  return m < 1 ? 'under a minute' : m < 90 ? many(m, 'minute') : m < 48 * 60 ? many(Math.round(m / 60), 'hour') : many(Math.round(m / 1440), 'day');
}
const who = (r: Row) => r.customer ?? NOT_RECORDED;
const said = (error: string | null | undefined) => error ?? 'no reason was recorded';
const pick = (words: Record<string, string>, key: string | null | undefined) => (key && Object.hasOwn(words, key) ? words[key] : key ?? NOT_RECORDED);

const SCAN_ERRORS: Record<string, string> = {
  abandoned: 'it stopped without finishing', interrupted: 'the server stopped while it ran; its credits were given back', not_enough_credits: 'not enough credits', 'credit check failed': 'the credit check failed', 'every image failed': 'every image failed',
};
const LAND_PARTS: Record<string, string> = { soil: 'soil', crops: 'crop history', terrain: 'slope' };
const EMAIL_KINDS: Record<string, string> = {
  farm_alert: 'An alert', farm_report: 'A scheduled report', feature: 'A message from a feature', account: 'A notice that an account is closing',
};
/** Kinds of mail the page has no words for are named plainly, never by their code name. */
const OTHER_EMAIL = 'Another kind of message';
const EVENTS: Record<string, string> = {
  'alert.created.v1': 'A new alert', 'alert.updated.v1': 'An alert changed', 'report.created.v1': 'A report was stored', 'ingest.scan.completed.v1': 'A scan finished',
};
const REPORTS: Record<string, string> = { field: 'Field report', 'executive-monthly': 'Executive summary' };
const CADENCES: Record<string, string> = { daily: 'Every day', weekly: 'Every week', monthly: 'Every month' };
const SKIPS: Record<string, string> = {
  not_enough_credits: 'the customer does not have enough credits',
  nothing_to_report: 'there was nothing to report for the period',
  not_in_plan: "the report is not in the customer's plan",
  paused: 'the report is paused',
  not_released: 'the report is not switched on',
  retired: 'the report has been withdrawn',
  not_available: 'this kind of report no longer exists, or does not fit the schedule',
};

const outcome = (o: Outcome | undefined) => (o ? `${o.day.toLocaleString('en-US')} in the last day, ${o.week.toLocaleString('en-US')} in the last week` : NOT_RECORDED);

// --- the seven checks -----------------------------------------------------------------
export const CHECKS: Record<CheckId, Words> = {
  scans: {
    title: 'Scans',
    about: () => 'Every scan run of the last seven days, for all customers.',
    kinds: {
      failed: () => 'Failed',
      skipped: () => 'Skipped',
      stuck: (l) => `Running for more than ${l.scan_stuck_hours} hours`,
    },
    extra: (c) => [
      { key: 'complete', label: 'Finished', value: outcome(c.outcomes?.complete), count: c.outcomes?.complete.week ?? 0 },
      { key: 'failed', label: 'Failed', value: outcome(c.outcomes?.failed), count: c.counts.failed ?? 0, kind: 'failed' },
      { key: 'skipped', label: 'Skipped', value: outcome(c.outcomes?.skipped), count: c.counts.skipped ?? 0, kind: 'skipped' },
      { key: 'running', label: 'Started and not finished yet', value: outcome(c.outcomes?.running), count: c.outcomes?.running.week ?? 0 },
    ],
    head: ['Started', 'Customer', 'Farm', 'Scan', 'What happened'],
    cells: (r) => [when(r.at) ?? NOT_RECORDED, who(r), r.farm ?? NOT_RECORDED, r.scan ?? NOT_RECORDED,
      r.kind === 'stuck' ? 'Still marked as running. Nothing has ended it.'
        : r.kind === 'skipped' ? `Skipped: ${pick(SCAN_ERRORS, r.error ?? 'no reason was recorded')}${r.needed != null && r.available != null ? ` (it needed ${many(r.needed, 'credit')}, the customer had ${many(r.available, 'credit')})` : ''}.`
          : `Failed: ${pick(SCAN_ERRORS, said(r.error))}`],
  },
  forecasts: {
    title: 'Forecasts',
    about: () => 'Farms that should have a weather forecast and do not have a good one.',
    kinds: {
      old: (l) => `No usable forecast: none yet, or older than ${l.forecast_old_hours} hours`,
      failed: () => 'Last refresh failed, the forecast before it is still in use',
    },
    head: ['Customer', 'Farm', 'Last forecast', 'What happened', 'Next try'],
    cells: (r) => [who(r), r.farm ?? NOT_RECORDED, when(r.at) ?? 'Never had one',
      r.kind === 'old'
        ? `Warnings and spray hours have stopped for this farm. ${r.error ? `The last refresh failed: ${r.error}` : 'No failure was recorded, so the refresh may not be running.'}`
        : `The last refresh failed: ${said(r.error)}`,
      when(r.next_try_at) ?? NOT_RECORDED],
  },
  land: {
    title: 'Soil and land lookups',
    about: () => 'Fields whose soil, crop history or slope could not be looked up.',
    kinds: {
      failed: () => 'Lookups with no answer',
      stuck: (l) => `Lookups that began more than ${l.land_stuck_minutes} minutes ago and never finished`,
    },
    head: ['Customer', 'Farm', 'Field', 'What happened', 'Next try'],
    cells: (r) => [who(r), r.farm ?? NOT_RECORDED, r.field ?? 'Whole farm',
      r.kind === 'stuck' ? `A lookup began ${when(r.at) ?? 'at a time that was not recorded'} and never finished.`
        : `No answer for ${(r.parts ?? []).map((p) => pick(LAND_PARTS, p)).join(', ') || 'a part that was not recorded'}.`,
      when(r.next_try_at) ?? NOT_RECORDED],
  },
  emails: {
    title: 'Emails',
    about: (l) => `Mail that has not gone out. A message is tried up to five times, or set aside sooner when the mail service refuses it outright. Set-aside mail stays here for ${l.email_set_aside_days} days.`,
    kinds: {
      waiting: () => 'Waiting to be sent',
      retrying: () => 'Failed, will be tried again',
      set_aside: (l) => `Set aside in the last ${l.email_set_aside_days} days`,
    },
    extra: (c) => [{ key: 'oldest', label: 'The oldest has waited', value: c.oldest_waiting_at ? age(c.oldest_waiting_at) : 'Nothing is waiting', count: 0 }],
    head: ['Queued', 'Customer', 'To', 'About', 'What happened'],
    cells: (r) => [when(r.at) ?? NOT_RECORDED, who(r), r.to ?? NOT_RECORDED,
      r.about && Object.hasOwn(EMAIL_KINDS, r.about) ? EMAIL_KINDS[r.about] : r.about ? OTHER_EMAIL : NOT_RECORDED,
      r.kind === 'waiting' ? (r.attempts ? `Being sent now, after ${many(r.attempts, 'failed try', 'failed tries')}.` : 'Not tried yet.')
        : r.kind === 'retrying' ? `Failed ${many(r.attempts ?? 0, 'time')}: ${said(r.error)}. Next try ${when(r.next_try_at) ?? 'not set'}.`
          : r.error === 'no_template' ? 'Set aside: there is no template to write it with.'
            : `Set aside after ${many(r.attempts ?? 0, 'try', 'tries')}: ${said(r.error)}`],
  },
  events: {
    title: 'Event subscribers',
    about: () => 'Features that react when an alert, a report or a scan changes.',
    kinds: {
      failing: () => 'Failing',
      behind: (l) => `More than ${l.event_behind_minutes} minutes behind`,
    },
    extra: (c) => [{ key: 'subscribers', label: 'Subscribers in all', value: (c.subscribers ?? 0).toLocaleString('en-US'), count: 0 }],
    head: ['Feature', 'Reacts to', 'Waiting', 'Oldest waiting since', 'What happened', 'Next try'],
    cells: (r) => [r.feature ?? NOT_RECORDED, pick(EVENTS, r.event), (r.waiting ?? 0).toLocaleString('en-US'), when(r.at) ?? 'Nothing is waiting',
      r.kind === 'failing' ? `Failed ${many(r.failures ?? 0, 'time')} in a row: ${said(r.error)}` : 'It is not keeping up, and no failure was recorded.',
      when(r.next_try_at) ?? 'At once'],
  },
  reports: {
    title: 'Scheduled reports',
    about: () => 'Schedules whose last report was not made.',
    kinds: {
      skipped: () => 'Skipped, and someone can put it right',
      late: (l) => `Late: due more than ${many(l.report_late_hours, 'hour')} ago and not made`,
      empty: () => 'Skipped because there was nothing to report',
    },
    head: ['Customer', 'Farm', 'Report', 'How often', 'What happened', 'Last made'],
    cells: (r) => [who(r), r.farm ?? 'Whole account', pick(REPORTS, r.report), pick(CADENCES, r.cadence),
      r.kind === 'late'
        ? r.unclaimed ? `It was due ${when(r.next_try_at) ?? 'at a time that was not recorded'} and nothing has picked it up. The report scheduler may not be running.`
          : 'No report was made when one was due, and no reason was recorded. Building it may be failing.'
        : `Skipped: ${pick(SKIPS, r.reason)}.`,
      when(r.at) ?? `Never. Set up ${when(r.since) ?? 'at a time that was not recorded'}`],
  },
  credits: {
    title: 'Credits set aside',
    about: (l) => `Credits are set aside while work runs, then kept or returned. After ${l.hold_overdue_hours} hours they should have been returned.`,
    kinds: {
      overdue: (l) => `Set aside more than ${l.hold_overdue_hours} hours ago and never settled`,
      open: () => 'Set aside for work still running',
    },
    extra: (c) => [{ key: 'credits_overdue', label: "Customers' credits tied up in those", value: (c.credits_overdue ?? 0).toLocaleString('en-US'), count: 0 }],
    head: ['Set aside', 'Customer', 'Farm', 'For', 'Credits'],
    cells: (r) => [when(r.at) ?? NOT_RECORDED, who(r), r.farm ?? 'Whole account', r.work ?? NOT_RECORDED,
      r.charged ? (r.held ?? NOT_RECORDED).toLocaleString('en-US') : 'None taken: the customer is on draft prices'],
  },
};

export const isCheck = (id: string | null | undefined): id is CheckId => !!id && Object.hasOwn(CHECKS, id);

/** Every number a check shows, in order. Scans show day and week instead of plain counts. */
export function figures(id: CheckId, c: Check, l: Limits): Figure[] {
  const { kinds, extra } = CHECKS[id];
  const counted = Object.entries(kinds)
    .filter(([kind]) => !(id === 'scans' && kind !== 'stuck'))
    .map(([kind, label]): Figure => ({ key: kind, label: label(l), value: (c.counts[kind] ?? 0).toLocaleString('en-US'), count: c.counts[kind] ?? 0, kind }));
  return id === 'scans' ? [...(extra?.(c, l) ?? []), ...counted] : [...counted, ...(extra?.(c, l) ?? [])];
}
